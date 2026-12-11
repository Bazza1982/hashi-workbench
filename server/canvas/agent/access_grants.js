import crypto from 'node:crypto';
import path from 'node:path';

import { validateCanvasId } from '../../canvas_store.js';
import {
  CanvasAgentError,
  requireAuthenticatedCanvasCaller,
} from './errors.js';
import { readJsonOr, writeAtomicJson } from './sidecar_storage.js';
import { matchesNamespacedContract } from '../../../shared/namespaced_contract.js';

const GRANT_SCHEMA = 'hashi_canvas_access_grants/v1';
const GRANT_STORE_LIMIT = 4096;

// F111: when the store is full, drop records that can never be used again
// (revoked or expired) before dropping still-active grants.
export function trimGrants(grants, limit = GRANT_STORE_LIMIT, nowIso = new Date().toISOString()) {
  if (grants.length <= limit) return grants;
  const removeCount = grants.length - limit;
  const disposable = (record) => Boolean(record.revoked_at)
    || (record.expires_at != null && String(record.expires_at) <= String(nowIso));
  const dropped = new Set();
  for (const record of grants) {
    if (dropped.size >= removeCount) break;
    if (disposable(record)) dropped.add(record);
  }
  for (const record of grants) {
    if (dropped.size >= removeCount) break;
    if (!disposable(record)) dropped.add(record);
  }
  return grants.filter((record) => !dropped.has(record));
}
const GRANT_ID = /^cgrant-[A-Za-z0-9-]{8,80}$/;
const RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const SCOPE_KINDS = new Set(['summary', 'selection', 'subgraph', 'whole']);
const OPERATIONS = new Set([
  'approval',
  'apply',
  'discover',
  'handoff',
  'propose',
  'read',
  'source',
]);

function recordId(value, field) {
  const output = String(value || '').trim();
  if (!RECORD_ID.test(output)) {
    throw new CanvasAgentError('CANVAS_SPEC_INVALID', `${field} is invalid.`);
  }
  return output;
}

function normalizeNodeIds(value) {
  if (!Array.isArray(value) || !value.length || value.length > 1000) {
    throw new CanvasAgentError(
      'CANVAS_SPEC_INVALID',
      'Selection grants require between 1 and 1000 node IDs.',
    );
  }
  return [...new Set(value.map((item) => recordId(item, 'scope.node_ids')))].sort();
}

export function normalizeGrantScope(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : { kind: value || 'summary' };
  const kind = String(source.kind || 'summary');
  if (!SCOPE_KINDS.has(kind)) {
    throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'Grant scope is unsupported.');
  }
  if (kind === 'selection') {
    return { kind, node_ids: normalizeNodeIds(source.node_ids) };
  }
  if (kind === 'subgraph') {
    return {
      kind,
      root_node_ids: normalizeNodeIds(source.root_node_ids || source.node_ids),
      depth: Math.max(0, Math.min(Number(source.depth) || 1, 8)),
    };
  }
  return { kind };
}

function normalizeOperations(value) {
  if (!Array.isArray(value) || !value.length) {
    throw new CanvasAgentError(
      'CANVAS_SPEC_INVALID',
      'At least one grant operation is required.',
    );
  }
  const operations = [...new Set(value.map(String))].sort();
  if (operations.some((operation) => !OPERATIONS.has(operation))) {
    throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'Grant operation is unsupported.');
  }
  return operations;
}

function publicGrant(record) {
  return {
    schema: 'hashi_canvas_access_grant/v1',
    grant_id: record.grant_id,
    principal_type: record.principal_type,
    principal_id: record.principal_id,
    canvas_id: record.canvas_id,
    scope: structuredClone(record.scope),
    operations: [...record.operations],
    issued_by: record.issued_by,
    issued_at: record.issued_at,
    expires_at: record.expires_at,
    revoked_at: record.revoked_at || null,
  };
}

