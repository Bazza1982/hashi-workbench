// Supervision snapshot shaping. HASHI owns the meaning of every field; this
// module only decides what the console may claim. Nothing is invented: a field
// the instance did not report stays empty and the surface says so.

export const SUPERVISION_SWITCHES = Object.freeze(['administration', 'control', 'supervision']);

export const SUPERVISION_ROLES = Object.freeze(['standalone', 'administrator', 'managed']);

function text(value, limit = 200) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > limit ? trimmed.slice(0, limit) : trimmed;
}

function stamp(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return new Date(value > 1e12 ? value : value * 1000).toISOString();
  }
  return '';
}

function label(value, limit = 40) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > limit ? trimmed.slice(0, limit) : trimmed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function receiptRow(value) {
  const source = value && typeof value === 'object' ? value : null;
  if (!source) return null;
  const failed = source.ok === false;
  const applied = Array.isArray(source.applied) ? source.applied.filter(Boolean).join(', ') : '';
  const reason = label(source.error || (failed ? source.message : ''), 80);
  return {
    ok: source.ok === true ? true : (failed ? false : null),
    result: label(
      source.result || source.status || source.outcome
        || (source.ok === true ? (applied || 'applied') : '')
        || reason,
      80,
    ),
    reason,
    at: stamp(source.at || source.reported_at || source.updated_at),
  };
}

// A switch write returns only {ok, switches}: the rest of the snapshot (role,
// managed instances, receipts) still stands, so the receipt is merged into it
// instead of replacing it.
export function mergeSwitchReceipt(raw, receipt = {}) {
  const base = raw && typeof raw === 'object' ? raw : {};
  const switches = receipt && typeof receipt.switches === 'object' && receipt.switches ? receipt.switches : null;
  if (!switches) return base;
  return { ...base, switches: { ...(base.switches && typeof base.switches === 'object' ? base.switches : {}), ...switches } };
}

function list(value, limit = 50) {
  return Array.isArray(value) ? value.filter((entry) => entry && typeof entry === 'object').slice(0, limit) : [];
}

function roleOf(value) {
  const role = text(value, 32).toLowerCase();
  return SUPERVISION_ROLES.includes(role) ? role : 'standalone';
}

// One row per switch. HASHI reports three fixed switches; a value it did not
// report is off, which is also what the backend defaults to.
export function supervisionSwitches(raw = {}) {
  const source = raw && typeof raw.switches === 'object' && raw.switches ? raw.switches : {};
  return SUPERVISION_SWITCHES.map((name) => ({ name, on: source[name] === true }));
}

function instanceRow(entry, kind, t) {
  const id = text(entry.instance || entry.instance_id || entry.id || entry.name || entry.label, 80);
  const reported = text(entry.health || entry.status || entry.state || entry.role, 40);
  return {
    id,
    kind,
    label: text(entry.display_name || entry.name || entry.label, 80) || id,
    kindLabel: kind === 'managed' ? t.instanceManaged : t.instancePeer,
    status: reported,
    statusLabel: reported || t.instanceStatusUnknown,
    lastSeen: stamp(entry.last_report_at || entry.last_seen || entry.seen_at || entry.updated_at || entry.reported_at),
    lastReceipt: receiptRow(entry.last_receipt),
  };
}

function controlRow(entry, fallbackIndex, t) {
  return {
    at: stamp(entry.at || entry.updated_at || entry.recorded_at || entry.ts),
    kind: text(entry.kind || entry.command || entry.type || entry.action, 60),
    result: text(entry.result || entry.status || entry.outcome, 60),
    fallbackIndex,
    atLabel: t.controlEventAt,
  };
}

