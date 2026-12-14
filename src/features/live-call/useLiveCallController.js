import { useCallback, useEffect, useRef, useState } from 'react';
import {observeMediaLifecycle,desktopResumeRequired,resumeDesktopMedia} from '../workbench-runtime/mediaLifecycle.js';
import { createBrowserCorrelationId, createBrowserUuid } from '../../browserId.js';
import { createLiveCallApi } from './liveCallApi.js';
import { createBrowserLiveTransport } from './browserLiveTransport.js';
import { liveCallText } from './liveCallText.js';
import { startVisibleTaskPolling } from '../workbench-runtime/visiblePolling.js';
import { refreshModeCallRouteInterval } from '../workbench-runtime/refreshModePolicy.js';
import { retainEqualJson } from '../workbench-runtime/stableValuePolicy.js';
import {
  holdCallAudioOutput,
  playAudioFeedback,
  startAudioFeedbackCue,
  startAudioFeedbackLoop,
  unlockAudioFeedback,
} from '../ui-experience/audioFeedback.js';
import {
  canStartCall,
  createCallProjection,
  restoreCallProjection,
  applyCallEvent,
  normalizeLivePreview,
  canonicalLiveSession,
  liveCallFailureKind,
  projectLiveCallCapabilityFailure,
  sameCallScope,
  hasDurableCallBinding,
  recoverableForegroundCall,
  terminalPresentationAutoHideMs,
  TERMINAL_PHASES,
} from './liveCallPolicy.js';

const LIVE_CALL_HINT_KEY = 'hashi.live-call.v1';
const LIVE_SCOPE_KEYS = ['connection_id', 'instance_id', 'instance_generation', 'agent_id',
  'session_id', 'context_generation', 'call_id', 'call_epoch'];
const hintKeyFor = entrypoint => entrypoint === 'translate' ? 'hashi.translate.v1' : LIVE_CALL_HINT_KEY;
function persistLiveCallHint(entrypoint, scope, callId = '', attemptId = '') {
  try {
    const safeScope = Object.fromEntries(LIVE_SCOPE_KEYS.filter(key => scope?.[key] !== undefined)
      .map(key => [key, scope[key]]));
    const hint = { version: 1, scope: safeScope, call_id: callId || safeScope.call_id || '',
      attempt_id: attemptId || '' };
    if (!safeScope.connection_id || !safeScope.instance_id || !safeScope.instance_generation
        || !safeScope.agent_id || !safeScope.session_id || !Number.isSafeInteger(safeScope.context_generation)) return;
    globalThis.sessionStorage?.setItem(hintKeyFor(entrypoint), JSON.stringify(hint));
  } catch { /* Browser storage is optional; HASHI remains the durable owner. */ }
}
function loadLiveCallHint(entrypoint) {
  try {
    const raw = globalThis.sessionStorage?.getItem(hintKeyFor(entrypoint));
    if (!raw || raw.length > 8192) return null;
    const hint = JSON.parse(raw);
    if (hint?.version !== 1 || !hint.scope || typeof hint.scope !== 'object') return null;
    const scope = hint.scope;
    if (!LIVE_SCOPE_KEYS.filter(key => !['call_id', 'call_epoch', 'context_generation'].includes(key))
      .every(key => typeof scope[key] === 'string' && scope[key].length > 0)
        || !Number.isSafeInteger(scope.context_generation) || scope.context_generation < 1) return null;
    if (hint.call_id && typeof hint.call_id !== 'string') return null;
    if (hint.attempt_id && typeof hint.attempt_id !== 'string') return null;
    return { scope, call_id: hint.call_id || '', attempt_id: hint.attempt_id || '' };
  } catch { return null; }
}
function removeLiveCallHint(entrypoint) {
  try { globalThis.sessionStorage?.removeItem(hintKeyFor(entrypoint)); } catch {}
}

