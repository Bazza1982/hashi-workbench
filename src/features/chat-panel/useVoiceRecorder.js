import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createVoiceRecorder } from './voiceRecorder.js';
import { fetchVoiceContext } from './voiceMessagePolicy.js';

export function useVoiceRecorder({ hubManaged, scopeKey, agentId, sessionId, connectionId, contextGeneration, enabled, confirmationEnabled = enabled, onSend }) {
  const props = useRef(null);
  props.current = { scopeKey, agentId, sessionId, connectionId, contextGeneration, enabled, confirmationEnabled, onSend };
  const [state, setState] = useState({ phase: 'idle', notice: '', elapsedMs: 0, recording: null, cancelArmed: false });
  const [availability, setAvailability] = useState({ scopeKey: '', supported: false, notice: '' });
  const machineRef = useRef(null);
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  // A probe is a snapshot; an answer to a real recording start is authoritative.
  // The epoch lets the newer of the two win instead of a late probe restoring a
  // capability the conversation has already lost.
  const capabilityEpoch = useRef(0);
  const reportCapability = useCallback((report) => {
    if (!report?.scopeKey || report.scopeKey !== scopeKeyRef.current) return;
    capabilityEpoch.current += 1;
    setAvailability((current) => (current.scopeKey === report.scopeKey
      && current.supported === Boolean(report.supported) && current.notice === (report.notice || ''))
      ? current : { scopeKey: report.scopeKey, supported: Boolean(report.supported), notice: report.notice || '' });
  }, []);
  const supported = availability.scopeKey === scopeKey && availability.supported;
  // The recorder is constructed once, so it reads the current answer through this
  // ref. Keeping the answer only in state left both entries enabled for a whole
  // session after a voice-context call had already said voice was not available.
  const capabilityRef = useRef(null);
  capabilityRef.current = { scopeKey,
    notice: availability.scopeKey === scopeKey ? availability.notice : '', supported };
  // Construct in the effect so React StrictMode's setup/cleanup/setup cycle gets
  // a fresh lifetime instead of reusing a disposed recorder.
  useEffect(() => {
    const machine = createVoiceRecorder({
      hubManaged, Recorder: globalThis.MediaRecorder,
      getUserMedia: globalThis.isSecureContext && globalThis.navigator?.mediaDevices?.getUserMedia
        ? (constraints) => navigator.mediaDevices.getUserMedia(constraints) : null,
      currentScope: () => props.current,
      enabled: () => props.current.enabled,
      confirmationEnabled: () => props.current.confirmationEnabled,
      capability: () => capabilityRef.current,
      onCapability: reportCapability,
      prepare: fetchVoiceContext,
      send: (recording) => props.current.onSend(recording),
      onChange: setState,
    });
    machineRef.current = machine;
    // F25: hiding the tab stops the recording but keeps the audio, so a phone
    // lock screen or an app switch no longer destroys what was already spoken.
    const visibility = () => {
      if (document.visibilityState !== 'visible'
          && ['permission_pending', 'recording'].includes(machine.getState().phase)) machine.interrupt('interrupted');
    };
    const escape = (event) => {
      if (event.key === 'Escape' && ['permission_pending', 'recording', 'stopping'].includes(machine.getState().phase)) {
        event.preventDefault(); machine.cancel();
      }
    };
    // F25: leaving the page follows the same stop-and-keep rule, so a page that
    // survives in the back/forward cache still has the audio. A full reload cannot
    // keep in-memory audio, and no cross-reload storage is added here.
    const pagehide = () => machine.interrupt('interrupted');
    document.addEventListener('visibilitychange', visibility);
    document.addEventListener('keydown', escape);
    window.addEventListener('pagehide', pagehide);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('pagehide', pagehide);
      machine.dispose();
      machineRef.current = null;
    };
  }, [hubManaged]);
  useEffect(() => { machineRef.current?.scopeChanged(); }, [scopeKey]);
  useEffect(() => {
    if (!enabled || !sessionId || !connectionId) return undefined;
    const abort = new AbortController();
    let stopped = false, inFlight = false, timer = null, failures = 0, nextAllowed = 0, settled = false;
    const clearTimer = () => { if (timer !== null) window.clearTimeout(timer); timer = null; };
    // A settled probe is not a permanent answer: the instance behind the same
    // connection can start or stop carrying voice. The re-reads are the
    // existing recovery signals (back to the foreground, network restored) and
    // the retry of a failed check, so an idle healthy conversation still makes
    // one query.
    const read = async ({ recheck = false } = {}) => {
      if (stopped || inFlight || (settled && !recheck) || Date.now() < nextAllowed) return;
      clearTimer(); inFlight = true;
      const epoch = capabilityEpoch.current;
      try {
        await fetchVoiceContext(props.current, { signal: abort.signal });
        if (!stopped && epoch === capabilityEpoch.current) {
          settled = true; setAvailability({ scopeKey, supported: true, notice: '' });
          // The entries are enabled again, so the refusal they were left with
          // must not stay on screen as if it were still true.
          machineRef.current?.capabilityRestored?.();
        }
      } catch (error) {
        if (stopped || abort.signal.aborted) return;
        if (epoch === capabilityEpoch.current) {
          setAvailability({ scopeKey, supported: false, notice: error.code || 'voice_connection_unavailable',
            diagnosticId: error.diagnosticId || null });
        }
        failures++;
        const authentication = [401, 403].includes(error.status);
        nextAllowed = authentication ? Date.now() + 60000 : 0;
        // Only failed, potentially transient discovery retries. Healthy idle has no polling.
        // The retry has to pass the settled guard: otherwise one temporary 503
        // on a recovery check leaves both entries disabled until the user
        // restores the page a second time.
        if (error.code !== 'voice_not_supported' && document.visibilityState !== 'hidden') {
          timer = window.setTimeout(() => { timer = null; void read({ recheck: true }); },
            authentication ? 60000 : Math.min(30000, 1000 * (2 ** Math.min(failures - 1, 5))));
        }
      } finally { inFlight = false; }
    };
    const wake = () => { if (document.visibilityState !== 'hidden') void read({ recheck: true }); };
    const visibility = () => { if (document.visibilityState === 'hidden') clearTimer(); else wake(); };
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', visibility);
    void read();
    return () => { stopped = true; abort.abort(); clearTimer();
      window.removeEventListener('online', wake); document.removeEventListener('visibilitychange', visibility); };
  }, [scopeKey, enabled, sessionId, connectionId, agentId, contextGeneration]);
  useEffect(() => {
    // F24: a condition becoming false (Agent offline, an attachment or a live
    // call appearing) stops recording and retains the audio instead of deleting it.
    if (!enabled) machineRef.current?.interrupt('interrupted');
  }, [enabled]);

  const buttonProps = useMemo(() => ({
    onKeyDown(event) {
      if ([' ', 'Enter'].includes(event.key)) {
        event.preventDefault();
        if (!event.repeat) machineRef.current?.keyboardToggle();
      } else if (event.key === 'Escape') { event.preventDefault(); machineRef.current?.cancel(); }
    },
    onKeyUp(event) { if ([' ', 'Enter'].includes(event.key)) event.preventDefault(); },
    onBlur() {
      const current = machineRef.current?.getState();
      if (current?.mode !== 'toggle' && ['permission_pending', 'recording'].includes(current?.phase)) {
        machineRef.current.interrupt('interrupted');
      }
    },
    // The microphone is a click-to-record toggle: one click begins, the next click
    // finishes through the existing SafeVoice chain. A synthesized accessibility
    // click lands here too, so pointer and keyboard share one handler.
    onClick() {
      const phase = machineRef.current?.getState()?.phase;
      if (['permission_pending', 'recording'].includes(phase)) { machineRef.current?.finish(); return; }
      if (['stopping', 'uploading', 'retained', 'failed', 'confirmation', 'confirming', 'discarding', 'cancelled'].includes(phase)) return;
      void machineRef.current?.begin({ keyboard: true });
    },
    onContextMenu(event) { event.preventDefault(); },
  }), []);
  return { state, availability: availability.scopeKey === scopeKey ? availability : null,
    buttonProps, canSend: Boolean(enabled && supported), canConfirm: Boolean(confirmationEnabled), supported,
    cancel: () => machineRef.current?.cancel(),
    start: () => machineRef.current?.begin({ keyboard: true }),
    finish: () => machineRef.current?.finish(),
    retry: () => machineRef.current?.retry(), confirm: () => machineRef.current?.confirm(),
    discard: () => machineRef.current?.discard(), keep: () => machineRef.current?.keep() };
}
