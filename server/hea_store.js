/**
 * HEA v1 durable store: append-only journal + periodic snapshot.
 *
 * Reasons for this shape instead of a full JSON rewrite or a native SQLite
 * dependency: Workbench declares Node >=22 <23 || >=24 <25; `node:sqlite` is
 * not available unflagged on all supported runtimes and adding a native
 * module would complicate packaged builds. An append-only journal keeps every
 * mutation O(1) on disk (one fsync per logical batch), preserves crash safety
 * (a torn tail line is discarded, never applied), and gives bounded replay on
 * restart. A snapshot is written atomically (fsync + rename) when the journal
 * grows, so replay cost stays small.
 *
 * One journal write batch is the unit of atomicity: event-to-job registration
 * and the cursor advance are committed together, so a crash can never advance
 * the cursor past an event whose Jobs were not durably recorded.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const HEA_EVENTS = Object.freeze([
  { id: 'agent.run.completed', label: 'Agent finished a round' },
  { id: 'agent.run.failed', label: 'Agent encountered a failure' },
]);
const EVENT_IDS = new Set(HEA_EVENTS.map((event) => event.id));
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
const MAX_PROMPT = 12000;
const COMPACT_AFTER_BYTES = 4 * 1024 * 1024;

export const HEA_JOB_STATES = Object.freeze([
  'pending',            // matched event durably registered; nothing attempted yet
  'preparing',          // resolving target Session
  'ready',              // request body + idempotency identity durably recorded
  'admitting',          // Run POST may have started
  'accepted',           // HASHI returned a confirmed Run ID
  'rejected',           // HASHI definitively rejected admission (permanent)
  'retry_pending',      // safe pre-admission retry scheduled
  'needs_reconciliation', // admission outcome uncertain
  'cancelled',          // rule paused/deleted before admission
]);
const NON_TERMINAL = new Set([
  'pending', 'preparing', 'ready', 'admitting', 'retry_pending', 'needs_reconciliation',
]);
// Pre-admission states may be cancelled safely when a rule is paused or
// deleted: no POST can have reached HASHI from any of them (the 'admitting'
// record is written durably BEFORE the first byte of the POST is sent).
const PRE_ADMISSION = new Set(['pending', 'preparing', 'ready', 'retry_pending']);
// Admission-uncertain states hold evidence of a POST that may already be
// admitted. Pause/Delete must never destroy their request identity; they are
// parked for reconciliation instead of being blindly cancelled.
const ADMISSION_UNCERTAIN = new Set(['admitting', 'needs_reconciliation']);
const UNCERTAIN_CODES = {
  paused: 'hea_rule_paused_admission_uncertain',
  deleted: 'hea_rule_deleted_admission_uncertain',
};
export const HEA_CANCEL_SEMANTICS = Object.freeze({
  PRE_ADMISSION: [...PRE_ADMISSION],
  ADMISSION_UNCERTAIN: [...ADMISSION_UNCERTAIN],
  UNCERTAIN_CODES: { ...UNCERTAIN_CODES },
});

export function problem(code, status = 400) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

export function validateHeaRule(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw problem('hea_rule_invalid');
  const canvas_id = String(input.canvas_id || '').trim();
  const source_agent_id = String(input.source_agent_id || '').trim().toLowerCase();
  const target_agent_id = String(input.target_agent_id || '').trim().toLowerCase();
  const event_type = String(input.event_type || '');
  const prompt = String(input.prompt || '').trim();
  if (!ID.test(canvas_id) || !ID.test(source_agent_id) || !ID.test(target_agent_id)) {
    throw problem('hea_rule_identity_invalid');
  }
  // Same-Agent automation is allowed: Agent A completing a run may prompt
  // Agent A again. The automation_origin guard on the feed prevents a
  // self-triggered loop by default.
  if (!EVENT_IDS.has(event_type)) throw problem('hea_event_not_supported');
  if (!prompt || prompt.length > MAX_PROMPT) throw problem('hea_prompt_invalid');
  return { canvas_id, source_agent_id, target_agent_id, event_type, prompt };
}

export function stableJobId(instanceId, ruleId, eventId) {
  return 'job-' + crypto.createHash('sha256')
    .update([String(instanceId), String(ruleId), String(eventId)].join(':'))
    .digest('hex').slice(0, 48);
}

function atomicJsonWrite(target, value) {
  const temporary = `${target}.tmp-${process.pid}-${crypto.randomUUID()}`;
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, `${JSON.stringify(value)}\n`, 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = null;
    fs.renameSync(temporary, target);
  } finally {
    if (descriptor !== null && descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch { /* already closed */ }
    }
    try { fs.rmSync(temporary, { force: true }); } catch { /* already renamed */ }
  }
}