export class AccessGrantService {
  constructor({
    root,
    now,
    writeFile = writeAtomicJson,
    defaultTtlMs = 30 * 60 * 1000,
    maximumTtlMs = 24 * 60 * 60 * 1000,
  } = {}) {
    if (!root) throw new TypeError('AccessGrantService requires a sidecar root');
    this.file = path.join(root, 'grants.json');
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this.writeFile = writeFile;
    this.defaultTtlMs = defaultTtlMs;
    this.maximumTtlMs = maximumTtlMs;
  }

  readStore() {
    const value = readJsonOr(this.file, { schema: GRANT_SCHEMA, grants: [] });
    if (!matchesNamespacedContract(value?.schema, GRANT_SCHEMA) || !Array.isArray(value.grants)) {
      return { schema: GRANT_SCHEMA, grants: [] };
    }
    return { ...value, schema: GRANT_SCHEMA };
  }

  writeStore(store) {
    this.writeFile(this.file, {
      schema: GRANT_SCHEMA,
      grants: trimGrants(store.grants, GRANT_STORE_LIMIT, this.now()),
    });
  }

  buildRecord({
    principal_type: principalType = 'agent',
    principal_id: principalIdValue,
    canvas_id: canvasIdValue,
    scope = { kind: 'summary' },
    operations = ['discover', 'read'],
    issued_by: issuedByValue = 'local-owner',
    expires_at: expiresAtValue,
  }, { expiresNoLaterThan = Infinity } = {}) {
    const principalId = recordId(principalIdValue, 'principal_id');
    const canvasId = validateCanvasId(canvasIdValue);
    const issuedBy = recordId(issuedByValue, 'issued_by');
    if (!['agent', 'service'].includes(principalType)) {
      throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'Grant principal type is invalid.');
    }
    const issuedAt = this.now();
    const issuedTime = Date.parse(issuedAt);
    const requestedExpiry = expiresAtValue
      ? Date.parse(String(expiresAtValue))
      : issuedTime + this.defaultTtlMs;
    const expiresTime = Math.min(requestedExpiry, issuedTime + this.maximumTtlMs, expiresNoLaterThan);
    if (!Number.isFinite(expiresTime) || expiresTime <= issuedTime) {
      throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'Grant expiry is invalid.');
    }
    const record = {
      schema: 'hashi_canvas_access_grant/v1',
      grant_id: `cgrant-${crypto.randomUUID()}`,
      principal_type: principalType,
      principal_id: principalId,
      canvas_id: canvasId,
      scope: normalizeGrantScope(scope),
      operations: normalizeOperations(operations),
      issued_by: issuedBy,
      issued_at: issuedAt,
      expires_at: new Date(expiresTime).toISOString(),
      nonce_hash: crypto.createHash('sha256').update(crypto.randomBytes(32)).digest('hex'),
      revoked_at: null,
    };
    return record;
  }

  issue(options, limits) {
    const record = this.buildRecord(options, limits);
    const store = this.readStore();
    store.grants.push(record);
    this.writeStore(store);
    return publicGrant(record);
  }

  /**
   * The same record `issue` would write, built but not written.
   *
   * A caller may need to know what authority it is asking to materialise before
   * anything is persisted — the cross-machine entry derives an Agent's grant
   * from its credential, and the proposal service validates against that record
   * before it commits a Canvas change. Persisting it is a separate, later step,
   * so a refused or failed operation leaves the grant store untouched.
   */
  provisional(options) {
    return publicGrant(this.buildRecord(options));
  }

  ensure({
    principal_type: principalType = 'agent',
    principal_id: principalId,
    canvas_id: canvasId,
    scope,
    operations,
    issued_by: issuedBy,
    expires_at: expiresAt,
  }) {
    const normalizedScope = normalizeGrantScope(scope);
    const normalizedOperations = normalizeOperations(operations);
    const timestamp = Date.parse(this.now());
    const existing = this.readStore().grants.find((record) => (
      record.principal_type === principalType
      && record.principal_id === principalId
      && record.canvas_id === canvasId
      && !record.revoked_at
      && Date.parse(record.expires_at) > timestamp
      && JSON.stringify(record.scope) === JSON.stringify(normalizedScope)
      && normalizedOperations.every((operation) => record.operations.includes(operation))
    ));
    if (existing) return publicGrant(existing);
    return this.issue({
      principal_type: principalType,
      principal_id: principalId,
      canvas_id: canvasId,
      scope: normalizedScope,
      operations: normalizedOperations,
      issued_by: issuedBy,
      expires_at: expiresAt,
    });
  }

  revoke(grantIdValue, { revoked_by: revokedByValue = 'local-owner' } = {}) {
    const grantId = String(grantIdValue || '');
    if (!GRANT_ID.test(grantId)) {
      throw new CanvasAgentError('CANVAS_GRANT_REQUIRED', 'Canvas grant was not found.', {
        rpcMessage: 'NOT_FOUND',
        status: 404,
      });
    }
    const store = this.readStore();
    const record = store.grants.find((item) => item.grant_id === grantId);
    if (!record) {
      throw new CanvasAgentError('CANVAS_GRANT_REQUIRED', 'Canvas grant was not found.', {
        rpcMessage: 'NOT_FOUND',
        status: 404,
      });
    }
    if (!record.revoked_at) {
      record.revoked_at = this.now();
      record.revoked_by = recordId(revokedByValue, 'revoked_by');
      this.writeStore(store);
    }
    return publicGrant(record);
  }

  list({ canvas_id: canvasId, principal_id: principalId } = {}) {
    return this.readStore().grants
      .filter((record) => !canvasId || record.canvas_id === canvasId)
      .filter((record) => !principalId || record.principal_id === principalId)
      .map(publicGrant);
  }

  listForCaller(caller, { operation = 'discover' } = {}) {
    requireAuthenticatedCanvasCaller(caller);
    const timestamp = Date.parse(this.now());
    return this.readStore().grants
      .filter((record) => record.principal_type === caller.principal_type)
      .filter((record) => record.principal_id === caller.principal_id)
      .filter((record) => !record.revoked_at)
      .filter((record) => Date.parse(record.expires_at) > timestamp)
      .filter((record) => record.operations.includes(operation))
      .map(publicGrant);
  }

  require({
    caller,
    canvas_id: canvasIdValue,
    operation,
    grant_id: grantIdValue,
  }) {
    requireAuthenticatedCanvasCaller(caller);
    const canvasId = validateCanvasId(canvasIdValue);
    const store = this.readStore();
    const candidates = store.grants.filter((record) => (
      record.canvas_id === canvasId
      && record.principal_type === caller.principal_type
      && record.principal_id === caller.principal_id
      && (!grantIdValue || record.grant_id === grantIdValue)
      && record.operations.includes(operation)
      && !record.revoked_at
    ));
    if (!candidates.length) {
      throw new CanvasAgentError(
        'CANVAS_GRANT_REQUIRED',
        'A principal-bound Canvas access grant is required.',
        { status: 403 },
      );
    }
    const active = candidates.find((record) => Date.parse(record.expires_at) > Date.parse(this.now()));
    if (!active) {
      throw new CanvasAgentError(
        'CANVAS_GRANT_EXPIRED',
        'The Canvas access grant has expired.',
        { status: 403 },
      );
    }
    return publicGrant(active);
  }

  /**
   * The live grant that already covers this request, or null.
   *
   * `require` is the right guard when a missing grant is simply a refusal. This
   * is for callers that must tell "holds nothing yet" apart from "holds a grant
   * these credentials would have bought": only the former may lead to a grant
   * being materialised, and only once the operation itself has been allowed.
   */
  active({
    caller,
    canvas_id: canvasIdValue,
    operation,
    grant_id: grantIdValue,
  }) {
    requireAuthenticatedCanvasCaller(caller);
    const canvasId = validateCanvasId(canvasIdValue);
    const timestamp = Date.parse(this.now());
    const record = this.readStore().grants.find((item) => (
      item.canvas_id === canvasId
      && item.principal_type === caller.principal_type
      && item.principal_id === caller.principal_id
      && (!grantIdValue || item.grant_id === grantIdValue)
      && item.operations.includes(operation)
      && !item.revoked_at
      && Date.parse(item.expires_at) > timestamp
    ));
    return record ? publicGrant(record) : null;
  }
}
