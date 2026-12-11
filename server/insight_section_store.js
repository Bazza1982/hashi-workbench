import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { validateChatPinScopeToken } from '../shared/chat_pin_contract.js';

const DEFAULT_STATE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'state', 'workbench');
const SECTIONS = new Set(['workzone', 'usage', 'status', 'jobs', 'systemPrompts', 'parkedTopics']);
const MAX_SCOPES = 2048;

export class InsightSectionStoreError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}
function fail(code, status = 400) { throw new InsightSectionStoreError(code, status); }
function scopeToken(value) {
  try { return validateChatPinScopeToken(value); }
  catch { fail('insight_scope_invalid'); }
}
function validSections(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.entries(value).every(([key, open]) => SECTIONS.has(key) && typeof open === 'boolean');
}
function writeAtomically(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporary = `${filePath}.tmp-${crypto.randomUUID()}`;
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(fd, JSON.stringify(value), 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temporary, filePath);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.rmSync(temporary, { force: true }); } catch { /* already renamed */ }
  }
}

export class InsightSectionStore {
  constructor({ stateDir = process.env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR, onChange } = {}) {
    this.filePath = path.join(stateDir, 'insight-section-state.json');
    this.onChange = onChange;
  }
  load() {
    let state;
    try { state = JSON.parse(fs.readFileSync(this.filePath, 'utf8')); }
    catch (error) {
      if (error?.code === 'ENOENT') return { revision: 0, scopes: {} };
      fail('insight_state_unreadable', 500);
    }
    if (!state || !Number.isSafeInteger(state.revision) || state.revision < 0
      || !state.scopes || typeof state.scopes !== 'object' || Array.isArray(state.scopes)
      || Object.keys(state.scopes).length > MAX_SCOPES) fail('insight_state_corrupt', 500);
    for (const [scope, record] of Object.entries(state.scopes)) {
      try { scopeToken(scope); } catch { fail('insight_state_corrupt', 500); }
      if (!record || !Number.isSafeInteger(record.revision) || record.revision < 1
        || record.revision > state.revision || !validSections(record.sections)) fail('insight_state_corrupt', 500);
    }
    return state;
  }
  read(rawScope) {
    const scope = scopeToken(rawScope), state = this.load(), record = state.scopes[scope];
    return { ok: true, scope, revision: record?.revision || 0, sections: { ...(record?.sections || {}) } };
  }
  update(rawScope, section, open) {
    const scope = scopeToken(rawScope);
    if (!SECTIONS.has(section) || typeof open !== 'boolean') fail('insight_update_invalid');
    const state = this.load(), record = state.scopes[scope];
    if (record?.sections[section] === open) return this.read(scope);
    if (!record && Object.keys(state.scopes).length >= MAX_SCOPES) fail('insight_scope_limit', 409);
    state.revision += 1;
    state.scopes[scope] = { revision: state.revision, sections: { ...(record?.sections || {}), [section]: open } };
    writeAtomically(this.filePath, state);
    try { this.onChange?.({ revision: state.revision }); } catch { /* invalidation is advisory */ }
    return { ok: true, scope, ...state.scopes[scope] };
  }
}

export function createInsightSectionRouter({ store } = {}) {
  if (!store) throw new TypeError('InsightSectionStore required');
  const router = express.Router();
  const respond = (res, operation) => {
    res.set('Cache-Control', 'private, no-store');
    try { return res.json(operation()); }
    catch (error) {
      const known = error instanceof InsightSectionStoreError;
      return res.status(known ? error.status : 500).json({
        ok: false, error_code: known ? error.code : 'insight_sync_failed',
      });
    }
  };
  router.get('/:scope', (req, res) => respond(res, () => store.read(req.params.scope)));
  router.put('/:scope/:section', (req, res) => respond(res,
    () => store.update(req.params.scope, req.params.section, req.body?.open)));
  return router;
}