export function useLiveCallController({
  connectionId,
  connectionScope,
  activeAgentId,
  session,
  readOnly = false,
  pauseIdleProbes = false,
  configurationRevision = 0,
  demo = false,
  recording = false,
  refreshMode = 'normal',
  language = 'en',
  entrypoint = 'phone',
  onTranscriptRefresh = null,
} = {}) {
  const audioRef = useRef(null);
  const apiRef = useRef(null);
  if (!apiRef.current) {
    apiRef.current = createLiveCallApi(globalThis.fetch, 25000, entrypoint);
  }
  const api = apiRef.current;
  const saveLiveCallHint = useCallback((scope, callId = '', attemptId = '') =>
    persistLiveCallHint(entrypoint, scope, callId, attemptId), [entrypoint]);
  const readLiveCallHint = useCallback(() => loadLiveCallHint(entrypoint), [entrypoint]);
  const clearLiveCallHint = useCallback(() => removeLiveCallHint(entrypoint), [entrypoint]);

  const [capability, setCapability] = useState(null);
  const [contextInfo, setContextInfo] = useState(null);
  const [activeCall, setActiveCall] = useState(false);
  const [panelVisible, setPanelVisible] = useState(false);
  const [projection, setProjection] = useState(null);
  const [muted, setMuted] = useState(false);
  const [ending, setEnding] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [hangupRetryAvailable, setHangupRetryAvailable] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [finalizing, setFinalizing] = useState(false);
  const [playbackBlocked, setPlaybackBlocked] = useState(false);

  const transportRef = useRef(null);
  const callStartTimeRef = useRef(null);
  const pollTimerRef = useRef(null);
  const heartbeatTimerRef = useRef(null);
  const elapsedTimerRef = useRef(null);
  const panelTimerRef = useRef(null);
  const ringbackStopRef = useRef(null);
  const startAttemptRef = useRef(0);
  const presentationCallIdRef = useRef(null);
  const hangupRequestIdRef = useRef(null);
  const terminalNotifiedRef = useRef(null);
  const nextAfterRef = useRef(0);
  const boundScopeRef = useRef(null);
  const pollFailuresRef = useRef(0);
  const heartbeatFailuresRef = useRef(0);
  const resumeFailuresRef = useRef(0);
  const reconnectPromiseRef = useRef(null);
  const restoreStartedRef = useRef(false);
  const restoreFailuresRef = useRef(0);
  const restoreAttachingRef = useRef(false);
  const backgroundMutedRef = useRef(false);
  const canonicalSession = canonicalLiveSession(session);

  // 1. Preflight context query when idle or selection changes
  useEffect(() => {
    if (pauseIdleProbes) return undefined; // Lifecycle observation owns the connection; keep live-call heartbeats intact.
    if (readOnly || demo || !connectionId || !activeAgentId || !canonicalSession) {
      setCapability(null);
      setContextInfo(null);
      return;
    }
    setCapability(null);
    setContextInfo(null);
    let cancelled = false;
    const scope = {
      connection_id: connectionId,
      agent_id: activeAgentId,
      session_id: canonicalSession.session_id,
      context_generation: canonicalSession.context_generation,
    };
    const refresh = async () => {
      try {
        const res = await api.context(scope);
        if (cancelled) return;
        const binding = res?.binding;
        if (res?.ok && typeof binding?.instance_id === 'string' && binding.instance_id
            && typeof binding?.instance_generation === 'string' && binding.instance_generation
            && binding.agent_id === activeAgentId
            && binding.session_id === canonicalSession.session_id
            && binding.context_generation === canonicalSession.context_generation) {
          setCapability(previous => retainEqualJson(previous, res.capability || null));
          setContextInfo(previous => retainEqualJson(previous, {
            instance_id: binding.instance_id,
            instance_generation: binding.instance_generation,
            configuration_scope: { ...binding, connection_id: connectionId, connection_scope: connectionScope },
            connection_key: res.connection_key || '',
            foreground_call: res.foreground_call || null,
          }));
        } else {
          setCapability(null);
          setContextInfo(null);
        }
      } catch (error) {
        if (cancelled) return;
        const reason = error?.code || 'live_read_failed';
        setCapability({ available: false, protocol_version: '1.0',
          unavailable_reason: reason, availability: { state: 'unavailable', reason } });
        setContextInfo(null);
      }
    };
    // HASHI hot reloads briefly invalidate the context request while the
    // selected connection and Session stay unchanged.  Keep reconciling the
    // capability while the page is visible so both failure and recovery are
    // reflected without requiring a browser reload.
    const stop = startVisibleTaskPolling(
      refresh,
      refreshModeCallRouteInterval(refreshMode),
      { immediate: true },
    );
    return () => { cancelled = true; stop(); };
  }, [connectionId, connectionScope, activeAgentId, canonicalSession?.session_id, canonicalSession?.context_generation, readOnly, pauseIdleProbes, demo, refreshMode, configurationRevision, api]);

  // Cleanup helper
  const clearTimers = useCallback(() => {
    if (pollTimerRef.current) { clearInterval(pollTimerRef.current); pollTimerRef.current = null; }
    if (heartbeatTimerRef.current) { clearInterval(heartbeatTimerRef.current); heartbeatTimerRef.current = null; }
    if (elapsedTimerRef.current) { clearInterval(elapsedTimerRef.current); elapsedTimerRef.current = null; }
  }, []);

  const stopRingback = useCallback(() => {
    ringbackStopRef.current?.();
    ringbackStopRef.current = null;
  }, []);

  // A live call keeps the output exclusive from the moment it starts until it
  // is really over (connected, recovering and ending included). Without this,
  // the short "connected" tone ends the only exclusive hold and the next chat
  // blip would declare the page mixable while call audio is still flowing.
  useEffect(() => {
    if (!activeCall) return undefined;
    return holdCallAudioOutput();
  }, [activeCall]);

  const finishCallPresentation = useCallback((phase, scope = boundScopeRef.current, failureKind = '') => {
    const callId = scope?.call_id || presentationCallIdRef.current;
    if (!callId || terminalNotifiedRef.current === callId) return;
    terminalNotifiedRef.current = callId;
    stopRingback();
    clearTimers();
    setPanelVisible(true);
    if (panelTimerRef.current) clearTimeout(panelTimerRef.current);
    const autoHideMs = terminalPresentationAutoHideMs(phase);
    if (autoHideMs !== null) {
      panelTimerRef.current = setTimeout(() => {
        setPanelVisible(false);
        if (presentationCallIdRef.current === callId) presentationCallIdRef.current = null;
        panelTimerRef.current = null;
      }, autoHideMs);
    }
    if (phase === 'failed') {
      const cue = failureKind === 'busy' ? 'callBusy' : 'callFailure';
      void playAudioFeedback(cue, { force: true });
    }
    onTranscriptRefresh?.(scope?.agent_id || activeAgentId);
  }, [activeAgentId, clearTimers, onTranscriptRefresh, stopRingback]);

  const dismissCallPresentation = useCallback(() => {
    if (panelTimerRef.current) {
      clearTimeout(panelTimerRef.current);
      panelTimerRef.current = null;
    }
    setPanelVisible(false);
    presentationCallIdRef.current = null;
    if (!activeCall) setProjection(null);
  }, [activeCall]);

  const createTransport = useCallback(() => {
    const transport = createBrowserLiveTransport({
      api,
      audioElement: audioRef.current,
      env: globalThis,
      entrypoint,
      onPhase: (phase, receipt = null) => {
        if (transportRef.current !== transport) return;
        if (phase === 'active' || phase === 'ending') stopRingback();
        if (phase === 'recovering') {
          setEnding(false);
          setReconnecting(false);
          setFinalizing(false);
          setMuted(true);
          setProjection(prev => prev ? { ...prev, phase: 'recovering', localClosed: false, revision: prev.revision + 1 } : prev);
        }
        if (phase === 'connecting') {
          setProjection(prev => prev && prev.phase !== 'recovering'
            ? { ...prev, phase: 'connecting', revision: prev.revision + 1 } : prev);
        }
        if (phase === 'active' && receipt?.binding) {
          const nextBinding = { ...boundScopeRef.current, ...receipt.binding };
          boundScopeRef.current = nextBinding;
          transportRef.current?.updateBinding?.(nextBinding);
          if (nextBinding.call_id) saveLiveCallHint(nextBinding, nextBinding.call_id);
          resumeFailuresRef.current = 0;
          setReconnecting(false);
          setMuted(transportRef.current?.getMuted?.() ?? false);
          setProjection(prev => prev ? { ...prev, scope: Object.freeze(nextBinding), phase: 'active',
            localClosed: false, revision: prev.revision + 1 } : prev);
        }
        if (phase === 'ending') {
          setEnding(true);
          setFinalizing(true);
          setProjection(prev => prev ? { ...prev, phase: 'ending', localClosed: true, revision: prev.revision + 1 } : prev);
        }
        if (phase === 'outcome_unknown') {
          setProjection(prev => prev ? { ...prev, phase: 'ending', localClosed: true,
            providerCloseState: receipt?.provider_close_state || prev.providerCloseState || 'unconfirmed',
            revision: prev.revision + 1 } : prev);
          setActiveCall(true);
          setEnding(false);
          setFinalizing(true);
          setHangupRetryAvailable(true);
          return;
        }
        if (phase === 'ended' || phase === 'interrupted') {
          const terminalScope = boundScopeRef.current;
          const receiptPhase = TERMINAL_PHASES.has(receipt?.phase) ? receipt.phase : null;
          const terminalPhase = receiptPhase || (TERMINAL_PHASES.has(phase) ? phase : null);
          const failureKind = terminalPhase === 'failed' ? liveCallFailureKind(receipt || {}) : '';
          setProjection(prev => prev ? {
            ...prev,
            ...(terminalPhase ? { phase: terminalPhase } : {}),
            localClosed: true,
            ...(failureKind ? { failureKind } : {}),
            providerCloseState: receipt?.provider_close_state || prev.providerCloseState || 'unconfirmed',
            usage: receipt?.usage || prev.usage || null,
            revision: prev.revision + 1,
          } : prev);
          transportRef.current?.closeLocal?.();
          transportRef.current = null;
          setContextInfo(prev => prev ? { ...prev, foreground_call: null } : prev);
          clearLiveCallHint();
          setActiveCall(false);
          setEnding(false);
          setReconnecting(false);
          setFinalizing(false);
          setHangupRetryAvailable(false);
          clearTimers();
          if (terminalPhase) finishCallPresentation(
            terminalPhase,
            terminalScope,
            failureKind,
          );
          if (terminalPhase) boundScopeRef.current = null;
        }
      },
      onProviderEvent: (event, binding) => {
        if (transportRef.current !== transport || !sameCallScope(boundScopeRef.current, binding)) return;
        const preview = normalizeLivePreview(event, binding);
        if (preview) {
          setProjection((prev) => {
            if (!prev) return prev;
            return applyCallEvent(prev, preview, 'preview');
          });
        }
      },
      onPlaybackBlocked: () => { if (transportRef.current === transport) setPlaybackBlocked(true); },
    });
    return transport;
  }, [api, clearTimers, finishCallPresentation, stopRingback]);

  // Reattach from the canonical foreground binding even if an older client cleared its local hint.
  useEffect(() => {
    if (activeCall || restoreStartedRef.current || !contextInfo) return undefined;
    const foregroundCall = recoverableForegroundCall(contextInfo, entrypoint);
    const hint = readLiveCallHint();
    if (!foregroundCall && !hint) return undefined;
    restoreStartedRef.current = true;
    let cancelled = false;
    let timer = null;
    const retry = () => {
      if (cancelled) return;
      restoreFailuresRef.current += 1;
      const delay = Math.min(30000, 1000 * (2 ** Math.min(restoreFailuresRef.current - 1, 5)));
      timer = setTimeout(restore, delay);
    };
    const restore = async () => {
      if (cancelled) return;
      const readScope = foregroundCall
        ? { ...foregroundCall.binding, connection_id: connectionId, connection_scope: connectionScope,
            connection_key: contextInfo.connection_key || '' }
        : { ...hint.scope, connection_scope: connectionScope, connection_key: undefined };
      let callId = foregroundCall?.call_id || hint?.call_id || '';
      try {
        if (!callId && hint?.attempt_id) {
          const attemptResult = await api.attempt(readScope, hint.attempt_id);
          const attempt = attemptResult?.attempt;
          callId = String(attempt?.call_id || '');
          if (!callId) {
            if (attempt?.outcome_known) { clearLiveCallHint(); return; }
            retry(); return;
          }
        }
        if (!callId) { clearLiveCallHint(); return; }
        const response = await api.snapshot(readScope, callId);
        const snapshot = response?.snapshot;
        if (!snapshot?.scope) {
          clearLiveCallHint(); return;
        }
        if (cancelled) return;
        const scope = { ...readScope, ...snapshot.scope,
          connection_key: response.connection_key || readScope.connection_key || '',
          phone_revision: snapshot.phone?.revision || '' };
        const restored = restoreCallProjection({ ...snapshot, scope });
        if (TERMINAL_PHASES.has(snapshot.phase)) {
          presentationCallIdRef.current = callId;
          terminalNotifiedRef.current = null;
          setProjection(restored);
          setActiveCall(false);
          setPanelVisible(true);
          clearLiveCallHint();
          finishCallPresentation(snapshot.phase, scope, restored.failureKind);
          return;
        }
        restored.phase = snapshot.phase === 'ending' ? 'ending' : 'recovering';
        restored.phone = snapshot.phone || null;
        restored.localClosed = snapshot.phase === 'ending';
        boundScopeRef.current = scope;
        presentationCallIdRef.current = callId;
        terminalNotifiedRef.current = null;
        nextAfterRef.current = Number(snapshot.latest_sequence) || 0;
        setProjection(restored);
        setMuted(true);
        setEnding(false);
        setHangupRetryAvailable(snapshot.phase === 'ending');
        setFinalizing(snapshot.phase === 'ending');
        setPanelVisible(true);
        callStartTimeRef.current = Date.parse(snapshot.started_at || '') || Date.now();
        setElapsedMs(Math.max(0, Date.now() - callStartTimeRef.current));
        setActiveCall(true);
        saveLiveCallHint(scope, callId);
        restoreFailuresRef.current = 0;
        if (snapshot.phase === 'ending') return;
        const transport = createTransport();
        transportRef.current = transport;
        restoreAttachingRef.current = true;
        void transport.attachExisting(scope, { ...snapshot, call_id: callId, binding: snapshot.scope })
          .catch(() => {})
          .finally(() => {
            restoreAttachingRef.current = false;
            setProjection(prev => prev ? { ...prev, revision: prev.revision + 1 } : prev);
          });
      } catch (error) {
        if (cancelled) return;
        if (['live_attempt_not_found', 'live_not_found', 'live_entrypoint_conflict'].includes(error?.code)) {
          clearLiveCallHint(); return;
        }
        retry();
      }
    };
    timer = setTimeout(restore, 0);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [activeCall, api, connectionId, connectionScope, contextInfo, createTransport, finishCallPresentation]);

  const endCall = useCallback(async () => {
    const termination = { termination_initiator: 'user', termination_reason: 'user_hangup' };
    const requestId = hangupRequestIdRef.current || createBrowserCorrelationId('user-hangup');
    hangupRequestIdRef.current = requestId;
    startAttemptRef.current += 1;
    reconnectPromiseRef.current = null;
    backgroundMutedRef.current = false;
    stopRingback();
    setEnding(true);
    setReconnecting(false);
    setHangupRetryAvailable(false);
    setFinalizing(true);
    clearTimers();
    let confirmed = false;
    try {
      let receipt = null;
      const transport = transportRef.current;
      // end() can synchronously report closure and clear the live binding.
      // Retain this call's target through its confirmed terminal publication.
      const scope = boundScopeRef.current;
      if (transport) receipt = await transport.end(termination);
      const hasServerCallBinding = hasDurableCallBinding(scope);
      const callId = hasServerCallBinding ? scope.call_id : "";
      if ((receipt?.ok !== true || receipt.local_only) && hasServerCallBinding) {
        receipt = await api.control(scope, callId, 'end', requestId, termination);
      } else if (!transport && !hasServerCallBinding) {
        receipt = { ok: true, local_only: true };
      }
      if (receipt?.ok !== true) throw new Error('live_close_unconfirmed');
      confirmed = true;
      setContextInfo(prev => prev ? { ...prev, foreground_call: null } : prev);
      hangupRequestIdRef.current = null;
      setHangupRetryAvailable(false);
      transportRef.current = null;
      if (hasServerCallBinding) {
        boundScopeRef.current = null;
        presentationCallIdRef.current = null;
        clearLiveCallHint();
        setProjection(prev => prev ? { ...prev, phase: 'ended', localClosed: true,
          revision: prev.revision + 1 } : prev);
      } else {
        setFinalizing(false);
        setPanelVisible(false);
        setProjection(null);
        boundScopeRef.current = null;
        presentationCallIdRef.current = null;
        clearLiveCallHint();
      }
    } catch {
      // Keep the call, its secret-free hint, and a usable hangup control until the server confirms.
      setHangupRetryAvailable(true);
      setFinalizing(true);
    } finally {
      setEnding(false);
      if (confirmed) setActiveCall(false);
    }
  }, [api, clearTimers, stopRingback]);

  const reconnectCall = useCallback(async () => {
    if (!activeCall || projection?.phase !== 'recovering' || !boundScopeRef.current?.call_id) return null;
    if (reconnectPromiseRef.current) return reconnectPromiseRef.current;
    if (!await resumeDesktopMedia()) return null;
    const callScope = boundScopeRef.current;
    const attempt = startAttemptRef.current;
    const ownsCall = () => attempt === startAttemptRef.current && sameCallScope(
      { ...callScope, call_epoch: boundScopeRef.current?.call_epoch }, boundScopeRef.current,
    );
    setReconnecting(true);
    const operation = Promise.resolve().then(async () => {
      let transport = transportRef.current;
      try {
        if (transport?.resume) return await transport.resume();
        const scope = boundScopeRef.current;
        const response = await api.snapshot(scope, scope.call_id);
        if (!ownsCall()) return null;
        const snapshot = response?.snapshot;
        if (!snapshot?.scope || TERMINAL_PHASES.has(snapshot.phase) || snapshot.phase === 'ending') {
          if (snapshot) setProjection(snapshot);
          return null;
        }
        const refreshedScope = { ...scope, ...snapshot.scope,
          connection_key: response.connection_key || scope.connection_key || '',
          phone_revision: snapshot.phone?.revision || scope.phone_revision || '' };
        boundScopeRef.current = refreshedScope;
        saveLiveCallHint(refreshedScope, refreshedScope.call_id);
        transport = createTransport();
        transportRef.current = transport;
        return await transport.attachExisting(refreshedScope, {
          ...snapshot, call_id: refreshedScope.call_id, binding: snapshot.scope,
        });
      } catch {
        transport?.closeLocal?.();
        if (transportRef.current === transport) transportRef.current = null;
        if (!ownsCall()) return null;
        setMuted(true);
        setProjection(prev => prev ? { ...prev, phase: 'recovering', revision: prev.revision + 1 } : prev);
        return null;
      } finally {
        if (ownsCall()) setReconnecting(false);
        if (reconnectPromiseRef.current === operation) reconnectPromiseRef.current = null;
      }
    });
    reconnectPromiseRef.current = operation;
    return operation;
  }, [activeCall, api, createTransport, projection?.phase]);

  // A phone stays pinned to its call scope while Workbench selection changes.
  // That selection is background UI state and cannot hang up the foreground call.
  useEffect(() => {
    if (!activeCall || !boundScopeRef.current) return;
    const bound = boundScopeRef.current;
    if (bound.connection_id !== connectionId || bound.connection_scope !== connectionScope
        || bound.agent_id !== activeAgentId || bound.session_id !== canonicalSession?.session_id
        || bound.context_generation !== canonicalSession?.context_generation || readOnly) {
      transportRef.current?.observeClient?.('client.scope_departure', {
        reason: 'active_scope_changed', state: 'background_selection_changed',
      });
    }
  }, [connectionId, connectionScope, activeAgentId, canonicalSession?.session_id,
    canonicalSession?.context_generation, readOnly, activeCall]);

  // Timer loop for elapsedMs
  useEffect(() => {
    if (activeCall && !TERMINAL_PHASES.has(projection?.phase)) {
      elapsedTimerRef.current = setInterval(() => {
        if (callStartTimeRef.current) {
          setElapsedMs(Date.now() - callStartTimeRef.current);
        }
      }, 500);
      return () => {
        if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
      };
    }
  }, [activeCall, projection?.phase]);

  // Polling events and heartbeats when call is active
  useEffect(() => {
    if (!activeCall || !boundScopeRef.current?.call_id || TERMINAL_PHASES.has(projection?.phase)) {
      return;
    }
    const scope = boundScopeRef.current;
    const callId = scope.call_id;
    let cancelled = false;
    let polling = false;
    const belongsToCall = candidate => Boolean(candidate && sameCallScope(
      { ...scope, call_epoch: candidate.call_epoch }, candidate,
    ));
    const ownsCall = () => !cancelled && belongsToCall(boundScopeRef.current);

    const pollEvents = async () => {
      if (!ownsCall() || polling) return;
      polling = true;
      try {
        const currentScope = boundScopeRef.current || scope;
        const res = await api.events(currentScope, callId, nextAfterRef.current);
        if (!ownsCall()) return;
        if (res?.ok && Array.isArray(res.events)) {
          if (pollFailuresRef.current > 0) {
            transportRef.current?.observeClient?.('client.event_poll_recovered', {
              consecutive_failures: pollFailuresRef.current, state: 'recovered',
            });
            pollFailuresRef.current = 0;
          }
          if (res.reset_required) {
            const snap = await api.snapshot(boundScopeRef.current || scope, callId);
            if (!ownsCall()) return;
            if (snap?.ok && belongsToCall(snap.snapshot?.scope)
                && Number(snap.snapshot.scope.call_epoch) >= Number(boundScopeRef.current.call_epoch)) {
              boundScopeRef.current = { ...boundScopeRef.current, ...snap.snapshot.scope };
              transportRef.current?.updateBinding?.(snap.snapshot.scope);
              if (snap.snapshot.opening) transportRef.current?.setOpening?.(snap.snapshot.opening);
              setProjection(previous => ownsCall() && belongsToCall(previous?.scope)
                ? restoreCallProjection(snap.snapshot, previous) : previous);
              nextAfterRef.current = Math.max(Number(snap.snapshot.latest_sequence) || 0, nextAfterRef.current);
            }
          } else {
            const newestScope = [...res.events].reverse().find(evt => belongsToCall(evt?.scope))?.scope;
            if (newestScope && Number(newestScope.call_epoch) >= Number(boundScopeRef.current?.call_epoch || 0)) {
              boundScopeRef.current = { ...boundScopeRef.current, ...newestScope };
              transportRef.current?.updateBinding?.(newestScope);
            }
            const opening = [...res.events].reverse().find(evt => evt.kind === 'opening.state'
              && sameCallScope(evt.scope, boundScopeRef.current));
            if (opening) transportRef.current?.setOpening?.(opening.detail);
            setProjection((prev) => {
              if (!ownsCall() || !belongsToCall(prev?.scope)) return prev;
              let next = prev;
              for (const evt of res.events) {
                if (!sameCallScope(next.scope, evt?.scope)) {
                  const scope = evt?.scope;
                  if (!belongsToCall(scope)
                      || Number(scope?.call_epoch) <= Number(next.scope.call_epoch)) continue;
                  next = { ...next, scope: Object.freeze({ ...next.scope, ...scope }),
                    phase: 'recovering', phaseSequence: 0, revision: next.revision + 1 };
                }
                next = applyCallEvent(next, evt, 'canonical');
              }
              return next;
            });
            if (Number.isSafeInteger(res.next_after)) {
              nextAfterRef.current = Math.max(nextAfterRef.current, res.next_after);
            }
          }
        }
      } catch (error) {
        if (!ownsCall()) return;
        pollFailuresRef.current += 1;
        transportRef.current?.observeClient?.('client.event_poll_failed', {
          consecutive_failures: pollFailuresRef.current,
          error_code: String(error?.code || 'live_read_failed').slice(0, 160),
        });
      } finally {
        polling = false;
      }
    };

    const sendHeartbeat = async () => {
      if (!ownsCall()) return;
      try {
        const id = createBrowserCorrelationId('hb');
        const currentScope = boundScopeRef.current || scope;
        await api.control(currentScope, callId, 'heartbeat', id);
        if (!ownsCall()) return;
        if (heartbeatFailuresRef.current > 0) {
          transportRef.current?.observeClient?.('client.heartbeat_recovered', {
            consecutive_failures: heartbeatFailuresRef.current, state: 'recovered',
          });
          heartbeatFailuresRef.current = 0;
        }
      } catch (error) {
        if (!ownsCall()) return;
        heartbeatFailuresRef.current += 1;
        transportRef.current?.observeClient?.('client.heartbeat_failed', {
          consecutive_failures: heartbeatFailuresRef.current,
          error_code: String(error?.code || 'live_outcome_unknown').slice(0, 160),
        });
      }
    };

    pollTimerRef.current = setInterval(pollEvents, 1000);
    heartbeatTimerRef.current = setInterval(sendHeartbeat, 10000);

    return () => {
      cancelled = true;
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      if (heartbeatTimerRef.current) clearInterval(heartbeatTimerRef.current);
    };
  }, [activeCall, projection?.phase, api]);

  // Provider/browser links are replaceable transports for one persistent call.
  useEffect(() => {
    if (desktopResumeRequired() || !activeCall || restoreAttachingRef.current || projection?.phase !== 'recovering' || !transportRef.current?.resume) return undefined;
    let cancelled = false;
    let timer = null;
    const failures = resumeFailuresRef.current;
    const delay = failures === 0 ? 0 : Math.min(30000, 1000 * (2 ** Math.min(failures - 1, 5)));
    timer = setTimeout(async () => {
      if (cancelled || !transportRef.current) return;
      try {
        setReconnecting(true);
        const resumed = await transportRef.current.resume();
        if (cancelled || !resumed?.binding) return;
        const binding = { ...boundScopeRef.current, ...resumed.binding };
        boundScopeRef.current = binding;
        setProjection(prev => prev ? { ...prev, scope: Object.freeze(binding), phase: 'active',
          localClosed: false, revision: prev.revision + 1 } : prev);
        setMuted(transportRef.current?.getMuted?.() ?? false);
        resumeFailuresRef.current = 0;
      } catch {
        if (cancelled) return;
        resumeFailuresRef.current += 1;
        setProjection(prev => prev && prev.phase === 'recovering'
          ? { ...prev, revision: prev.revision + 1 } : prev);
      } finally {
        if (!cancelled) setReconnecting(false);
      }
    }, delay);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [activeCall, projection?.phase, projection?.revision]);

  // Canonical HASHI call state owns lifetime. A provider-side terminal event
  // closes browser media locally without sending a second hangup command.
  useEffect(() => {
    if (!activeCall || !TERMINAL_PHASES.has(projection?.phase)) return;
    const terminalScope = projection.scope;
    transportRef.current?.closeLocal?.();
    transportRef.current = null;
    setContextInfo(prev => prev ? { ...prev, foreground_call: null } : prev);
    clearLiveCallHint();
    boundScopeRef.current = null;
    setActiveCall(false);
    setEnding(false);
    setReconnecting(false);
    setFinalizing(false);
    finishCallPresentation(projection.phase, terminalScope, projection.failureKind);
  }, [activeCall, projection?.phase, projection?.scope, projection?.failureKind, finishCallPresentation]);

  useEffect(() => () => {
    if (panelTimerRef.current) clearTimeout(panelTimerRef.current);
    stopRingback();
    // A view disappearing releases local media; the durable server call remains recoverable.
    transportRef.current?.closeLocal?.();
    transportRef.current = null;
  }, [stopRingback]);

  // Start call
  const startCall = useCallback(async (options = {}) => {
    if (activeCall || transportRef.current || ending || readOnly) return;
    if (desktopResumeRequired() && !await resumeDesktopMedia()) return {ok:false,error_code:'desktop_input_suspended'};
    if (typeof options?.admissionGuard === 'function' && options.admissionGuard() !== true)
      return { ok: false, error_code: 'desktop_intent_expired' };
    if (!connectionId || !activeAgentId || !canonicalSession || !contextInfo) return;
    await unlockAudioFeedback({ force: true });

    const attempt = ++startAttemptRef.current;
    backgroundMutedRef.current = false;
    const localCallId = `preparing-${createBrowserUuid()}`;
    presentationCallIdRef.current = localCallId;
    const provisionalScope = {
      connection_id: connectionId,
      connection_scope: connectionScope,
      connection_key: contextInfo.connection_key || '',
      instance_id: contextInfo.instance_id,
      instance_generation: contextInfo.instance_generation,
      agent_id: activeAgentId,
      session_id: canonicalSession.session_id,
      context_generation: canonicalSession.context_generation,
      phone_revision: capability?.phone?.revision || '',
      call_id: localCallId,
      call_epoch: 1,
    };
    const preparingProjection = createCallProjection(provisionalScope);
    preparingProjection.phone = capability?.phone || null;

    setElapsedMs(0);
    setMuted(false);
    setEnding(false);
    hangupRequestIdRef.current = null;
    setHangupRetryAvailable(false);
    setFinalizing(false);
    setPlaybackBlocked(false);
    setPanelVisible(true);
    terminalNotifiedRef.current = null;
    if (panelTimerRef.current) {
      clearTimeout(panelTimerRef.current);
      panelTimerRef.current = null;
    }
    boundScopeRef.current = provisionalScope;
    callStartTimeRef.current = Date.now();
    nextAfterRef.current = 0;
    pollFailuresRef.current = 0;
    heartbeatFailuresRef.current = 0;
    setProjection(preparingProjection);
    setActiveCall(true);
    const dialingPlayback = await startAudioFeedbackCue('callDialing', { force: true });
    const stopCurrentRingback = await startAudioFeedbackLoop('callRingback', {
      force: true,
      initialDelaySeconds: 0.9,
    });
    const stopConnectingAudio = () => {
      dialingPlayback.stop();
      stopCurrentRingback();
    };
    if (attempt !== startAttemptRef.current) {
      stopConnectingAudio();
      return { ok: false, cancelled: true };
    }
    ringbackStopRef.current = stopConnectingAudio;

    const currentScope = {
      connection_id: connectionId,
      agent_id: activeAgentId,
      session_id: canonicalSession.session_id,
      context_generation: canonicalSession.context_generation,
    };
    let preflight;
    try {
      preflight = await api.context(currentScope);
    } catch (error) {
      if (attempt !== startAttemptRef.current) return { ok: false, cancelled: true };
      const failureKind = liveCallFailureKind(error);
      setProjection(prev => prev ? { ...prev, phase: 'failed', failureKind, revision: prev.revision + 1 } : prev);
      setActiveCall(false);
      boundScopeRef.current = null;
      finishCallPresentation('failed', provisionalScope, failureKind);
      return { ok: false, error_code: error?.code || 'live_read_failed' };
    }
    if (attempt !== startAttemptRef.current) return { ok: false, cancelled: true };
    const foregroundCall = recoverableForegroundCall(preflight, entrypoint);
    if (preflight?.ok && foregroundCall) {
      const existingBinding = preflight.binding;
      setContextInfo({
        instance_id: existingBinding.instance_id,
        instance_generation: existingBinding.instance_generation,
        configuration_scope: { ...existingBinding, connection_id: connectionId, connection_scope: connectionScope },
        connection_key: preflight.connection_key || '',
        foreground_call: preflight.foreground_call || null,
      });
      stopRingback();
      boundScopeRef.current = null;
      setProjection(null);
      setPanelVisible(false);
      setActiveCall(false);
      setEnding(false);
      setFinalizing(false);
      setHangupRetryAvailable(false);
      return { ok: false, recovering: true, call_id: foregroundCall.call_id };
    }
    const binding = preflight?.binding;
    const currentCapability = preflight?.capability;
    if (!preflight?.ok || currentCapability?.available !== true
        || typeof binding?.instance_id !== 'string' || !binding.instance_id
        || typeof binding?.instance_generation !== 'string' || !binding.instance_generation
        || binding.agent_id !== activeAgentId
        || binding.session_id !== canonicalSession.session_id
        || binding.context_generation !== canonicalSession.context_generation
        || !/^[a-f0-9]{64}$/.test(currentCapability?.phone?.revision || '')) {
      const code = currentCapability?.unavailable_reason || currentCapability?.availability?.reason
        || currentCapability?.configuration_error || 'live_phone_configuration_unavailable';
      if (binding?.agent_id === activeAgentId && binding?.session_id === canonicalSession.session_id
          && binding?.context_generation === canonicalSession.context_generation && currentCapability?.available === false)
        setCapability(currentCapability);
      const error = Object.assign(new Error(code), { code });
      const failureKind = liveCallFailureKind(error);
      setProjection(prev => prev ? { ...prev, phase: 'failed', failureKind, revision: prev.revision + 1 } : prev);
      setActiveCall(false);
      boundScopeRef.current = null;
      finishCallPresentation('failed', provisionalScope, failureKind);
      return { ok: false, error_code: code };
    }
    setCapability(currentCapability);
    setContextInfo({
      instance_id: binding.instance_id,
      instance_generation: binding.instance_generation,
      configuration_scope: { ...binding, connection_id: connectionId, connection_scope: connectionScope },
      connection_key: preflight.connection_key || '',
      foreground_call: preflight.foreground_call || null,
    });
    const targetScope = {
      connection_id: connectionId,
      connection_scope: connectionScope,
      connection_key: preflight.connection_key || '',
      instance_id: binding.instance_id,
      instance_generation: binding.instance_generation,
      agent_id: activeAgentId,
      session_id: canonicalSession.session_id,
      context_generation: canonicalSession.context_generation,
      phone_revision: currentCapability.phone.revision,
      media: currentCapability.media,
    };

    const transport = createTransport();

    const preparingScope = {
      ...targetScope,
      call_id: localCallId,
      call_epoch: 1,
    };
    const refreshedProjection = createCallProjection(preparingScope);
    refreshedProjection.phone = currentCapability.phone;
    transportRef.current = transport;
    boundScopeRef.current = targetScope;
    saveLiveCallHint(targetScope, '', transport.getAttemptKey?.() || '');
    setProjection(refreshedProjection);

    try {
      const result = await transport.start(targetScope, options);
      if (!result?.ok || !result.call_id) {
        throw new Error(result?.error_code || 'start_failed');
      }
      const fullBinding = { ...targetScope, ...(result.binding || {}), call_id: result.call_id };
      if (!sameCallScope(fullBinding, result.binding)) throw new Error('live_scope_changed');
      boundScopeRef.current = fullBinding;
      saveLiveCallHint(fullBinding, result.call_id);
      presentationCallIdRef.current = result.call_id;
      const initialProjection = createCallProjection(fullBinding);
      initialProjection.phase = 'active';
      initialProjection.phone = result.phone || currentCapability.phone;
      setProjection(initialProjection);
      stopRingback();
      void playAudioFeedback('callConnected', { force: true });
      return { ok: true, call_id: result.call_id };
    } catch (err) {
      stopRingback();
      if (attempt !== startAttemptRef.current || liveCallFailureKind(err) === 'cancelled') {
        if (!hangupRequestIdRef.current) transportRef.current = null;
        return { ok: false, cancelled: true };
      }
      if (err?.code === 'live_outcome_unknown') {
        transportRef.current = null;
        return { ok: false, outcome_unknown: true };
      }
      if (err?.code === 'live_recovery_required' && err.call?.call_id && err.call?.binding) {
        const fullBinding = { ...targetScope, ...err.call.binding, call_id: err.call.call_id };
        boundScopeRef.current = fullBinding;
        saveLiveCallHint(fullBinding, err.call.call_id);
        presentationCallIdRef.current = err.call.call_id;
        const recoveringProjection = createCallProjection(fullBinding);
        recoveringProjection.phase = 'recovering';
        recoveringProjection.phone = err.call.phone || currentCapability.phone;
        setProjection(recoveringProjection);
        setActiveCall(true);
        setEnding(false);
        setFinalizing(false);
        return { ok: true, call_id: err.call.call_id, recovering: true };
      }
      transportRef.current = null;
      clearLiveCallHint();
      const failureKind = liveCallFailureKind(err);
      setCapability(previous => previous?.phone?.revision === targetScope.phone_revision
        ? projectLiveCallCapabilityFailure(previous, err) : previous);
      boundScopeRef.current = null;
      setProjection(prev => prev ? {
        ...prev,
        phase: 'failed',
        failureKind,
        localClosed: true,
        revision: prev.revision + 1,
      } : prev);
      setActiveCall(false);
      clearTimers();
      finishCallPresentation('failed', preparingScope, failureKind);
      return { ok: false, error_code: err?.code || err?.message || 'start_failed' };
    }
  }, [activeCall, ending, readOnly, connectionId, connectionScope, activeAgentId,
    canonicalSession?.session_id, canonicalSession?.context_generation, contextInfo, capability, language, api,
    clearTimers, createTransport, finishCallPresentation, stopRingback]);

  // Toggle mute
  const toggleMute = useCallback(async (desiredMuted) => {
    if (!transportRef.current || !activeCall) return;
    const desired = Boolean(desiredMuted);
    if (!desired && globalThis.hashiMediaLifecycle) {
      if (!await resumeDesktopMedia()) return;
      if (projection?.phase === 'recovering') await reconnectCall();
    }
    if (desired) setMuted(true);
    try {
      const receipt = await transportRef.current.mute(desired);
      setMuted(desired || receipt?.applied !== true);
    } catch {
      // Provider uncertainty always leaves the browser microphone muted.
      setMuted(true);
    }
  }, [activeCall, projection?.phase, reconnectCall]);

  useEffect(() => {
    if (!activeCall) return undefined;
    return observeMediaLifecycle({
      onBackground: () => {
        transportRef.current?.observeClient?.('client.page_visibility', {visible:false,state:'hidden'});
        const alreadyMuted = transportRef.current?.getMuted?.() ?? muted;
        if (!alreadyMuted) { backgroundMutedRef.current = true; void toggleMute(true); }
      },
      onForeground: () => {
        if (backgroundMutedRef.current) { backgroundMutedRef.current = false; void toggleMute(false); }
      },
      onSuspend: () => {
        backgroundMutedRef.current = false;
        setMuted(true);
        if (projection?.phase !== 'recovering') void transportRef.current?.suspend?.();
      },
      onQuit: () => endCall(),
    });
  }, [activeCall, muted, projection?.phase, toggleMute, endCall]);

  useEffect(() => {
    const windowRef = globalThis.window;
    if (!activeCall || !windowRef?.addEventListener) return undefined;
    const online = () => {
      transportRef.current?.observeClient?.('client.network_state', {
        online: true, state: 'online',
      });
      if (!desktopResumeRequired() && projection?.phase === 'recovering') void reconnectCall();
    };
    const offline = () => {
      transportRef.current?.observeClient?.('client.network_state', {
        online: false, state: 'offline',
      });
      void transportRef.current?.recover?.('network_offline');
    };
    const pagehide = () => transportRef.current?.observeClient?.('client.page_visibility', {
      visible: false, state: 'pagehide', reason: 'page_unload',
    });
    windowRef.addEventListener('online', online);
    windowRef.addEventListener('offline', offline);
    windowRef.addEventListener('pagehide', pagehide);
    return () => {
      windowRef.removeEventListener('online', online);
      windowRef.removeEventListener('offline', offline);
      windowRef.removeEventListener('pagehide', pagehide);
    };
  }, [activeCall, projection?.phase, reconnectCall]);

  const [outputStopped,setOutputStopped]=useState(false);
  const stopSpeech=useCallback(()=>{
    if(transportRef.current?.stopSpeech?.()){setOutputStopped(true);setPlaybackBlocked(true);return true;}
    return false;
  },[]);
  useEffect(()=>{if(!activeCall)setOutputStopped(false);},[activeCall]);
  const enablePlayback = useCallback(async () => {
    try {
      const enabled = transportRef.current
        ? await transportRef.current.enablePlayback()
        : (await audioRef.current?.play(), true);
      setPlaybackBlocked(!enabled);if(enabled)setOutputStopped(false);
    } catch {
      setPlaybackBlocked(true);
    }
  }, []);

  // Check canStart
  const canStart = canStartCall({
    capability,
    readOnly,
    demo,
    recording,
    canonicalSession: session,
    otherCall: activeCall || Boolean(contextInfo?.foreground_call),
  });

  return {
    entrypoint,
    audioRef,
    configurationScope: contextInfo?.configuration_scope || null,
    capability,
    activeCall,
    panelVisible,
    projection,
    muted,
    ending,
    reconnecting,
    elapsedMs,
    finalizing,
    hangupRetryAvailable,
    playbackBlocked,
    enablePlayback,
    stopSpeech,outputStopped,
    dismissCallPresentation,
    canStart,
    boundScope: boundScopeRef.current,
    startCall,
    endCall,
    reconnectCall,
    toggleMute,
  };
}
