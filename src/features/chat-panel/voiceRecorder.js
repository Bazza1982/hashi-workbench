import { chooseRecorderOptions, recordingExtension, HUB_VOICE_LIMITS, VOICE_LIMITS } from '../../../shared/voiceFormatPolicy.js';
import { createBrowserUuid } from '../../browserId.js';

const busyPhases = new Set(['permission_pending', 'recording', 'stopping', 'uploading']);
const permissionErrorNames = new Set(['NotAllowedError', 'PermissionDeniedError', 'SecurityError']);
const initial = () => ({ phase: 'idle', elapsedMs: 0, notice: '', cancelArmed: false,
  recording: null, confirmation: null, uncertain: false });

// The Permissions API is the only way to tell a real "the site was refused" from
// "the browser refused this particular request" (no activation, a permissions
// policy or an operating-system block). Browsers without a microphone descriptor
// resolve to "unknown" instead of letting this code guess.
async function microphonePermission() {
  const permissions = globalThis.navigator?.permissions;
  if (typeof permissions?.query !== 'function') return 'unknown';
  try {
    const status = await permissions.query({ name: 'microphone' });
    return status?.state === 'denied' ? 'denied' : status?.state === 'granted' ? 'granted' : 'unknown';
  } catch { return 'unknown'; }
}

// A rejected capture used to be called "permission denied" whatever the browser
// actually said. Name the cause the browser reported so the advice matches it.
function captureNotice(error, permission) {
  if (typeof error?.code === 'string' && error.code) return error.code;
  if (error?.message === 'no_verified_audio_format') return 'no_verified_audio_format';
  switch (error?.name) {
    case 'NotAllowedError': case 'PermissionDeniedError': case 'SecurityError':
      return permission === 'denied' ? 'permission_denied' : 'microphone_blocked';
    case 'NotFoundError': case 'DevicesNotFoundError':
      return 'microphone_missing';
    case 'NotReadableError': case 'TrackStartError': case 'AbortError': case 'OverconstrainedError':
      return 'microphone_unavailable';
    case 'NotSupportedError':
      return 'no_verified_audio_format';
    case 'TypeError':
      return 'recording_unavailable';
    default: return 'recording_failed';
  }
}

