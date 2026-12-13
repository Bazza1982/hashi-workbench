/** Presentation policy only. Never submit an Agent Run from this module. */
import { decodeLiveMediaEvent } from './liveMediaProtocol.js';
export const TERMINAL_PHASES = new Set(['ended', 'failed', 'interrupted']);
export const PREVIEW_CONFIRMATION_GRACE_MS = 15000;
const SCOPE_FIELDS = ['instance_id', 'instance_generation', 'agent_id', 'session_id', 'context_generation', 'call_id', 'call_epoch'];
const BUSY_FAILURE_MARKERS = Object.freeze([
  'busy', 'already_open', 'already_active', 'call_conflict', 'call_in_progress',
  'concurrent_call', 'call_limit',
]);

export function liveCallFailureKind(error) {
  const code = String(error?.code || error?.error_code || error?.message || '').trim().toLowerCase();
  const name = String(error?.name || '').trim().toLowerCase();
  if (code === 'live_cancelled') return 'cancelled';
  if (['content_filter', 'live_provider_content_filtered'].includes(code)) return 'content_filtered';
  if (code === 'live_provider_key_expired') return 'credential_expired';
  if (code === 'live_provider_key_invalid') return 'credential_invalid';
  if (code === 'live_credential_unavailable') return 'credentials_missing';
  if (code === 'live_provider_access_denied') return 'permission';
  if (code === 'live_not_enabled') return 'feature_disabled';
  if (code === 'live_provider_authentication_failed') return 'authentication';
  if (code === 'live_provider_quota_exceeded') return 'quota';
  if (code === 'live_provider_rate_limited') return 'rate_limited';
  if ([
    'live_phone_configuration_unavailable', 'live_phone_configuration_changed',
    'live_provider_request_rejected', 'live_provider_create_rejected', 'live_provider_unqualified',
    'live_provider_capability_unqualified', 'live_model_unqualified', 'live_voice_unqualified',
  ].includes(code)) return 'configuration';
  if (['notallowederror', 'permissiondeniederror', 'notfounderror', 'devicesnotfounderror'].includes(name)
      || ['live_browser_unavailable', 'live_media_track_unavailable'].includes(code)) return 'microphone';
  if (['live_outcome_unknown', 'live_read_failed'].includes(code)) return 'network';
  if ([
    'live_provider_unavailable', 'live_provider_create_failed', 'live_provider_create_unknown',
    'live_provider_count_failed', 'live_provider_answer_invalid',
  ].includes(code)) return 'provider_unavailable';
  if (Number(error?.status) === 409 || BUSY_FAILURE_MARKERS.some(marker => code.includes(marker))) return 'busy';
  return 'failed';
}


/** Service observations are distinct from whether an explicit first/retry attempt is permitted. */
export function liveCallAvailability(capability) {
  const observed = capability?.availability;
  if (['unverified', 'available', 'unavailable'].includes(observed?.state)) return observed;
  const reason = capability?.unavailable_reason || capability?.configuration_error || null;
  return { state: capability?.available === true ? 'unverified' : 'unavailable',
    reason: reason || (capability?.available === true ? null : 'live_phone_configuration_unavailable') };
}

export function projectLiveCallCapabilityFailure(capability, error) {
  if (!capability) return capability;
  const reason = String(error?.code || error?.error_code || '');
  const kind = liveCallFailureKind({ code: reason });
  if (!['credential_expired', 'credential_invalid', 'credentials_missing', 'feature_disabled',
    'permission', 'authentication', 'quota', 'rate_limited', 'configuration', 'provider_unavailable'].includes(kind))
    return capability;
  return { ...capability,
    available: !['credential_expired', 'credential_invalid', 'credentials_missing', 'feature_disabled'].includes(kind)
      && capability.available === true,
    unavailable_reason: reason, availability: { state: 'unavailable', reason } };
}