function managedControl(source, role) {
  const control = source.overlay?.control;
  if (role !== 'managed' || typeof control?.enforce !== 'boolean') return null;
  const locked = Array.isArray(control.locked)
    ? control.locked.map((capability) => text(capability, 80)).filter(Boolean)
    : [];
  const start = text(control.usage_window?.start, 5);
  const end = text(control.usage_window?.end, 5);
  return {
    enforced: control.enforce,
    locked,
    window: /^\d{2}:\d{2}$/.test(start) && /^\d{2}:\d{2}$/.test(end) ? `${start}–${end}` : '',
  };
}

// The single place the console reads. Every consumer (tabs, managed view,
// header summary) works from this shape so they cannot disagree.
export function normalizeSupervision(raw, t = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const role = roleOf(source.role);
  const managed = list(source.managed).map((entry) => instanceRow(entry, 'managed', t));
  const peers = list(source.peers).map((entry) => instanceRow(entry, 'peer', t));
  const administrator = source.administrator && typeof source.administrator === 'object'
    ? { instance: text(source.administrator.instance || source.administrator.id, 80) }
    : null;
  const lastApply = source.last_apply && typeof source.last_apply === 'object'
    ? { at: stamp(source.last_apply.at || source.last_apply.applied_at), result: text(source.last_apply.result || source.last_apply.status, 60) }
    : null;
  const events = list(source.events, 20).map((entry, index) => controlRow(entry, index, t));
  const audit = list(source.audit, 20).map((entry, index) => controlRow(entry, index, t));
  return {
    role,
    instance: text(source.instance, 80),
    policyVersion: label(source.policy_version, 40),
    updatedAt: stamp(source.updated_at),
    switches: supervisionSwitches(source),
    administrator,
    managed,
    peers,
    // HASHI's status payload has no peer list, so the header must be able to tell
    // "no peers" (a reported empty list) from "peers were never reported".
    peersKnown: Array.isArray(source.peers),
    overlay: source.overlay && typeof source.overlay === 'object' ? source.overlay : null,
    managedControl: managedControl(source, role),
    lastApply,
    events,
    audit,
    // Managed instances are configured by someone else: this console must not
    // offer switches or dispatch there, only show what was received.
    readOnly: role === 'managed',
  };
}

// The tabs that actually have something to show. A managed instance never gets
// configuration or control tabs — those are the administrator's surface.
export function supervisionTabs(model) {
  if (!model || model.readOnly) return ['overview'];
  return ['overview', 'instances', 'configuration', 'control', 'activity'];
}

export function supervisionCounts(model) {
  if (!model) return { switchesOn: 0, managed: 0, peers: null, events: 0 };
  return {
    switchesOn: model.switches.filter((entry) => entry.on).length,
    managed: model.managed.length,
    // `null` = the backend never reported peer rows; a reported empty list stays 0.
    peers: model.peersKnown ? model.peers.length : null,
    events: model.events.length,
  };
}

// Header/deep-link entry: true only for our own path so the layout switch can
// keep Canvas and Chat untouched.
export function isSupervisionPath(path) {
  const value = text(path, 200);
  return value === '/supervision' || value.startsWith('/supervision?');
}

// The alert entry needs an authorised source of identifiable policy events
// (docs/HASHI_SUPERVISION_M3.md:126-130). The summary supplies aggregate counters
// only: its event_counts mixes local events with counts of reports it received,
// and the local ones (clock_skew, state_modified) are lifetime counters that are
// never cut by when they happened -- only `received` is filtered by occurrence
// time (supervision.py:2811-2839). Turning those counters into "violations in
// this window" is what the review caught, so the surface states the source is
// unavailable instead, which is distinguishable from a real zero.
// Policy alerts are the supervision-deviation kinds and nothing else. Ordinary
// activity (agent.started, task.completed, task.failed, instance.online/offline)
// is not a violation, and a summary that never reports windowed policy events
// must not be turned into numbers here.
export const POLICY_EVENT_KINDS = Object.freeze(['clock_skew', 'state_modified']);