/** Owns the asynchronous recorder lifetime; React only maps gestures and renders state. */
export function createVoiceRecorder({
  getUserMedia, Recorder, prepare, send, currentScope, enabled = () => true, confirmationEnabled = enabled,
  capability = () => null, onCapability = () => {},
  onChange = () => {}, now = () => performance.now(),
  interval = setInterval, clearTimer = clearInterval,
  makeId = createBrowserUuid, hubManaged = false, limits = hubManaged ? HUB_VOICE_LIMITS : VOICE_LIMITS,
  permissionState = microphonePermission,
}) {
  let state = initial();
  let active = null;
  let disposed = false;

  const publish = (patch) => {
    state = { ...state, ...patch };
    if (!disposed) onChange(state);
  };
  const matches = (operation) => !disposed && active === operation
    && !operation.cancelled && operation.scope.scopeKey === currentScope()?.scopeKey;
  const release = (operation) => {
    if (operation.timer != null) clearTimer(operation.timer);
    operation.timer = null;
    for (const [track, handler] of operation.trackHandlers || []) track.removeEventListener?.('ended', handler);
    operation.trackHandlers = [];
    for (const track of operation.stream?.getTracks?.() || []) track.stop();
    operation.stream = null;
  };
  const cancel = (notice = 'cancelled') => {
    const operation = active;
    active = null;
    if (operation) {
      operation.cancelled = true;
      operation.abort.abort();
      if (operation.recorder && operation.recorder.state !== 'inactive') {
        try { operation.recorder.stop(); } catch { /* Already interrupted by the device. */ }
      }
      release(operation);
    }
    publish({ ...initial(), notice });
  };

  async function upload(operation, recording) {
    if (!matches(operation)) return cancel('scope_changed');
    if (!enabled()) {
      // A new draft, attachment or running request can temporarily block Send
      // without changing this recording's conversation. Keep the usable Blob.
      if (!state.recording) publish({ phase: 'retained', recording, notice: 'interrupted', uncertain: false });
      return;
    }
    publish({ phase: 'uploading', recording, notice: '', uncertain: false });
    try {
      const delivery = await send({ ...recording, signal: operation.abort.signal });
      if (matches(operation)) {
        if (delivery?.confirmation_required === true && delivery?.confirmation) {
          active = null;
          publish({ ...initial(), notice: 'message_confirmation_required' });
        } else if (delivery?.voice_confirmation) {
          publish({ phase: 'confirmation', recording, confirmation: delivery.voice_confirmation,
            notice: 'voice_confirmation_required', uncertain: false });
        } else {
          active = null;
          publish({ ...initial(), notice: 'sent' });
        }
      }
    } catch (error) {
      if (matches(operation)) {
        // An upload can be the first place the instance says this conversation
        // carries no voice. That answer is as authoritative as the preflight one.
        if (error.code === 'voice_not_supported') {
          onCapability({ scopeKey: operation.scope.scopeKey, supported: false, notice: 'voice_not_supported' });
        }
        // No retry is automatic: older basic media APIs do not provide reliable
        // end-to-end replay even when they accept an idempotency field.
        publish({ phase: 'failed', recording, notice: error.code || 'voice_upload_failed',
          uncertain: error.uncertain !== false && error.accepted !== false });
      }
    }
  }

  async function decide(decision) {
    const operation = active;
    const confirmation = state.confirmation;
    if (!operation || !confirmation || !matches(operation)
        || !['confirm', 'discard', 'keep'].includes(decision)) return;
    if (decision === 'confirm' && !confirmationEnabled()) return;
    publish({ phase: decision === 'confirm' ? 'confirming' : 'discarding', notice: '', uncertain: false });
    try {
      await send({ ...state.recording, signal: operation.abort.signal,
        voiceConfirmation: confirmation, voiceDecision: decision });
      if (matches(operation)) {
        active = null;
        // Keeping the transcript is silent: the words are already back in the
        // composer, so a status line there only repeats what the person sees.
        publish({ ...initial(), notice: decision === 'confirm' ? 'sent' : decision === 'keep' ? '' : 'confirmation_discarded' });
      }
    } catch (error) {
      if (matches(operation)) {
        publish({ phase: 'confirmation', recording: state.recording, confirmation,
          notice: error.code || 'voice_confirmation_outcome_unknown',
          uncertain: decision === 'confirm' && error.uncertain !== false });
      }
    }
  }

  function completed(operation) {
    release(operation);
    if (!matches(operation)) return;
    const elapsedMs = Math.max(0, operation.stoppedAt - operation.startedAt);
    const mimeType = operation.recorder.mimeType || operation.mimeType;
    let blob;
    try {
      recordingExtension(mimeType);
      blob = new Blob(operation.chunks, { type: mimeType });
    } catch { return cancel('no_verified_audio_format'); }
    operation.chunks = [];
    if (elapsedMs < limits.minDurationMs || !blob.size) return cancel('too_short');
    const recording = { ...operation.scope, blob, idempotencyKey: operation.id,
      originatedAt: operation.originatedAt, sourceMessageId: operation.id, durationMs: elapsedMs };
    if (blob.size > limits.maxBytes) {
      // F63: keep the only capture of what the user said and state why it cannot
      // be sent. Discarding it here turned a length limit into silent data loss.
      return publish({ phase: 'retained', elapsedMs, recording, notice: 'too_large', cancelArmed: false });
    }
    if (operation.sendIntent) void upload(operation, recording);
    else publish({ phase: 'retained', elapsedMs, recording, notice: operation.stopReason || 'interrupted', cancelArmed: false });
  }

  function finish({ sendIntent = true, reason = '' } = {}) {
    const operation = active;
    if (!operation || !busyPhases.has(state.phase) || state.phase === 'uploading' || state.phase === 'stopping') return;
    if (!operation.recorder || state.phase === 'permission_pending') return cancel('cancelled');
    if (state.cancelArmed) return cancel('cancelled');
    operation.sendIntent = sendIntent;
    if (sendIntent && !operation.originatedAt) operation.originatedAt = new Date().toISOString();
    operation.stopReason = reason;
    operation.stoppedAt = now();
    publish({ phase: 'stopping', cancelArmed: false });
    if (operation.timer != null) clearTimer(operation.timer);
    operation.timer = null;
    // Final dataavailable is emitted before stop. The stop listener, not this
    // call site, assembles the file and starts an explicitly requested upload.
    try {
      if (operation.recorder.state !== 'inactive') operation.recorder.stop();
    } catch { cancel('recording_failed'); }
  }

  async function begin({ pointerId = null, clientX = 0, keyboard = false } = {}) {
    if (disposed || active || !enabled()) return;
    const scope = currentScope();
    if (!scope?.scopeKey || !scope.agentId || !scope.sessionId || !scope.connectionId) {
      return publish({ ...initial(), notice: 'voice_connection_unavailable' });
    }
    // F26: once this conversation is known not to carry voice, do not open the
    // device at all. Asking first and closing afterwards still produced a real
    // microphone request, and a simultaneous browser refusal replaced the
    // instance's own reason with a permission complaint the user cannot fix.
    const known = capability();
    if (known?.supported === false && known.notice) return publish({ ...initial(), notice: known.notice });
    if (!getUserMedia || !Recorder) return publish({ ...initial(), notice: 'recording_unavailable' });
    let options;
    try { options = chooseRecorderOptions(Recorder); }
    catch (error) { return publish({ ...initial(), notice: error.message }); }
    const operation = { scope: { ...scope }, pointerId, clientX, keyboard,
      abort: new AbortController(), id: makeId(), chunks: [], bytes: 0, mimeType: options.mimeType,
      cancelled: false, sendIntent: false, startedAt: 0, stoppedAt: 0 };
    active = operation;
    publish({ ...initial(), phase: 'permission_pending', mode: keyboard ? 'toggle' : 'hold' });
    try {
      // The capture request runs before the first await so it stays inside the
      // press or click that produced it. WebKit only honours the activation of the
      // current task and rejects a deferred getUserMedia() with NotAllowedError,
      // which this UI used to report as a denial the user never made. Remote
      // preparation still runs in parallel and can no longer hold the prompt.
      let captureFailure = null;
      const streamPromise = Promise.resolve(getUserMedia({ audio: true }))
        .catch((error) => { captureFailure = error; throw error; })
        .then((stream) => {
          if (!stream) return null;
          if (!matches(operation)) { for (const track of stream.getTracks()) track.stop(); return null; }
          operation.stream = stream;
          return stream;
        });
      // A rejected permission request is reported by the awaited paths below.
      streamPromise.catch(() => {});
      let boundScope;
      try {
        boundScope = await prepare(operation.scope, { signal: operation.abort.signal });
      } catch (error) {
        if (error?.code === 'voice_not_supported') {
          // The instance itself answered. Publish that at once so both entries
          // stop offering voice, and report it even when this very attempt was
          // refused by the browser: the browser complaint is not the reason.
          onCapability({ scopeKey: operation.scope.scopeKey, supported: false, notice: 'voice_not_supported' });
          if (matches(operation)) cancel('voice_not_supported'); else release(operation);
          return;
        }
        // Preparation refused while the capture request was already in flight.
        // The failure below ends the operation, so the stream handler above
        // releases a late device grant instead of leaving the microphone open.
        throw captureFailure || error;
      }
      if (!matches(operation)) { release(operation); return; }
      onCapability({ scopeKey: operation.scope.scopeKey, supported: true, notice: '' });
      const stream = await streamPromise;
      if (!matches(operation) || !stream) { release(operation); return; }
      operation.scope = boundScope;
      const recorder = new Recorder(stream, options);
      operation.recorder = recorder;
      recorder.ondataavailable = (event) => {
        if (!matches(operation) || !event.data?.size) return;
        operation.chunks.push(event.data);
        operation.bytes += event.data.size;
        if (operation.bytes >= limits.maxBytes && state.phase === 'recording') finish({ sendIntent: false, reason: 'limit_reached' });
      };
      recorder.onstop = () => {
        recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
        if (!operation.stoppedAt) { operation.stoppedAt = now(); operation.stopReason = 'interrupted'; }
        completed(operation);
      };
      recorder.onerror = () => finish({ sendIntent: false, reason: 'recording_failed' });
      operation.trackHandlers = stream.getTracks().map((track) => {
        const handler = () => finish({ sendIntent: false, reason: 'interrupted' });
        track.addEventListener?.('ended', handler);
        return [track, handler];
      });
      recorder.start(250);
      operation.startedAt = now();
      publish({ phase: 'recording', notice: '', elapsedMs: 0, mode: keyboard ? 'toggle' : 'hold' });
      operation.timer = interval(() => {
        if (!matches(operation)) return cancel('scope_changed');
        const elapsedMs = Math.max(0, now() - operation.startedAt);
        publish({ elapsedMs });
        if (elapsedMs >= limits.maxDurationMs) finish({ sendIntent: false, reason: 'limit_reached' });
      }, 100);
    } catch (error) {
      // Never turn a DOMException code into a notice: those codes are legacy
      // numbers, so the UI lost the text and fell back to a sending failure.
      const permission = permissionErrorNames.has(error?.name) ? await permissionState() : 'unknown';
      if (matches(operation)) cancel(captureNotice(error, permission));
      else release(operation);
    }
  }

  return {
    getState: () => state,
    begin, cancel,
    finish,
    move(pointerId, clientX) {
      if (active?.pointerId !== pointerId || state.phase !== 'recording') return;
      publish({ cancelArmed: active.clientX - clientX >= limits.cancelDistancePx });
    },
    release(pointerId) { if (active?.pointerId === pointerId && !active.keyboard) finish(); },
    keyboardToggle() {
      if (active?.keyboard && ['permission_pending', 'recording'].includes(state.phase)) finish();
      else if (!active) void begin({ keyboard: true });
    },
    retry() {
      if (!active || !state.recording || state.notice === 'voice_not_supported'
          || state.notice === 'too_large'
          || !['retained', 'failed'].includes(state.phase)) return;
      let recording = state.recording;
      if (!recording.originatedAt) {
        active.originatedAt ||= new Date().toISOString();
        recording = { ...recording, originatedAt:active.originatedAt };
      }
      void upload(active, recording);
    },
    confirm() { if (state.phase === 'confirmation') void decide('confirm'); },
    keep() { if (state.phase === 'confirmation') void decide('keep'); },
    discard() { if (state.phase === 'confirmation') void decide('discard'); else cancel(); },
    scopeChanged() { if (active && !matches(active)) cancel('scope_changed'); },
    // A capability that a later check finds restored cannot leave the refusal
    // line behind: the entries are offered again, so their reason goes with it.
    // Only the instance's own refusal is cleared here; every other notice
    // (a cancelled, unsupported format or oversized take) still belongs to the
    // attempt that produced it.
    capabilityRestored() {
      if (state.phase === 'idle' && state.notice === 'voice_not_supported') publish({ notice: '' });
    },
    // F24/F25: an interruption keeps the captured audio. Only an explicit cancel
    // throws it away, so a lost focus, hidden tab or transient offline state no
    // longer deletes the recording in progress.
    interrupt(reason = 'interrupted') {
      if (state.phase === 'recording') finish({ sendIntent: false, reason });
      else if (state.phase === 'permission_pending') cancel(reason);
    },
    dispose() { disposed = true; cancel(); },
  };
}
