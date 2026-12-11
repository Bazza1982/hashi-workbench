import crypto from 'node:crypto';

import {
  CHAT_DRAFT_EVENT_NAME,
  normalizeDraftEventFingerprints,
} from '../../../shared/chat_draft_contract.js';
import {
  CHAT_PIN_EVENT_NAME,
  normalizeChatPinEventFingerprints,
} from '../../../shared/chat_pin_contract.js';

const ALLOWED_EVENT_FIELDS = new Set([
  'base_revision',
  'bluebox_id',
  'canvas_id',
  'change_counts',
  'event_id',
  'idempotent',
  'operation_id',
  'principal_id',
  'principal_type',
  'profile_id',
  'proposal_id',
  'reason',
  'revision',
  'risk',
  'source_adapter',
  'source_kind',
  'surface_id',
  'timestamp',
  'type',
  'version',
]);

const SAFE_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const SAFE_ADAPTER_ID = /^[a-z][a-z0-9_-]{0,79}\/v[1-9][0-9]{0,5}$/;

// HASHI bridge events use a separate minimal contract. They never pass the
// Canvas field whitelist; only the fields below may appear on the wire, so
// Remote URLs, credentials and internal diagnostics are never leaked to the
// browser event stream.
const HASHI_EVENT_NAMES = new Set([
  'hashi.session_change',
  'hashi.sse_state',
  'hashi.connection_status',
]);
const HASHI_CONNECTION_STATES = new Set([
  'connecting',
  'connected',
  'disconnected',
  'inactive',
  'unsupported',
]);
const HASHI_TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const HASHI_DISCOVERY_FIELDS = Object.freeze({
  instance_online: 'boolean',
  remote_authenticated: 'boolean',
  gateway_authenticated: 'boolean',
  workbench_online: 'boolean',
  gateway_status: 'string',
  reason_code: 'string',
});

function hashiToken(value, field) {
  const normalized = String(value || '').slice(0, 128);
  if (!HASHI_TOKEN_PATTERN.test(normalized)) {
    throw new Error(`Hashi event ${field} is invalid`);
  }
  return normalized;
}

function optionalHashiToken(value, field) {
  if (value === undefined || value === null || value === '') return undefined;
  return hashiToken(value, field);
}

function safeIdentifier(value, field) {
  const normalized = String(value || '').slice(0, 160);
  if (!SAFE_IDENTIFIER.test(normalized)) {
    throw new Error(`Canvas event ${field} is invalid`);
  }
  return normalized;
}

function safeAdapterId(value) {
  const normalized = String(value || '').slice(0, 160);
  if (!SAFE_ADAPTER_ID.test(normalized)) {
    throw new Error('Canvas event source_adapter is invalid');
  }
  return normalized;
}

function safeCountRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const output = {};
  for (const [key, count] of Object.entries(value)) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key)) continue;
    if (!Number.isSafeInteger(count) || count < 0 || count > 1_000_000) continue;
    output[key] = count;
  }
  return Object.keys(output).length ? output : undefined;
}

function normalizeHashiEvent(value, now) {
  const type = safeIdentifier(value.type, 'type');
  if (!HASHI_EVENT_NAMES.has(type)) {
    throw new Error(`Hashi event type ${type} is not supported`);
  }
  const event = {
    event_id: value.event_id
      ? safeIdentifier(value.event_id, 'event_id')
      : `evt-${crypto.randomUUID()}`,
    type,
    timestamp: String(value.timestamp || now()).slice(0, 80),
    connection_id: hashiToken(value.connection_id, 'connection_id'),
  };
  if (type === 'hashi.session_change') {
    event.agent_id = hashiToken(value.agent_id, 'agent_id');
    event.kind = hashiToken(value.kind, 'kind');
    const sessionId = optionalHashiToken(value.session_id, 'session_id');
    if (sessionId) event.session_id = sessionId;
    const runId = optionalHashiToken(value.run_id, 'run_id');
    if (runId) event.run_id = runId;
    if (value.seq !== undefined && value.seq !== null) {
      const seq = Number(value.seq);
      if (!Number.isSafeInteger(seq) || seq < 0) throw new Error('Hashi event seq is invalid');
      event.seq = seq;
    }
    if (value.ts !== undefined && value.ts !== null) {
      const ts = Number(value.ts);
      if (!Number.isFinite(ts)) throw new Error('Hashi event ts is invalid');
      event.ts = ts;
    }
  } else if (type === 'hashi.sse_state') {
    const state = String(value.state || '');
    if (!HASHI_CONNECTION_STATES.has(state)) throw new Error('Hashi event state is invalid');
    event.state = state;
    if (value.supported !== undefined) {
      if (typeof value.supported !== 'boolean') throw new Error('Hashi event supported is invalid');
      event.supported = value.supported;
    }
    if (value.resumed !== undefined) {
      if (typeof value.resumed !== 'boolean') throw new Error('Hashi event resumed is invalid');
      event.resumed = value.resumed;
    }
  } else if (type === 'hashi.connection_status') {
    const discovery = value.discovery_status;
    if (!discovery || typeof discovery !== 'object' || Array.isArray(discovery)) {
      throw new Error('Hashi event discovery_status is invalid');
    }
    const status = {};
    for (const [key, kind] of Object.entries(HASHI_DISCOVERY_FIELDS)) {
      if (discovery[key] === undefined) continue;
      if (kind === 'boolean') {
        if (typeof discovery[key] !== 'boolean') {
          throw new Error(`Hashi event discovery_status.${key} is invalid`);
        }
        status[key] = discovery[key];
      } else {
        status[key] = hashiToken(discovery[key], `discovery_status.${key}`);
      }
    }
    event.discovery_status = status;
  }
  return Object.freeze(event);
}