// Codes a refusal can arrive under: HASHI answers 401 not_authenticated, the
// proxy answers 403 supervision_forbidden, and both mean the same thing here.
export const UNAUTHORISED_CODES = Object.freeze([
  'supervision_forbidden',
  'supervision_unauthorised',
  'not_authenticated',
  'unauthorised',
  'forbidden',
]);

// One place decides whether a failed read was a refusal or a broken link.
export function reportFailure(error) {
  const code = String((error && error.code) || '');
  const status = Number((error && error.status) || 0);
  const unauthorised = UNAUTHORISED_CODES.includes(code) || status === 401 || status === 403;
  return { unauthorised, code: unauthorised ? 'supervision_unauthorised' : (code || 'supervision_unavailable') };
}

// Occurrence-time policy events, sanitised to kind, instant and instance. A
// backend that does not expose them yields null, which is not the same as none.
export function policyAlertsOf(raw) {
  if (!raw || !Array.isArray(raw.policy_events)) return null;
  const alerts = [];
  for (const entry of raw.policy_events) {
    if (!entry || typeof entry !== 'object') continue;
    const kind = String(entry.kind || '');
    if (!POLICY_EVENT_KINDS.includes(kind)) continue;
    const occurred = Number(entry.occurred_at);
    if (!Number.isFinite(occurred) || occurred <= 0) continue;
    alerts.push({ kind, occurredEpoch: Math.floor(occurred), instance: String(entry.instance || '').slice(0, 64) });
  }
  alerts.sort((a, b) => b.occurredEpoch - a.occurredEpoch);
  return alerts.slice(0, 20);
}

export const SUPERVISION_REPORTS = Object.freeze([
  { id: 'daily', windowSeconds: 86400, titleKey: 'reportDaily' },
  { id: 'weekly', windowSeconds: 604800, titleKey: 'reportWeekly' },
  { id: 'violations', windowSeconds: 604800, titleKey: 'reportViolations' },
]);

function countOf(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

// The summary HASHI keeps is counters only. This is what a report needs, and
// nothing else: no message text, prompts, paths or credentials can come through.
export function summariseReport(raw, windowSeconds = 86400) {
  const empty = {
    ok: false,
    windowSeconds,
    level: '',
    generatedAt: '',
    eventCount: 0,
    queuedCount: 0,
    managedInstances: 0,
    receivedTotal: 0,
    receivedCoverage: { counted: 0, windowSeconds, oldestEpoch: null },
    coverageReported: false,
    policySourceAvailable: false,
    policyAlerts: [],
  };
  if (!raw || typeof raw !== 'object') return empty;
  const coverage = raw.received_coverage && typeof raw.received_coverage === 'object' ? raw.received_coverage : {};
  // A backend that reports coverage says something even when it counted none; one
  // that never mentions it must not be read as a zero.
  const coverageReported = Boolean(raw.received_coverage && typeof raw.received_coverage === 'object');
  const policyAlerts = policyAlertsOf(raw);
  const oldestEpoch = Number(coverage.oldest_epoch);
   const received = raw.received && typeof raw.received === 'object' ? Object.values(raw.received) : [];
  return {
    ok: true,
    windowSeconds,
    level: label(raw.level, 20),
    generatedAt: text(raw.generated_at, 40),
    eventCount: countOf(raw.event_count),
    queuedCount: countOf((raw.queued || {}).count),
    managedInstances: countOf(raw.managed_instances),
    receivedTotal: received.reduce((sum, value) => sum + countOf(value), 0),
    receivedCoverage: {
      counted: countOf(coverage.counted),
      windowSeconds: countOf(coverage.window_seconds) || windowSeconds,
      oldestEpoch: Number.isFinite(oldestEpoch) && oldestEpoch > 0 ? Math.floor(oldestEpoch) : null,
    },
    coverageReported,
    policyAlerts: policyAlerts || [],
    policySourceAvailable: policyAlerts !== null,
  };
}

export default normalizeSupervision;