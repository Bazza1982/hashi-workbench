import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { fileURLToPath } from 'node:url';

import { writeDurableFile } from './state_file_durability.js';

import {
  CHAT_PIN_SCHEMA_VERSION,
  MAX_CHAT_PIN_SCOPES,
  MAX_CHAT_PIN_SYNC_SCOPES,
  chatPinScopeFingerprint,
  chatPinScopeParts,
  validateChatPin,
  validateChatPinMutation,
  validateChatPinScopeToken,
} from '../shared/chat_pin_contract.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WORKBENCH_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');

export class ChatPinStoreError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ChatPinStoreError';
    this.code = code;
    this.status = status;
  }
}

function fail(code, message, status = 400) {
  throw new ChatPinStoreError(code, message, status);
}

function emptyState() {
  return { schema_version: CHAT_PIN_SCHEMA_VERSION, revision: 0, scopes: {} };
}

function safeJson(pathname) {
  try { return JSON.parse(fs.readFileSync(pathname, 'utf8')); }
  catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new ChatPinStoreError(
      'chat_pin_state_unreadable',
      'Workbench pinned-message state is unreadable.',
      500,
    );
  }
}

function atomicJsonWrite(pathname, payload) {
  fs.mkdirSync(path.dirname(pathname), { recursive: true, mode: 0o700 });
  const temporary = `${pathname}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeDurableFile(temporary, `${JSON.stringify(payload, null, 2)}\n`);
    fs.renameSync(temporary, pathname);
    try { fs.chmodSync(pathname, 0o600); } catch { /* Windows permissions differ. */ }
  } finally {
    try { fs.rmSync(temporary, { force: true }); } catch { /* Atomic rename removed it. */ }
  }
}

function normalizeState(value) {
  if (!value) return emptyState();
  if (
    value.schema_version !== CHAT_PIN_SCHEMA_VERSION
    || !Number.isSafeInteger(value.revision) || value.revision < 0
    || !value.scopes || typeof value.scopes !== 'object' || Array.isArray(value.scopes)
    || Object.keys(value.scopes).length > MAX_CHAT_PIN_SCOPES
  ) fail('chat_pin_state_corrupt', 'Workbench pinned-message state is corrupt.', 500);
  const state = emptyState();
  state.revision = value.revision;
  for (const [rawScope, rawRecord] of Object.entries(value.scopes)) {
    let scopeToken;
    let scope;
    try {
      scopeToken = validateChatPinScopeToken(rawScope);
      scope = chatPinScopeParts(scopeToken);
    } catch {
      fail('chat_pin_state_corrupt', 'Workbench pinned-message state contains an invalid scope.', 500);
    }
    if (!rawRecord || typeof rawRecord !== 'object' || Array.isArray(rawRecord)
        || !Number.isSafeInteger(rawRecord.revision) || rawRecord.revision < 1
        || rawRecord.revision > state.revision
        || typeof rawRecord.updated_at !== 'string'
        || rawRecord.updated_at.length < 1 || rawRecord.updated_at.length > 80
        || typeof rawRecord.deleted !== 'boolean') {
      fail('chat_pin_state_corrupt', 'Workbench pinned-message state contains an invalid record.', 500);
    }
    let pin = null;
    if (!rawRecord.deleted) {
      try { pin = validateChatPin(rawRecord.pin); }
      catch { fail('chat_pin_state_corrupt', 'Workbench pinned-message state contains invalid content.', 500); }
      if (pin.source_agent_id !== scope.agentId) {
        fail('chat_pin_state_corrupt', 'Workbench pinned-message state contains a mismatched Agent.', 500);
      }
    } else if (rawRecord.pin !== null) {
      fail('chat_pin_state_corrupt', 'Workbench pinned-message deletion marker is invalid.', 500);
    }
    state.scopes[scopeToken] = {
      revision: rawRecord.revision,
      updated_at: rawRecord.updated_at,
      deleted: rawRecord.deleted,
      pin,
      last_mutation_id: typeof rawRecord.last_mutation_id === 'string'
        ? rawRecord.last_mutation_id : null,
    };
  }
  return state;
}

function normalizeRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || value.schema_version !== CHAT_PIN_SCHEMA_VERSION
      || !Array.isArray(value.scopes)
      || value.scopes.length > MAX_CHAT_PIN_SYNC_SCOPES) {
    fail('chat_pin_request_invalid', 'Pinned-message sync request is invalid.');
  }
  const seen = new Set();
  return value.scopes.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      fail('chat_pin_request_invalid', 'Pinned-message sync scope is invalid.');
    }
    let scopeToken;
    let scope;
    try {
      scopeToken = validateChatPinScopeToken(raw.scope_token);
      scope = chatPinScopeParts(scopeToken);
    } catch {
      fail('chat_pin_scope_invalid', 'Pinned-message sync scope is invalid.');
    }
    if (seen.has(scopeToken)) fail('chat_pin_request_invalid', 'Pinned-message sync contains a duplicate scope.');
    seen.add(scopeToken);
    const knownRevision = raw.known_revision === undefined ? 0 : raw.known_revision;
    if (!Number.isSafeInteger(knownRevision) || knownRevision < 0) {
      fail('chat_pin_request_invalid', 'Pinned-message known revision is invalid.');
    }
    let mutation = null;
    if (raw.mutation !== undefined && raw.mutation !== null) {
      try { mutation = validateChatPinMutation(raw.mutation); }
      catch { fail('chat_pin_mutation_invalid', 'Pinned-message mutation is invalid.'); }
      if (mutation.pin && mutation.pin.source_agent_id !== scope.agentId) {
        fail('chat_pin_agent_mismatch', 'Pinned message does not belong to this Agent.');
      }
    }
    return { scopeToken, scope, knownRevision, mutation };
  });
}

function pinResponse(scopeToken, record, extra = {}) {
  return {
    scope_token: scopeToken,
    revision: record?.revision || 0,
    updated_at: record?.updated_at || null,
    deleted: record?.deleted === true,
    pin: record?.deleted ? null : record?.pin || null,
    conflict: false,
    ...extra,
  };
}

function samePin(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export class ChatPinStore {
  constructor({ env = process.env, stateDir, filePath, now, onChange, writeState } = {}) {
    const root = path.resolve(stateDir || env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_WORKBENCH_STATE_DIR);
    this.filePath = path.resolve(filePath || path.join(root, 'chat-pin-state.json'));
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this.onChange = typeof onChange === 'function' ? onChange : null;
    this.writeState = typeof writeState === 'function' ? writeState : atomicJsonWrite;
  }

  load() {
    return normalizeState(safeJson(this.filePath));
  }

  sync(request) {
    const scopes = normalizeRequest(request);
    const state = this.load();
    const newScopes = scopes.filter(({ scopeToken, mutation }) => (
      mutation && mutation.pin !== null && !state.scopes[scopeToken]
    ));
    if (Object.keys(state.scopes).length + newScopes.length > MAX_CHAT_PIN_SCOPES) {
      fail('chat_pin_scope_limit', 'Workbench pinned-message scope limit reached.', 409);
    }

    const changedScopeTokens = [];
    const responseScopes = [];
    const conflicts = [];
    const nowIso = this.now();

    for (const item of scopes) {
      const current = state.scopes[item.scopeToken] || null;
      const mutation = item.mutation;
      if (!mutation) {
        responseScopes.push(pinResponse(item.scopeToken, current));
        continue;
      }
      if (current?.last_mutation_id === mutation.client_mutation_id) {
        responseScopes.push(pinResponse(item.scopeToken, current));
        continue;
      }
      if (mutation.adopt_if_empty && current) {
        responseScopes.push(pinResponse(item.scopeToken, current));
        continue;
      }
      const currentRevision = current?.revision || 0;
      const requestedDeleted = mutation.pin === null;
      const alreadyEqual = requestedDeleted
        ? current?.deleted === true || !current
        : Boolean(current && !current.deleted && samePin(current.pin, mutation.pin));
      if (mutation.base_revision !== currentRevision) {
        if (alreadyEqual) {
          responseScopes.push(pinResponse(item.scopeToken, current));
          continue;
        }
        const conflict = pinResponse(item.scopeToken, current, {
          conflict: true,
          error_code: 'chat_pin_conflict',
        });
        conflicts.push(conflict);
        responseScopes.push(conflict);
        continue;
      }
      if (alreadyEqual) {
        responseScopes.push(pinResponse(item.scopeToken, current));
        continue;
      }
      if (requestedDeleted && !current) {
        responseScopes.push(pinResponse(item.scopeToken, null));
        continue;
      }
      state.revision += 1;
      const record = {
        revision: state.revision,
        updated_at: nowIso,
        deleted: requestedDeleted,
        pin: requestedDeleted ? null : mutation.pin,
        last_mutation_id: mutation.client_mutation_id,
      };
      state.scopes[item.scopeToken] = record;
      changedScopeTokens.push(item.scopeToken);
      responseScopes.push(pinResponse(item.scopeToken, record));
    }

    if (changedScopeTokens.length) {
      this.writeState(this.filePath, state);
      try {
        this.onChange?.({
          revision: state.revision,
          changed_scopes: changedScopeTokens,
          scope_fingerprints: changedScopeTokens.map(chatPinScopeFingerprint),
        });
      } catch { /* Invalidation is advisory; durable state already committed. */ }
    }
    if (conflicts.length) {
      return {
        ok: false,
        error_code: 'chat_pin_conflict',
        error: 'Pinned message changed elsewhere.',
        schema_version: CHAT_PIN_SCHEMA_VERSION,
        revision: state.revision,
        scopes: responseScopes,
      };
    }
    return {
      ok: true,
      schema_version: CHAT_PIN_SCHEMA_VERSION,
      revision: state.revision,
      scopes: responseScopes,
    };
  }
}

export function createChatPinRouter({ store } = {}) {
  if (!store || typeof store.sync !== 'function') {
    throw new TypeError('createChatPinRouter requires a ChatPinStore');
  }
  const router = express.Router();
  router.post('/sync', (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const result = store.sync(req.body);
      return res.status(result.ok ? 200 : 409).json(result);
    } catch (error) {
      const known = error instanceof ChatPinStoreError;
      return res.status(known ? error.status : 500).json({
        ok: false,
        error_code: known ? error.code : 'chat_pin_sync_failed',
        error: known ? error.message : 'Workbench pinned-message sync failed.',
      });
    }
  });
  return router;
}
