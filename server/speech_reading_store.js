// User-requested reading results belong to Workbench, separate from native leases.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const UUID = /^[0-9a-f-]{36}$/u;
// Speech audio is a replayable convenience, not an archive: a reading result and
// its audio expire 24h after they were written so the state directory does not
// grow without bound. Memory and logs keep the plain text instead.
export const SPEECH_READING_TTL_MS = 86_400_000;
const DEFAULT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../state/workbench');
export function readingError(code, status = 400) {
  return Object.assign(new Error(code), { code, status });
}
function bounded(value, max = 256) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f]/u.test(value)) {
    throw readingError('speech_source_invalid');
  }
  return value;
}
export function readingSource(value = {}) {
  return { session_id: bounded(value?.session_id), message_key: bounded(value?.message_key, 1024),
    context_generation: bounded(String(value?.context_generation ?? '')) };
}
export function performancePresentation(prepared, parts = []) {
  const context = prepared?.speechBody?.performance_context;
  const plan = context?.plan || {};
  const actual = parts.map(part => part.performance).filter(Boolean);
  return {
    pending: prepared?.performancePrepared !== true,
    requested: context?.enabled === true || prepared?.performanceRequested === true, planned: plan.applied === true,
    applied: parts.length > 0 && actual.length === parts.length && actual.every(item => item.applied === true),
    instructions: plan.applied === true ? String(plan.instructions || '').slice(0, 500) : '',
    source: context?.source === 'manual' ? 'manual' : 'automatic',
    planner_model: String(plan.planner_model || '').slice(0, 180),
    planning_ms: Number.isFinite(plan.planning_ms) ? plan.planning_ms : null,
    sampled: plan.sampled === true, reason: String(context?.reason || plan.reason || '').slice(0, 180),
  };
}
export class SpeechReadingStore {
  constructor({ root, env = process.env } = {}) {
    this.root = path.resolve(root || path.join(env.HASHI_WORKBENCH_STATE_DIR || DEFAULT, 'speech-readings'));
  }
  scope(connectionId, agent) {
    if (!connectionId || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/u.test(agent)) throw readingError('speech_agent_invalid');
    return path.join(this.root, createHash('sha256').update(JSON.stringify([connectionId, agent])).digest('hex'));
  }
  directory(connectionId, agent, id) {
    if (!UUID.test(String(id))) throw readingError('speech_job_not_found', 404);
    return path.join(this.scope(connectionId, agent), id);
  }
  async create(connectionId, agent, record) {
    const directory = this.directory(connectionId, agent, record.id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await this.save(directory, record);
    return directory;
  }
  async save(directory, record) {
    const pending = path.join(directory, 'record.' + randomUUID() + '.pending');
    try {
      await writeFile(pending, JSON.stringify(record), { mode: 0o600 });
      await rename(pending, path.join(directory, 'record.json'));
    } finally { await rm(pending, { force: true }); }
  }
  async get(connectionId, agent, id) {
    const directory = this.directory(connectionId, agent, id);
    try {
      const record = JSON.parse(await readFile(path.join(directory, 'record.json'), 'utf8'));
      if (record.version !== 1 || record.id !== id || record.connection_id !== connectionId
          || record.agent !== agent || !Array.isArray(record.parts)
          // F90: list filtering and sorting read these fields; a damaged value must
          // reject only this record, not break the whole library.
          || typeof record.sort_key !== 'string'
          || !record.source || typeof record.source !== 'object') throw readingError('speech_record_invalid', 500);
      return { record, directory };
    } catch (error) {
      if (error.code === 'ENOENT') throw readingError('speech_job_not_found', 404);
      throw error;
    }
  }
  async list(connectionId, agent, { sessionId = '', before = '', limit = 50 } = {}) {
    const scope = this.scope(connectionId, agent);
    let directories;
    try { directories = await readdir(scope, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') return { records: [], next: null }; throw error; }
    const records = [], unreadable = [];
    for (const entry of directories) {
      if (!entry.isDirectory() || !UUID.test(entry.name)) continue;
      let record;
      try { ({ record } = await this.get(connectionId, agent, entry.name)); }
      catch (error) {
        // F90: one damaged or unreadable record must not make the whole library
        // unlistable. Skip it and report the count so the loss stays visible.
        if (Number(error?.status) === 404) continue;
        unreadable.push(entry.name);
        console.warn('[hashi.speech] Skipping unreadable saved reading', {
          id: entry.name, code: error?.code || error?.message,
        });
        continue;
      }
      if (record.result?.skipped) continue;
      if (sessionId && record.source.session_id !== sessionId) continue;
      if (before && record.sort_key >= before) continue;
      records.push(record);
    }
    records.sort((a, b) => b.sort_key.localeCompare(a.sort_key));
    const count = Math.max(1, Math.min(100, Number(limit) || 50));
    return { records: records.slice(0, count), next: records.length > count ? records[count - 1].sort_key : null,
      unreadable: unreadable.length };
  }
  // Remove reading directories (record + audio) whose last write is older than
  // `ttlMs`. Expiry uses the directory mtime so it never depends on the record
  // schema. Returns the number of removed directories; unreadable entries are
  // skipped rather than aborting the sweep.
  async sweepExpired(now = Date.now(), ttlMs = SPEECH_READING_TTL_MS) {
    if (!Number.isFinite(now) || !Number.isFinite(ttlMs) || ttlMs <= 0) return 0;
    let scopes = [];
    try { scopes = await readdir(this.root, { withFileTypes: true }); } catch { return 0; }
    let removed = 0;
    for (const scope of scopes) {
      if (!scope.isDirectory()) continue;
      const scopePath = path.join(this.root, scope.name);
      let entries = [];
      try { entries = await readdir(scopePath, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (!entry.isDirectory() || !UUID.test(entry.name)) continue;
        const directory = path.join(scopePath, entry.name);
        let info;
        try { info = await stat(directory); } catch { continue; }
        if (now - info.mtimeMs < ttlMs) continue;
        try {
          await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
          removed += 1;
        } catch { /* keep sweeping the rest */ }
      }
    }
    return removed;
  }
  async delete(connectionId, agent, id) {
    const { directory } = await this.get(connectionId, agent, id);
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