function normalizeEvent(value, now, namespaces) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Canvas event must be an object');
  }
  const isHashiEvent = typeof value.type === 'string' && value.type.startsWith('hashi.');
  const isDraftEvent = value.type === CHAT_DRAFT_EVENT_NAME;
  const isPinEvent = value.type === CHAT_PIN_EVENT_NAME;
  const unknown = isHashiEvent ? [] : Object.keys(value).filter((key) => (
    !ALLOWED_EVENT_FIELDS.has(key)
    && !((isDraftEvent || isPinEvent) && key === 'scope_fingerprints')
  ));
  if (unknown.length) {
    throw new Error(`Canvas event contains unsafe fields: ${unknown.join(', ')}`);
  }
  const type = safeIdentifier(value.type, 'type');
  if (!namespaces.some((namespace) => type.startsWith(`${namespace}.`))) {
    throw new Error(`Workbench event type must use an allowed namespace: ${namespaces.join(', ')}`);
  }
  if (isHashiEvent) {
    return normalizeHashiEvent(value, now);
  }
  const event = {
    event_id: value.event_id
      ? safeIdentifier(value.event_id, 'event_id')
      : `evt-${crypto.randomUUID()}`,
    type,
    timestamp: String(value.timestamp || now()).slice(0, 80),
  };
  for (const key of [
    'bluebox_id',
    'canvas_id',
    'operation_id',
    'principal_id',
    'principal_type',
    'profile_id',
    'proposal_id',
    'reason',
    'risk',
    'source_kind',
    'surface_id',
  ]) {
    if (value[key] !== undefined && value[key] !== null && value[key] !== '') {
      event[key] = safeIdentifier(value[key], key);
    }
  }
  if (value.source_adapter !== undefined && value.source_adapter !== null) {
    event.source_adapter = safeAdapterId(value.source_adapter);
  }
  for (const key of ['base_revision', 'revision', 'version']) {
    if (value[key] !== undefined) {
      const number = Number(value[key]);
      if (!Number.isSafeInteger(number) || number < 0) {
        throw new Error(`Canvas event ${key} is invalid`);
      }
      event[key] = number;
    }
  }
  if (isDraftEvent) {
    if (!Number.isSafeInteger(event.revision) || event.revision < 1) {
      throw new Error('Canvas event revision is invalid');
    }
    try {
      event.scope_fingerprints = normalizeDraftEventFingerprints(value.scope_fingerprints);
    } catch {
      throw new Error('Canvas event scope_fingerprints are invalid');
    }
  }
  if (isPinEvent) {
    if (!Number.isSafeInteger(event.revision) || event.revision < 1) {
      throw new Error('Workbench pinned-message event revision is invalid');
    }
    try {
      event.scope_fingerprints = normalizeChatPinEventFingerprints(value.scope_fingerprints);
    } catch {
      throw new Error('Workbench pinned-message event scope_fingerprints are invalid');
    }
  }
  if (value.idempotent !== undefined) event.idempotent = value.idempotent === true;
  const changeCounts = safeCountRecord(value.change_counts);
  if (changeCounts) event.change_counts = changeCounts;
  return Object.freeze(event);
}

export function normalizeCanvasEvent(value, now = () => new Date().toISOString()) {
  return normalizeEvent(value, now, ['canvas']);
}

export function normalizeWorkbenchEvent(value, now = () => new Date().toISOString()) {
  return normalizeEvent(value, now, ['canvas', 'minato', 'workbench', 'hashi']);
}

export class CanvasEventPublisher {
  constructor({
    capacity = 256,
    now,
    namespaces = ['canvas'],
  } = {}) {
    this.capacity = Math.max(16, Math.min(Number(capacity) || 256, 4096));
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this.namespaces = [...new Set(namespaces.map(String))];
    // Keep the original reset name so existing Canvas consumers continue to
    // recover after a shared-stream replay gap.
    this.resetEventType = 'canvas.events.reset';
    this.events = [];
    this.listeners = new Set();
  }

  publish(value) {
    const event = normalizeEvent(value, this.now, this.namespaces);
    this.events.push(event);
    if (this.events.length > this.capacity) {
      this.events.splice(0, this.events.length - this.capacity);
    }
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Event notifications are best-effort and never affect Canvas writes.
      }
    }
    return event;
  }

  since(eventId = '') {
    if (!eventId) return [];
    const index = this.events.findIndex((event) => event.event_id === eventId);
    if (index < 0) {
      return {
        events: [],
        reset_required: this.events.length > 0,
      };
    }
    return {
      events: this.events.slice(index + 1),
      reset_required: false,
    };
  }

  subscribe(listener) {
    if (typeof listener !== 'function') throw new TypeError('listener must be a function');
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export class WorkbenchEventPublisher extends CanvasEventPublisher {
  constructor(options = {}) {
    super({ ...options, namespaces: ['canvas', 'minato', 'workbench', 'hashi'] });
  }
}