export function terminalPresentationAutoHideMs(phase) {
  return phase === 'ended' ? 3500 : null;
}
export function canonicalLiveSession(value) {
  const sessionId = value?.session_id ?? value?.sessionId;
  const contextGeneration = value?.context_generation ?? value?.contextGeneration;
  if (typeof sessionId !== 'string' || !sessionId
      || !Number.isSafeInteger(contextGeneration) || contextGeneration < 1) return null;
  return { session_id: sessionId, context_generation: contextGeneration };
}
export function sameCallScope(left, right) {
  return Boolean(left && right && SCOPE_FIELDS.every(key => left[key] === right[key] && left[key] !== undefined));
}
export function hasDurableCallBinding(scope) {
  return Boolean(scope && typeof scope.call_id === 'string' && scope.call_id
    && !scope.call_id.startsWith('preparing-')
    && Number.isSafeInteger(scope.call_epoch) && scope.call_epoch > 0);
}
export function createCallProjection(scope, maxFragments = 32768) {
  if (!scope || SCOPE_FIELDS.some(key => scope[key] === undefined)) throw new Error('live_scope_incomplete');
  return { scope: Object.freeze({ ...scope }), phase: 'connecting', phaseSequence: 0,
    fragments: {}, actions: [], opening: null, maxFragments, revision: 0, localClosed: false };
}
export function projectLiveAction(detail, sequence = 0) {
  if (!detail || typeof detail.action_id !== 'string' || !detail.action_id
      || detail.action_id.length > 200 || !['query', 'write', 'modify', 'cancel', 'execute'].includes(detail.kind)
      || !['accepted', 'running', 'verified', 'failed', 'unknown', 'cancelled'].includes(detail.status)) return null;
  const evidence = typeof detail.evidence_ref === 'string' ? detail.evidence_ref : '';
  const unsupported = detail.status === 'verified' && !evidence;
  return { id: detail.action_id, action_id: detail.action_id, kind: detail.kind,
    status: unsupported ? 'unknown' : detail.status,
    summary: unsupported ? '' : String(detail.summary || '').slice(0, 2000),
    evidence_ref: evidence, sequence };
}
export function restoreCallProjection(snapshot, prior = null) {
  const restored = { ...createCallProjection(snapshot.scope), ...prior, ...snapshot,
    scope: Object.freeze({ ...(prior?.scope || {}), ...snapshot.scope }) };
  if (snapshot.phase === 'failed') {
    restored.failureKind = liveCallFailureKind({
      code: snapshot.error_code || snapshot.termination_reason,
      status: snapshot.status,
    });
  }
  restored.actions = Array.isArray(snapshot.actions)
    ? snapshot.actions.map(item => projectLiveAction(item, snapshot.latest_sequence || 0)).filter(Boolean)
    : (prior?.actions || []);
  restored.fragments = snapshot.fragments || prior?.fragments || {};
  restored.revision = (prior?.revision || 0) + 1;
  return restored;
}
function fragmentIdentity(scope, id) { return JSON.stringify([scope.call_epoch, id]); }
function checkedFragment(detail) {
  if (!detail || typeof detail.provider_event_id !== 'string' || !detail.provider_event_id
      || detail.provider_event_id.length > 200 || !['user', 'assistant'].includes(detail.speaker)
      || typeof detail.text !== 'string' || new TextEncoder().encode(detail.text).length > 65536
      || !Number.isSafeInteger(detail.start_ms) || !Number.isSafeInteger(detail.end_ms)
      || detail.start_ms < 0 || detail.end_ms < detail.start_ms) throw new Error('live_fragment_invalid');
  return detail;
}
export function applyCallEvent(state, event, source = 'canonical', observedAtMs = Date.now()) {
  if (!sameCallScope(state.scope, event?.scope)) return state; // Fence late callbacks, not authorization.
  if (!['preview', 'canonical'].includes(source)) throw new Error('live_source_invalid');
  if (source === 'canonical' && (!Number.isSafeInteger(event.sequence) || event.sequence < 1)) throw new Error('live_sequence_invalid');
  if (event.kind === 'transcript.fragment') {
    const item = checkedFragment(event.detail);
    const key = fragmentIdentity(state.scope, item.provider_event_id);
    const previous = state.fragments[key];
    if (previous?.durable) {
      if (source === 'canonical' && ['text', 'speaker', 'start_ms', 'end_ms'].some(k => item[k] !== previous[k])) {
        throw new Error('live_event_identity_conflict');
      }
      return state; // A preview cannot replace the server's durable event.
    }
    // F85: a very long call must not stop projecting once the projection is full.
    // Evict the oldest evidence (preview first) and report how much was dropped,
    // instead of throwing on every later fragment.
    let fragments = state.fragments, dropped = state.droppedFragments || 0;
    if (!previous && Object.keys(fragments).length >= state.maxFragments) {
      const entries = Object.entries(fragments);
      const previews = entries.filter(([, value]) => !value.durable);
      const candidates = previews.length ? previews : entries;
      const [victim] = candidates.reduce((oldest, entry) => (entry[1].sequence <= oldest[1].sequence ? entry : oldest));
      fragments = { ...fragments };
      delete fragments[victim];
      dropped += 1;
    }
    const previewObservedAtMs = previous?.text === item.text && Number.isFinite(previous.previewObservedAtMs)
      ? previous.previewObservedAtMs : observedAtMs;
    return { ...state, revision: state.revision + 1, droppedFragments: dropped, fragments: { ...fragments,
      [key]: { ...item, key, durable: source === 'canonical', sequence: event.sequence || 0,
        ...(source === 'preview' ? { previewObservedAtMs } : {}) } } };
  }
  if (source === 'preview') return state; // Browser events cannot authorize canonical call state.
  if (event.kind === 'action.state') {
    const action = projectLiveAction(event.detail, event.sequence);
    if (!action) return state;
    const previous = state.actions?.find(item => item.id === action.id);
    if (previous && previous.sequence >= event.sequence) return state;
    return { ...state, revision: state.revision + 1,
      actions: [...(state.actions || []).filter(item => item.id !== action.id), action] };
  }
  if (event.kind === 'opening.state') {
    if (event.sequence <= (state.openingSequence || 0)) return state;
    return { ...state, opening: event.detail, openingSequence: event.sequence, revision: state.revision + 1 };
  }
  if (event.kind === 'call.state') {
    const phase = event.detail?.phase;
    if (!['connecting', 'active', 'recovering', 'ending', ...TERMINAL_PHASES].includes(phase)) throw new Error('live_phase_invalid');
    if (event.sequence <= state.phaseSequence || TERMINAL_PHASES.has(state.phase)) return state;
    const failureKind = phase === 'failed' ? liveCallFailureKind({
      code: event.detail?.error_code || event.detail?.reason,
      status: event.detail?.status,
    }) : state.failureKind;
    return { ...state, phase, failureKind, phaseSequence: event.sequence, revision: state.revision + 1 };
  }
  // Delegation is transport between the live voice and the same Agent. It is not
  // a presentation-layer permission gate and therefore creates no UI state.
  return state;
}
const INTERP_SENTENCE_END_RE = /[.!?。！？]["'”’)\]]*\s*$/u;
const INTERP_CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/gu;
const INTERP_LATIN_RE = /[A-Za-z]/g;
const INTERP_PAUSE_NEW_PARAGRAPH_MS = 5000;
const INTERP_MID_SENTENCE_MAX_GAP_MS = 15000;
const INTERP_PARAGRAPH_SOFT_LIMIT = 280;

function dominantScript(text) {
  const cjk = (String(text || '').match(INTERP_CJK_RE) || []).length;
  const latin = (String(text || '').match(INTERP_LATIN_RE) || []).length;
  if (!cjk && !latin) return '';
  return cjk >= latin ? 'cjk' : 'latin';
}

function joinInterpretationText(left, right) {
  const leftPart = String(left || '').trimEnd();
  const rightPart = String(right || '').trimStart();
  if (!leftPart) return rightPart;
  if (!rightPart) return leftPart;
  const lastChar = leftPart[leftPart.length - 1];
  const firstChar = rightPart[0];
  const needsSpace = /[A-Za-z0-9,.;:!?)\]"']/.test(lastChar) && /[A-Za-z0-9(["']/.test(firstChar);
  return needsSpace ? `${leftPart} ${rightPart}` : `${leftPart}${rightPart}`;
}