function emptyData() {
  return { schema: 1, rules: [], cursors: {}, jobs: {}, jobOrder: [] };
}

export class HeaStore {
  constructor({ root, compactAfterBytes = COMPACT_AFTER_BYTES } = {}) {
    if (!root) throw new TypeError('HEA root required');
    this.root = path.resolve(root);
    this.compactAfterBytes = Number(compactAfterBytes) || COMPACT_AFTER_BYTES;
    this.file = path.join(this.root, 'event-automations-v1.json'); // legacy/compat location
    this.snapshotPath = path.join(this.root, 'event-automations-v1.snapshot.json');
    this.journalPath = path.join(this.root, 'event-automations-v1.journal');
    this.seq = 0;
    this.data = emptyData();
    this._listeners = new Set();
    this._load();
  }

  onChange(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _notify(connectionIds) {
    for (const listener of this._listeners) {
      try { listener(connectionIds); } catch { /* observation only */ }
    }
  }

  _migrateLegacy() {
    if (fs.existsSync(this.snapshotPath) || fs.existsSync(this.journalPath)) return;
    if (!fs.existsSync(this.file)) return;
    const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    if (parsed?.schema !== 1 || !Array.isArray(parsed.rules)
        || !parsed.cursors || typeof parsed.cursors !== 'object'
        || !parsed.jobs || typeof parsed.jobs !== 'object') {
      throw problem('hea_persisted_state_invalid', 500);
    }
    const data = emptyData();
    data.rules = parsed.rules.map((rule) => ({ ...rule }));
    data.cursors = parsed.cursors;
    for (const [job_id, job] of Object.entries(parsed.jobs)) {
      data.jobs[job_id] = { ...job };
      data.jobOrder.push(job_id);
    }
    atomicJsonWrite(this.snapshotPath, { seq: 0, data });
    fs.renameSync(this.file, `${this.file}.migrated-${Date.now()}`);
  }

  _load() {
    fs.mkdirSync(this.root, { recursive: true });
    this._migrateLegacy();
    const data = emptyData();
    let seq = 0;
    if (fs.existsSync(this.snapshotPath)) {
      const snapshot = JSON.parse(fs.readFileSync(this.snapshotPath, 'utf8'));
      if (!snapshot || typeof snapshot !== 'object' || !Number.isSafeInteger(snapshot.seq)
          || !snapshot.data || snapshot.data.schema !== 1) {
        throw problem('hea_persisted_state_invalid', 500);
      }
      seq = snapshot.seq;
      Object.assign(data, snapshot.data);
      if (!Array.isArray(data.rules) || !Array.isArray(data.jobOrder)
          || !data.cursors || typeof data.cursors !== 'object'
          || !data.jobs || typeof data.jobs !== 'object') {
        throw problem('hea_persisted_state_invalid', 500);
      }
    }
    if (fs.existsSync(this.journalPath)) {
      seq = this._repairAndReplayJournal(data, seq);
    }
    this.seq = seq;
    this.data = data;
  }

  reload() {
    this._load();
  }

  /**
   * Replay the Journal record by record on byte-accurate boundaries and
   * repair a torn final tail exactly once.
   *
   * A Journal record is one JSON line terminated by LF. Crash scenarios can
   * leave a damaged FINAL segment: a partial JSON line, a record cut before
   * its trailing newline, or a truncated multi-byte UTF-8 sequence. Those are
   * recoverable: the committed prefix (snapshot + valid records) stays
   * authoritative and only the invalid tail is truncated, so the next append
   * resumes at the correct byte offset and sequence number.
   *
   * An unparseable segment that is NOT final is corruption in the middle of
   * committed operations: valid records exist after it, so silently
   * truncating would discard committed work. The loader fails loudly instead
   * and leaves the file untouched for explicit repair.
   */
  _repairAndReplayJournal(data, baseSeq) {
    let seq = baseSeq;
    const buffer = fs.readFileSync(this.journalPath);
    if (!buffer.length) return seq;
    let offset = 0;
    let lastValidEnd = 0;
    let finalSegmentInvalid = false;
    const endsWithNewline = buffer[buffer.length - 1] === 0x0a;
    for (let index = 0; index <= buffer.length; index += 1) {
      if (index < buffer.length && buffer[index] !== 0x0a) continue;
      const segment = buffer.subarray(offset, index);
      const text = segment.toString('utf8').trim();
      if (!text) {
        offset = index + 1;
        continue;
      }
      const isFinal = index === buffer.length;
      let op;
      try {
        op = JSON.parse(segment.toString('utf8'));
      } catch {
        if (!isFinal) {
          throw problem('hea_persisted_state_invalid', 500);
        }
        finalSegmentInvalid = true;
        break;
      }
      if (!op || !Number.isSafeInteger(op.seq) || op.seq <= 0) {
        throw problem('hea_persisted_state_invalid', 500);
      }
      if (op.seq > seq) {
        this._applyOp(op, data);
        seq = op.seq;
      }
      lastValidEnd = index + 1;
      offset = index + 1;
    }
    if (finalSegmentInvalid && lastValidEnd < buffer.length) {
      // Repair once: keep only the fully committed prefix. The torn bytes
      // never became a committed operation (they were not applied above),
      // so truncating them discards nothing durable.
      fs.truncateSync(this.journalPath, lastValidEnd);
      return seq;
    }
    if (!finalSegmentInvalid && !endsWithNewline) {
      // A complete record survived without its trailing newline: accept it,
      // then restore the record separator so future appends never glue onto
      // this record's bytes.
      fs.appendFileSync(this.journalPath, '\n');
    }
    return seq;
  }

  _applyOp(op, data) {
    switch (op.kind) {
      case 'rule_add': {
        if (!op.rule?.rule_id) throw problem('hea_persisted_state_invalid', 500);
        if (!data.rules.some((rule) => rule.rule_id === op.rule.rule_id)) data.rules.push(op.rule);
        break;
      }
      case 'rule_update': {
        const rule = data.rules.find((item) => item.rule_id === op.rule_id);
        if (rule) Object.assign(rule, op.patch || {});
        break;
      }
      case 'rule_remove': {
        const rule = data.rules.find((item) => item.rule_id === op.rule_id);
        if (rule) {
          rule.deleted_at = op.at;
          rule.enabled = false;
        }
        for (const [job_id, state] of Object.entries(op.cancelled_jobs || {})) {
          const job = data.jobs[job_id];
          if (job && PRE_ADMISSION.has(job.state)) {
            job.state = 'cancelled';
            job.error_code = state;
            job.updated_at = op.at;
            job.request_body = null;
          }
        }
        for (const [job_id, state] of Object.entries(op.uncertain_jobs || {})) {
          const job = data.jobs[job_id];
          if (job && ADMISSION_UNCERTAIN.has(job.state)) {
            job.state = 'needs_reconciliation';
            job.no_resubmit = true;
            job.error_code = job.error_code || state;
            job.updated_at = op.at;
          }
        }
        break;
      }
      case 'jobs_cancel': {
        for (const [job_id, state] of Object.entries(op.cancelled_jobs || {})) {
          const job = data.jobs[job_id];
          if (job && PRE_ADMISSION.has(job.state)) {
            job.state = 'cancelled';
            job.error_code = state;
            job.updated_at = op.at;
            job.request_body = null;
          }
        }
        for (const [job_id, state] of Object.entries(op.uncertain_jobs || {})) {
          const job = data.jobs[job_id];
          if (job && ADMISSION_UNCERTAIN.has(job.state)) {
            job.state = 'needs_reconciliation';
            job.no_resubmit = true;
            job.error_code = job.error_code || state;
            job.updated_at = op.at;
          }
        }
        break;
      }
      case 'cursor_set': {
        data.cursors[op.connection_id] = { instance_id: op.instance_id, cursor: op.cursor };
        break;
      }
      case 'job_upsert': {
        const existing = data.jobs[op.job_id];
        const merged = { ...(existing || {}), ...(op.patch || {}), updated_at: op.at };
        data.jobs[op.job_id] = merged;
        if (!existing) data.jobOrder.push(op.job_id);
        break;
      }
      case 'event_register': {
        for (const entry of op.jobs || []) {
          const existing = data.jobs[entry.job_id];
          const merged = { ...(existing || {}), ...(entry.patch || {}), updated_at: op.at };
          data.jobs[entry.job_id] = merged;
          if (!existing) data.jobOrder.push(entry.job_id);
        }
        if (op.connection_id) {
          data.cursors[op.connection_id] = {
            instance_id: op.instance_id,
            cursor: op.cursor,
          };
        }
        break;
      }
      default:
        throw problem('hea_persisted_state_invalid', 500);
    }
  }

  _commit(ops, { durable = true } = {}) {
    fs.mkdirSync(this.root, { recursive: true });
    const at = new Date().toISOString();
    const records = [];
    let descriptor;
    try {
      descriptor = fs.openSync(this.journalPath, 'a', 0o600);
      for (const op of ops) {
        this.seq += 1;
        const record = { seq: this.seq, ...op, at };
        fs.writeSync(descriptor, `${JSON.stringify(record)}\n`);
        records.push(record);
      }
      // Durable commits must survive power loss before the caller may act on
      // them (registration, cursor advance, ready/admitting phases). Derived
      // states are reproducible and skip the sync so the journal stays cheap.
      if (durable) fs.fsyncSync(descriptor);
    } finally {
      if (descriptor !== null && descriptor !== undefined) {
        try { fs.closeSync(descriptor); } catch { /* already closed */ }
      }
    }
    for (const record of records) this._applyOp(record, this.data);
    this._maybeCompact(at);
    this._notify([...new Set(ops.map((op) => op.connection_id).filter(Boolean))]);
  }

  _maybeCompact() {
    let size = 0;
    try { size = fs.statSync(this.journalPath).size; } catch { return; }
    if (size < this.compactAfterBytes) return;
    atomicJsonWrite(this.snapshotPath, { seq: this.seq, data: this.data });
    const rotated = `${this.journalPath}.old-${this.seq}`;
    try {
      fs.renameSync(this.journalPath, rotated);
    } catch { return; /* raced compaction; snapshot already durable */ }
    fs.rmSync(rotated, { force: true });
  }

  // ---- rules ----------------------------------------------------------------
  list({ canvasId } = {}) {
    return this.data.rules
      .filter((rule) => !rule.deleted_at && (!canvasId || rule.canvas_id === canvasId))
      .map((rule) => ({ ...rule }));
  }

  rule(ruleId) {
    const rule = this.data.rules.find((item) => item.rule_id === ruleId);
    return rule && !rule.deleted_at ? { ...rule } : null;
  }

  ruleIncludingDeleted(ruleId) {
    const rule = this.data.rules.find((item) => item.rule_id === ruleId);
    return rule ? { ...rule } : null;
  }

  active(connectionId) {
    return this.data.rules.filter(
      (rule) => rule.enabled && !rule.deleted_at && (!connectionId || rule.connection_id === connectionId),
    ).map((rule) => ({ ...rule }));
  }

  add(rule, { connectionId, instanceId, startCursor, validation = null, enabled = true }) {
    if (!ID.test(connectionId) || !ID.test(instanceId) || !Number.isSafeInteger(startCursor) || startCursor < 0) {
      throw problem('hea_connection_binding_invalid');
    }
    if (this.data.rules.some((existing) => !existing.deleted_at
        && existing.connection_id === connectionId && existing.instance_id !== instanceId)) {
      throw problem('hea_connection_already_bound_to_another_instance', 409);
    }
    const now = new Date().toISOString();
    const entry = {
      ...validateHeaRule(rule),
      rule_id: 'hea-' + crypto.randomUUID(),
      enabled: enabled !== false,
      connection_id: connectionId,
      instance_id: instanceId,
      start_cursor: startCursor,
      validation: validation || { state: 'pending', checked_at: null },
      created_at: now,
      updated_at: now,
    };
    const prior = this.data.cursors[connectionId];
    const ops = [{ kind: 'rule_add', rule: entry, connection_id: connectionId }];
    // Existing subscriptions retain their older cursor so other rules do not
    // lose events. A first subscription baselines from startCursor. A rule
    // created disabled has no subscription yet: its cursor is established
    // atomically when it is enabled.
    if (entry.enabled && (!prior || prior.instance_id !== instanceId)) {
      ops.push({ kind: 'cursor_set', connection_id: connectionId, instance_id: instanceId, cursor: startCursor });
    }
    this._commit(ops);
    return { ...entry };
  }

  setEnabled(ruleId, enabled, { cancelPending = false, startCursor = null } = {}) {
    const entry = this.data.rules.find((rule) => rule.rule_id === ruleId && !rule.deleted_at);
    if (!entry) throw problem('hea_rule_not_found', 404);
    if (typeof enabled !== 'boolean') throw problem('hea_enabled_invalid');
    if (enabled && startCursor !== null && (!Number.isSafeInteger(startCursor) || startCursor < 0)) {
      throw problem('hea_cursor_invalid');
    }
    const at = new Date().toISOString();
    const patch = { enabled, updated_at: at };
    if (enabled && startCursor !== null) {
      // Resume establishes a NEW trigger baseline atomically with the enable
      // transition: events from the paused interval (cursor <= startCursor)
      // can never match, and a concurrent feed page can only observe the
      // rule with both fields already applied.
      patch.start_cursor = startCursor;
    }
    const ops = [{
      kind: 'rule_update', rule_id: ruleId,
      patch,
      connection_id: entry.connection_id,
    }];
    if (enabled && startCursor !== null) {
      const prior = this.data.cursors[entry.connection_id];
      // A rule created while the event feed was unavailable starts disabled
      // and therefore owns no subscription baseline yet. Initialise the
      // missing connection cursor in the SAME atomic commit as the enable, so
      // the engine starts from the fresh cursor and never replays historical
      // events. An existing cursor (used by other rules) is preserved.
      if (!prior || prior.instance_id !== entry.instance_id) {
        ops.push({
          kind: 'cursor_set', connection_id: entry.connection_id,
          instance_id: entry.instance_id, cursor: startCursor,
        });
      }
    }
    if (!enabled && cancelPending) {
      const cancelled = {};
      const uncertain = {};
      for (const [job_id, job] of Object.entries(this.data.jobs)) {
        if (job.rule_id !== ruleId) continue;
        if (PRE_ADMISSION.has(job.state)) {
          cancelled[job_id] = 'hea_rule_paused_before_admission';
        } else if (ADMISSION_UNCERTAIN.has(job.state)) {
          uncertain[job_id] = UNCERTAIN_CODES.paused;
        }
      }
      if (Object.keys(cancelled).length) {
        ops.push({ kind: 'jobs_cancel', cancelled_jobs: cancelled });
      }
      if (Object.keys(uncertain).length) {
        ops.push({ kind: 'jobs_cancel', uncertain_jobs: uncertain });
      }
    }
    this._commit(ops);
    return this.rule(ruleId);
  }

  remove(ruleId) {
    const entry = this.data.rules.find((rule) => rule.rule_id === ruleId && !rule.deleted_at);
    if (!entry) throw problem('hea_rule_not_found', 404);
    const at = new Date().toISOString();
    const cancelled = {};
    const uncertain = {};
    for (const [job_id, job] of Object.entries(this.data.jobs)) {
      if (job.rule_id !== ruleId) continue;
      if (PRE_ADMISSION.has(job.state)) {
        cancelled[job_id] = 'hea_rule_deleted_before_admission';
      } else if (ADMISSION_UNCERTAIN.has(job.state)) {
        uncertain[job_id] = UNCERTAIN_CODES.deleted;
      }
    }
    this._commit([{
      kind: 'rule_remove', rule_id: ruleId, at, cancelled_jobs: cancelled, uncertain_jobs: uncertain,
      connection_id: entry.connection_id,
    }]);
    return {
      rule_id: ruleId,
      cancelled: Object.keys(cancelled).length,
      uncertain: Object.keys(uncertain).length,
    };
  }

  // ---- cursors ---------------------------------------------------------------
  cursor(connectionId, instanceId) {
    const current = this.data.cursors[connectionId];
    return current?.instance_id === instanceId ? current.cursor : null;
  }

  markCursor(connectionId, instanceId, cursor) {
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw problem('hea_cursor_invalid');
    this._commit([{ kind: 'cursor_set', connection_id: connectionId, instance_id: instanceId, cursor }]);
  }

  // ---- jobs -------------------------------------------------------------------
  job(id) {
    const job = this.data.jobs[id];
    return job ? { job_id: id, ...job } : null;
  }

  recordJob(id, patch, { durable = true } = {}) {
    const existing = this.data.jobs[id];
    const connection_id = patch.connection_id || existing?.connection_id || '';
    this._commit([{ kind: 'job_upsert', job_id: id, patch, connection_id }], { durable });
    return this.job(id);
  }

  /**
   * Durably register every eligible rule match for one source event and
   * advance the cursor in the same journal batch. This is the single
   * atomicity point for the "never advance past an event until all matches
   * are recorded" invariant.
   */
  registerEventMatches({ connectionId, instanceId, event, cursor, rules }) {
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw problem('hea_cursor_invalid');
    const at = new Date().toISOString();
    const jobs = [];
    for (const rule of rules) {
      const job_id = stableJobId(instanceId, rule.rule_id, event.event_id);
      if (this.data.jobs[job_id]) continue; // durable dedupe, any state
      jobs.push({
        job_id,
        patch: {
          rule_id: rule.rule_id,
          canvas_id: rule.canvas_id,
          connection_id: connectionId,
          instance_id: instanceId,
          source_event_id: event.event_id,
          source_run_id: event.run_id || '',
          source_session_id: event.session_id || '',
          source_agent_id: event.agent_id,
          event_type: event.type,
          occurred_at: event.occurred_at || at,
          state: 'pending',
          attempts: 0,
          next_attempt_at: at,
          error_code: null,
          run_id: null,
          target_session_id: null,
          context_generation: null,
          idempotency_key: 'hea:' + job_id,
          request_body: null,
          created_at: at,
          root_event_id: event.event_id,
          parent_job_id: null,
          automation_origin: 'hea',
          chain_id: job_id,
          hop_count: 1,
        },
      });
    }
    this._commit([{
      kind: 'event_register',
      connection_id: connectionId,
      instance_id: instanceId,
      cursor,
      jobs,
    }]);
    return jobs.map((entry) => entry.job_id);
  }

  nextDispatchable(connectionId, now = Date.now()) {
    const nowIso = new Date(now).toISOString();
    for (const job_id of this.data.jobOrder) {
      const job = this.data.jobs[job_id];
      if (!job || job.connection_id !== connectionId) continue;
      if (!NON_TERMINAL.has(job.state)) continue;
      if (job.state === 'needs_reconciliation') {
        const due = !job.next_attempt_at || job.next_attempt_at <= nowIso;
        if (!due) continue;
        const rule = this.ruleIncludingDeleted(job.rule_id);
        if (!rule) continue;
        return { job_id, ...job };
      }
      if (job.state !== 'pending' && job.state !== 'retry_pending') continue;
      const rule = this.rule(job.rule_id);
      if (!rule || !rule.enabled) continue;
      const due = !job.next_attempt_at || job.next_attempt_at <= nowIso;
      if (!due) continue;
      return { job_id, ...job };
    }
    return null;
  }

  nextRetryAt(connectionId, now = Date.now()) {
    const nowIso = new Date(now).toISOString();
    let earliest = null;
    for (const job_id of this.data.jobOrder) {
      const job = this.data.jobs[job_id];
      if (!job || job.connection_id !== connectionId) continue;
      if (!NON_TERMINAL.has(job.state) || !job.next_attempt_at) continue;
      if (job.next_attempt_at <= nowIso) return 0;
      const remaining = new Date(job.next_attempt_at).getTime() - now;
      if (remaining > 0 && (earliest === null || remaining < earliest)) earliest = remaining;
    }
    return earliest;
  }

  /**
   * Unfinished jobs that must be reconciled or recovered after a restart.
   */
  recoverableJobs(connectionId) {
    const rows = [];
    for (const job_id of this.data.jobOrder) {
      const job = this.data.jobs[job_id];
      if (!job || job.connection_id !== connectionId) continue;
      if (!NON_TERMINAL.has(job.state)) continue;
      rows.push({ job_id, ...job });
    }
    return rows;
  }

  recentJobs(canvasId, limit = 50) {
    const matched = [];
    for (let index = this.data.jobOrder.length - 1; index >= 0 && matched.length < limit; index -= 1) {
      const job = this.data.jobs[this.data.jobOrder[index]];
      if (!job || (canvasId && job.canvas_id !== canvasId)) continue;
      matched.push({
        job_id: this.data.jobOrder[index],
        rule_id: job.rule_id,
        canvas_id: job.canvas_id,
        instance_id: job.instance_id,
        state: job.state,
        source_event_id: job.source_event_id,
        source_agent_id: job.source_agent_id,
        run_id: job.run_id || null,
        error_code: job.error_code || null,
        attempts: job.attempts || 0,
        updated_at: job.updated_at,
      });
    }
    return matched;
  }

  jobStats(connectionId = null) {
    const counts = {};
    for (const job_id of this.data.jobOrder) {
      const job = this.data.jobs[job_id];
      if (!job || (connectionId && job.connection_id !== connectionId)) continue;
      counts[job.state] = (counts[job.state] || 0) + 1;
    }
    return counts;
  }

  connectionIds() {
    const ids = new Set();
    for (const rule of this.data.rules) if (rule.connection_id) ids.add(rule.connection_id);
    for (const job_id of this.data.jobOrder) {
      const job = this.data.jobs[job_id];
      if (job?.connection_id) ids.add(job.connection_id);
    }
    return [...ids];
  }
}
