/** Consumer projection of HASHI's pinned Shared Demo v2 contract. No model/runtime state. */
export const PROTOCOL = 'hashi.shared-demo';
export const VERSION = 2;
export const MAX_BODY_BYTES = 32768;
export const MAX_RESPONSE_BYTES = 1024 * 1024;
export const MAX_TEXT_CHARS = 4000;
export const MAX_MESSAGE_CHARS = 32768;
export const MAX_PAGE = 100;
export const MAX_ATTACHMENTS = 8;
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const MAX_TOTAL_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const LOCALES = ['en', 'ja', 'zh-CN', 'zh-TW', 'ko', 'de', 'fr', 'ru', 'ar'];
export const STATES = ['queued', 'starting', 'generating', 'stopping', 'completed', 'failed', 'stopped'];
export const TERMINAL = new Set(['completed', 'failed', 'stopped']);
const ERRORS = {
  demo_invalid_request: 400, demo_identity_required: 401, demo_origin_denied: 403,
  demo_csrf_denied: 403, demo_object_not_found: 404, demo_idempotency_conflict: 409,
  demo_run_active: 409, demo_expired: 410, demo_message_too_large: 413,
  demo_rate_limited: 429, demo_busy: 429, demo_budget_exhausted: 429,
  demo_unavailable: 503, demo_protocol_mismatch: 503,
};
export class DemoError extends Error {
  constructor(code = 'demo_unavailable', retryAfter = 0) {
    super(code); this.name = 'DemoError'; this.code = Object.hasOwn(ERRORS, code) ? code : 'demo_unavailable';
    this.status = ERRORS[this.code];
    this.retryAfter = Number.isFinite(retryAfter) ? Math.min(3600, Math.max(0, Math.ceil(retryAfter))) : 0;
  }
}
export function errorDTO(error) {
  const e = error instanceof DemoError ? error : new DemoError();
  return { ok: false, error: { code: e.code, message_key: e.code.replace('demo_', 'demo.'),
    ...(e.retryAfter ? { retry_after_seconds: e.retryAfter } : {}) } };
}
function check(condition, code = 'demo_protocol_mismatch') { if (!condition) throw new DemoError(code); }
function obj(v) { check(v !== null && typeof v === 'object' && !Array.isArray(v)); return v; }
function str(v, max = 256, empty = false) {
  check(typeof v === 'string' && (empty || v.length > 0) && [...v].length <= max && v.isWellFormed()); return v;
}
function id(v) { check(typeof v === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(v)); return v; }
function cursor(v) { check(typeof v === 'string' && /^[A-Za-z0-9._~-]{0,2048}$/.test(v)); return v; }
function integer(v, min, max) { check(Number.isSafeInteger(v) && v >= min && v <= max); return v; }
function bool(v) { check(typeof v === 'boolean'); return v; }
function date(v) { str(v, 40); check(/Z$/.test(v) && Number.isFinite(Date.parse(v))); return v; }
function arr(v, max, map) { check(Array.isArray(v) && v.length <= max); return v.map(map); }
function state(v) { check(STATES.includes(v)); return v; }
function unique(items, key) { check(new Set(items.map(x => x[key])).size === items.length); return items; }
export function projectConfig(data) {
  const d = obj(data), c = obj(d.capabilities), l = obj(d.limits);
  check(d.ok === true && d.protocol === PROTOCOL && d.version === VERSION && d.mode === 'demo');
  check(d.ready === true, 'demo_unavailable');
  check(c.uploads === true);
  for (const name of ['voice', 'tools', 'agent_switch']) check(c[name] === false);
  check(c.events_transport === 'long-poll-json-v1');
  return { ok: true, protocol: PROTOCOL, version: VERSION, mode: 'demo', ready: true,
    capabilities: { new_session: bool(c.new_session), cancel: bool(c.cancel), text_deltas: bool(c.text_deltas),
      uploads: true, voice: false, tools: false, agent_switch: false, events_transport: c.events_transport },
    limits: { absolute_ttl_seconds: integer(l.absolute_ttl_seconds, 1, 86400),
      idle_ttl_seconds: integer(l.idle_ttl_seconds, 0, 86400), max_sessions: integer(l.max_sessions, 1, 3),
      max_input_chars: integer(l.max_input_chars, 1, MAX_TEXT_CHARS),
      max_request_bytes: integer(l.max_request_bytes, 128, MAX_BODY_BYTES),
      max_attachments_per_message: integer(l.max_attachments_per_message, 1, MAX_ATTACHMENTS),
      max_attachment_bytes: integer(l.max_attachment_bytes, 1024, MAX_ATTACHMENT_BYTES),
      max_total_attachment_bytes_per_message: integer(l.max_total_attachment_bytes_per_message, 1024, MAX_TOTAL_ATTACHMENT_BYTES) } };
}
function session(d) { obj(d); return { id: id(d.id), title: str(d.title, 120) }; }
function attachment(d) {
  obj(d);
  return { attachment_id: id(d.attachment_id), filename: str(d.filename, 255),
    media_type: str(d.media_type, 160), size_bytes: integer(d.size_bytes, 0, MAX_ATTACHMENT_BYTES),
    ...(d.modality == null ? {} : { modality: str(d.modality, 32) }),
    ...(d.state == null ? {} : { state: str(d.state, 32) }),
    ...(d.uploaded == null ? {} : { uploaded: bool(d.uploaded) }) };
}
function message(d) {
  obj(d); check(['user', 'assistant'].includes(d.role));
  return { message_id: id(d.message_id), role: d.role, text: str(d.text, MAX_MESSAGE_CHARS, true),
    attachments: unique(arr(d.attachments || [], MAX_ATTACHMENTS, attachment), 'attachment_id'),
    ...(d.run_id == null ? {} : { run_id: id(d.run_id) }) };
}
function activity(d) { if (d == null) return null; obj(d); return { run_id: id(d.run_id), state: state(d.state) }; }
export function projectLease(d) {
  obj(d); check(d.ok === true); const a = obj(d.agent);
  check(typeof d.csrf_token === 'string' && /^[A-Za-z0-9._~-]{16,256}$/.test(d.csrf_token));
  const expires = date(d.expires_at), idle = d.idle_expires_at == null ? null : date(d.idle_expires_at);
  return { ok: true, lease_epoch: id(d.lease_epoch), expires_at: expires, idle_expires_at: idle,
    csrf_token: str(d.csrf_token, 256), agent: { id: id(a.id), display_name: str(a.display_name, 120) },
    sessions: unique(arr(d.sessions, 3, session), 'id') };
}
export function projectResponse(route, d, { textDeltas = false } = {}) {
  obj(d); check(d.ok === true);
  if (route === 'config') return projectConfig(d);
  if (route === 'bootstrap' || route === 'me') return projectLease(d);
  if (route === 'sessions') return { ok: true, lease_epoch: id(d.lease_epoch), sessions: unique(arr(d.sessions, 3, session), 'id') };
  if (route === 'createSession') return { ok: true, lease_epoch: id(d.lease_epoch), session: session(d.session), replayed: bool(d.replayed) };
  if (route === 'end') return { ok: true };
  if (['stageAttachment', 'uploadAttachment', 'commitAttachment'].includes(route))
    return { ok: true, session_id: id(d.session_id), attachment: attachment(d.attachment) };
  if (route === 'run' || route === 'cancel') return { ok: true, session_id: id(d.session_id), run_id: id(d.run_id),
    state: state(d.state), ...(route === 'run' ? { message_id: id(d.message_id), replayed: bool(d.replayed) } : {}) };
  const envelope = { ok: true, lease_epoch: id(d.lease_epoch), session_id: id(d.session_id), cursor: cursor(d.cursor) };
  if (route === 'snapshot') return { ...envelope,
    messages: unique(arr(d.messages, MAX_PAGE, message), 'message_id'), activity: activity(d.activity),
    has_more: bool(d.has_more), ...(d.before == null ? {} : { before: cursor(d.before) }) };
  check(route === 'events');
  const events = arr(d.events, MAX_PAGE, e => {
    obj(e); check(e.lease_epoch === envelope.lease_epoch && e.session_id === envelope.session_id);
    const base = { event_id: id(e.event_id), sequence: integer(e.sequence, 0, Number.MAX_SAFE_INTEGER),
      lease_epoch: envelope.lease_epoch, session_id: envelope.session_id, kind: str(e.kind, 32) };
    if (['message.accepted', 'message.final'].includes(e.kind)) return { ...base, message: message(e.message) };
    if (e.kind === 'message.delta') {
      check(textDeltas); return { ...base, message_id: id(e.message_id), run_id: id(e.run_id), delta: str(e.delta, 8192, true) };
    }
    if (e.kind === 'run.status') return { ...base, run_id: id(e.run_id), state: state(e.state) };
    if (e.kind === 'run.error') return { ...base, run_id: id(e.run_id), code: Object.hasOwn(ERRORS, e.code) ? e.code : 'demo_unavailable' };
    check(e.kind === 'session.expired'); return base;
  });
  for (let i = 1; i < events.length; i++) check(events[i].sequence >= events[i - 1].sequence);
  return { ...envelope, events };
}
export function upstreamError(d, status, retryAfter = 0) {
  const code = d?.error?.code;
  if (Object.hasOwn(ERRORS, code) && ERRORS[code] === status)
    return new DemoError(code, Number(d.error.retry_after_seconds) || Number(retryAfter) || 0);
  return new DemoError('demo_unavailable');
}
const definitions = [
  ['GET', /^\/api\/demo\/config$/, 'config'], ['POST', /^\/api\/demo\/bootstrap$/, 'bootstrap'],
  ['GET', /^\/api\/demo\/me$/, 'me'], ['DELETE', /^\/api\/demo\/me$/, 'end'],
  ['GET', /^\/api\/demo\/sessions$/, 'sessions'], ['POST', /^\/api\/demo\/sessions$/, 'createSession'],
  ['GET', /^\/api\/demo\/sessions\/([A-Za-z0-9_-]{1,160})\/snapshot$/, 'snapshot'],
  ['GET', /^\/api\/demo\/sessions\/([A-Za-z0-9_-]{1,160})\/events$/, 'events'],
  ['POST', /^\/api\/demo\/sessions\/([A-Za-z0-9_-]{1,160})\/attachments$/, 'stageAttachment'],
  ['PUT', /^\/api\/demo\/sessions\/([A-Za-z0-9_-]{1,160})\/attachments\/([A-Za-z0-9_-]{1,160})\/content$/, 'uploadAttachment'],
  ['POST', /^\/api\/demo\/sessions\/([A-Za-z0-9_-]{1,160})\/attachments\/([A-Za-z0-9_-]{1,160})\/commit$/, 'commitAttachment'],
  ['POST', /^\/api\/demo\/sessions\/([A-Za-z0-9_-]{1,160})\/runs$/, 'run'],
  ['POST', /^\/api\/demo\/sessions\/([A-Za-z0-9_-]{1,160})\/runs\/([A-Za-z0-9_-]{1,160})\/cancel$/, 'cancel'],
];
export function matchRoute(method, target) {
  if (typeof target !== 'string' || !target.startsWith('/') || target.includes('#') || target.includes('\\')) throw new DemoError('demo_object_not_found');
  const [path, query = '', ...extra] = target.split('?');
  check(!extra.length, 'demo_invalid_request');
  if (path.includes('%')) throw new DemoError('demo_object_not_found');
  const found = definitions.find(([m, pattern]) => method === m && pattern.test(path));
  if (!found) throw new DemoError('demo_object_not_found');
  const match = path.match(found[1]), name = found[2], params = new URLSearchParams(query);
  const allowed = name === 'events' ? ['cursor', 'wait_seconds'] : name === 'snapshot' ? ['before'] : [];
  const seen = new Set();
  for (const [key, value] of params) {
    check(allowed.includes(key) && !seen.has(key), 'demo_invalid_request'); seen.add(key);
    if (key === 'wait_seconds') check(/^\d{1,2}$/.test(value) && Number(value) <= 20, 'demo_invalid_request');
    else check(/^[A-Za-z0-9._~-]{0,2048}$/.test(value), 'demo_invalid_request');
  }
  return { name, path: path + (query ? '?' + params.toString() : ''), sessionId: match[1],
    runId: name === 'cancel' ? match[2] : undefined,
    attachmentId: ['uploadAttachment', 'commitAttachment'].includes(name) ? match[2] : undefined,
    write: method !== 'GET', binary: name === 'uploadAttachment', method, wait: Number(params.get('wait_seconds') || 0) };
}
export function validateBody(route, body) {
  check(body !== null && typeof body === 'object' && !Array.isArray(body), 'demo_invalid_request');
  const allowed = route === 'bootstrap' ? ['locale']
    : route === 'createSession' ? ['idempotency_key', 'title']
      : route === 'stageAttachment' ? ['filename', 'media_type', 'size_bytes', 'sha256']
        : route === 'run' ? ['idempotency_key', 'text', 'attachments'] : [];
  check(Object.keys(body).every(k => allowed.includes(k)), 'demo_invalid_request');
  if (['createSession', 'run'].includes(route)) check(typeof body.idempotency_key === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(body.idempotency_key), 'demo_invalid_request');
  if (route === 'bootstrap' && body.locale !== undefined) check(LOCALES.includes(body.locale), 'demo_invalid_request');
  if (body.title !== undefined) check(typeof body.title === 'string' && body.title.trim().length > 0 && [...body.title].length <= 120 && body.title.isWellFormed(), 'demo_invalid_request');
  if (route === 'stageAttachment') {
    str(body.filename, 255); check(!/[\\/\u0000-\u001f]/u.test(body.filename) && !['.', '..'].includes(body.filename));
    str(body.media_type, 160); check(/^[^\s/]+\/[^\s/]+$/u.test(body.media_type));
    integer(body.size_bytes, 1, MAX_ATTACHMENT_BYTES);
    check(typeof body.sha256 === 'string' && /^[a-f0-9]{64}$/.test(body.sha256));
  }
  if (route === 'run') {
    check(typeof body.text === 'string' && body.text.isWellFormed(), 'demo_invalid_request');
    check([...body.text].length <= MAX_TEXT_CHARS, 'demo_message_too_large');
    check(Array.isArray(body.attachments) && body.attachments.length <= MAX_ATTACHMENTS, 'demo_invalid_request');
    const refs = body.attachments.map(item => { obj(item); check(Object.keys(item).length === 1); return id(item.attachment_id); });
    check(new Set(refs).size === refs.length && (body.text.trim().length > 0 || refs.length > 0), 'demo_invalid_request');
  }
  return body;
}