export function projectTranscriptRows(state, nowMs = Date.now()) {
  // Timestamp order is display policy; no silence threshold admits a task.
  const interpreting = state?.phone?.entrypoint === 'translate' || state?.phone?.mode === 'interpretation';
  const fragments = Object.values(state.fragments).sort((a, b) =>
    a.start_ms - b.start_ms || a.end_ms - b.end_ms || a.key.localeCompare(b.key));
  const rows = [];
  const latestBySpeaker = new Map();
  for (const part of fragments) {
    const unconfirmed = !part.durable && (TERMINAL_PHASES.has(state.phase)
      || !Number.isFinite(part.previewObservedAtMs)
      || nowMs - part.previewObservedAtMs >= PREVIEW_CONFIRMATION_GRACE_MS);
    const previous = latestBySpeaker.get(part.speaker);
    const other = latestBySpeaker.get(part.speaker === 'user' ? 'assistant' : 'user');
    const completeReplyBetween = previous && other
      && other.end_ms > previous.end_ms && other.end_ms < part.start_ms
      && (other.end_ms - other.start_ms >= 800 || /[.!?。！？]\s*$/u.test(other.text));
    if (interpreting) {
      const partText = String(part.text || '').trim();
      if (!partText) continue;
      const script = dominantScript(partText);
      const prevRow = rows.length ? rows[rows.length - 1] : null;
      const lastSameSpeaker = prevRow && prevRow.speaker === part.speaker ? prevRow : null;
      const gapMs = lastSameSpeaker ? part.start_ms - lastSameSpeaker.end_ms : Infinity;
      const scriptSwitched = Boolean(lastSameSpeaker && lastSameSpeaker._script && script && lastSameSpeaker._script !== script);
      const sentenceEnded = Boolean(lastSameSpeaker && INTERP_SENTENCE_END_RE.test(lastSameSpeaker.text));
      const shouldMerge = Boolean(lastSameSpeaker) && !scriptSwitched && (
        (!sentenceEnded && gapMs < INTERP_MID_SENTENCE_MAX_GAP_MS)
        || (sentenceEnded && gapMs < INTERP_PAUSE_NEW_PARAGRAPH_MS && lastSameSpeaker.text.length < INTERP_PARAGRAPH_SOFT_LIMIT)
      );
      if (shouldMerge) {
        lastSameSpeaker.text = joinInterpretationText(lastSameSpeaker.text, partText);
        lastSameSpeaker.end_ms = Math.max(lastSameSpeaker.end_ms, part.end_ms);
        lastSameSpeaker.durable = lastSameSpeaker.durable && part.durable;
        lastSameSpeaker.unconfirmed = lastSameSpeaker.unconfirmed || unconfirmed;
        lastSameSpeaker.sourceIds.push(part.provider_event_id);
        if (script) lastSameSpeaker._script = script;
      } else {
        const row = { ...part, text: partText, unconfirmed, sourceIds: [part.provider_event_id], _script: script };
        rows.push(row);
      }
      continue;
    }
    if (previous && part.start_ms - previous.end_ms <= 1200 && !completeReplyBetween) {
      previous.text += part.text; // Do not trim, deduplicate words, or insert spaces.
      previous.end_ms = Math.max(previous.end_ms, part.end_ms);
      previous.durable = previous.durable && part.durable;
      previous.unconfirmed = previous.unconfirmed || unconfirmed;
      previous.sourceIds.push(part.provider_event_id);
    } else {
      const row = { ...part, unconfirmed, sourceIds: [part.provider_event_id] };
      rows.push(row);
      latestBySpeaker.set(part.speaker, row);
    }
  }
  if (interpreting) {
    for (const row of rows) delete row._script;
  }
  return rows;
}
export function normalizeLivePreview(event, scope) {
  const normalized = event?.kind ? event : decodeLiveMediaEvent(event);
  if (normalized?.kind !== 'transcript.fragment') return null;
  return { scope, kind: 'transcript.fragment', detail: normalized.detail };
}
export function recoverableForegroundCall(contextInfo, entrypoint = 'phone') {
  const call = contextInfo?.foreground_call;
  const binding = call?.binding;
  const actualEntry = call?.phone?.entrypoint || (call?.phone?.mode === 'interpretation' ? 'translate' : 'phone');
  if (actualEntry !== entrypoint) return null;
  if (!call || !['recovering', 'ending'].includes(call.phase)
      || typeof call.call_id !== 'string' || !call.call_id
      || !binding || binding.call_id !== call.call_id
      || !['instance_id', 'instance_generation', 'agent_id', 'session_id']
        .every(key => typeof binding[key] === 'string' && binding[key])
      || !Number.isSafeInteger(binding.context_generation) || binding.context_generation < 1
      || !Number.isSafeInteger(binding.call_epoch) || binding.call_epoch < 1) return null;
  return call;
}
export function canStartCall({ capability, readOnly, demo, recording, canonicalSession, otherCall }) {
  const session = canonicalLiveSession(canonicalSession);
  return capability?.available === true && capability?.protocol_version === '1.0'
    && !readOnly && !demo && !recording && !otherCall && Boolean(session);
}
export function liveCallControlsDisabled(phase, requestPending = false, hangupRetryAvailable = false) {
  const ending = Boolean(requestPending) || phase === 'ending';
  return { other: ending, hangup: Boolean(requestPending) || (phase === 'ending' && !hangupRetryAvailable) };
}
export function elapsedLabel(milliseconds) {
  const seconds = Math.floor(Math.max(0, Number(milliseconds) || 0) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
