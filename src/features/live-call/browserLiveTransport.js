/** Browser media lifetime. HASHI owns call state; media peers may be replaced. */
import { createBrowserUuid } from '../../browserId.js';
import { resolveLiveMediaProtocol } from './liveMediaProtocol.js';
import { watchLiveInputActivity } from './liveInputActivity.js';
import { sameCallScope } from './liveCallPolicy.js';
import { buildTranslateMediaWsUrl, createWsAudioFallback } from './wsAudioFallback.js';
function waitUntil(target, eventName, predicate, signal, timeoutMs) {
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => { clearTimeout(timer); target.removeEventListener(eventName, check); signal.removeEventListener('abort', abort); };
    const finish = error => { cleanup(); error ? reject(error) : resolve(); };
    const check = () => { if (predicate()) finish(); };
    const abort = () => finish(new Error('live_cancelled'));
    if (signal.aborted) return reject(new Error('live_cancelled'));
    target.addEventListener(eventName, check); signal.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => finish(new Error('live_timeout')), timeoutMs);
    check();
  });
}

export function createBrowserLiveTransport({ api, audioElement, env = globalThis,
  entrypoint = 'phone', wsFallbackDelayMs = 2500,
  onPhase = () => {}, onProviderEvent = () => {}, onPlaybackBlocked = () => {},
  iceTimeoutMs = 10000, readyTimeoutMs = 20000 }) {
  let current = null; let disposed = false;
  const peerScopes = new WeakMap();
  const id = () => createBrowserUuid({ cryptoApi: env.crypto });
  const stopTracks = stream => stream?.getTracks().forEach(track => track.stop());
  const quiet = (fn, ...args) => { try { fn(...args); } catch { /* UI observers cannot retain media. */ } };
  const valid = local => current === local && !local.closed && !disposed;
  const currentPeer = (local, pc) => valid(local) && pc && local.pc === pc
    && (!peerScopes.has(pc) || sameCallScope(peerScopes.get(pc), local.scope));
  const liveAudioTracks = local => local.stream?.getAudioTracks?.()
    ?.filter(track => track.readyState !== 'ended') || [];

  function flushObservations(local) {
    if (!local.call?.call_id || typeof api.observe !== 'function' || local.auditFlush) return;
    local.auditFlush = (async () => {
      while (local.pendingObservations.length) {
        const item = local.pendingObservations[0];
        // A delayed observation must never acquire a replacement connection's authority.
        if (item.scope && item.scope.call_epoch !== local.scope.call_epoch) {
          local.pendingObservations.shift(); continue;
        }
        try {
          await api.observe(item.scope || local.scope, local.call.call_id, item.event, item.detail,
            item.eventId, item.observedAt, item.sequence);
          local.pendingObservations.shift();
        } catch { break; }
      }
    })().finally(() => { local.auditFlush = null; });
  }
  function observe(local, event, detail = {}) {
    if (!local) return;
    const item = { event, detail, eventId: id(), observedAt: new Date().toISOString(),
      sequence: ++local.auditSequence, scope: local.call?.call_id ? { ...local.scope } : null };
    if (local.pendingObservations.length < 500) local.pendingObservations.push(item);
    flushObservations(local);
  }
  function silencePlayback(local) {
    if (current !== local) return;
    try { audioElement?.pause(); if (audioElement) audioElement.srcObject = null; } catch {}
  }
  function closePeer(local) {
    const dc = local.dc; const pc = local.pc;
    local.dc = null; local.pc = null;
    local.wsFallback?.close(); local.wsFallback = null;
    local.wsFallbackActive = false; local.wsFallbackPending = false;
    local.playbackCleanup?.(); local.playbackCleanup = null;
    local.inputActivityCleanup?.(); local.inputActivityCleanup = null;
    local.playbackUnlocked = false; local.mediaReady = false;
    local.remoteStream = null;
    try { dc?.close(); } catch {}
    try { pc?.close(); } catch {}
    silencePlayback(local);
  }
  function release(local) {
    stopTracks(local.stream); closePeer(local);
  }
  async function markRecovering(local, reason) {
    if (!valid(local) || local.recoveryPromise) return local.recoveryPromise;
    local.desiredMuted = Boolean(local.desiredMuted);
    local.stream?.getAudioTracks().forEach(track => { track.enabled = false; });
    observe(local, 'client.transport_recovery_started', { reason });
    if (!local.pendingResume) closePeer(local);
    local.recoveryPromise = (async () => {
      let receipt = null;
      if (local.call?.call_id) {
        try {
          receipt = await api.control(local.scope, local.call.call_id, 'end', id(), {
            termination_initiator: 'client_fault', termination_reason: reason,
          });
        } catch (error) {
          observe(local, 'client.recovery_notice_failed', {
            error_code: String(error?.code || 'live_outcome_unknown').slice(0, 120),
          });
        }
      }
      observe(local, 'client.transport_recovery_waiting', { reason,
        server_phase: String(receipt?.phase || 'unknown') });
      if (valid(local)) quiet(onPhase, 'recovering', { reason, receipt });
      return receipt;
    })().finally(() => { local.recoveryPromise = null; });
    return local.recoveryPromise;
  }
  function observeTracks(local) {
    local.stream?.getTracks().forEach(track => {
      track.addEventListener?.('ended', () => {
        observe(local, 'client.media_track_state', { state: 'ended' });
        if (valid(local)) void markRecovering(local, 'media_track_ended');
      });
      track.addEventListener?.('mute', () => observe(local, 'client.media_track_state', { state: 'muted' }));
      track.addEventListener?.('unmute', () => observe(local, 'client.media_track_state', { state: 'unmuted' }));
    });
  }
  async function acquireAudio(local) {
    if (liveAudioTracks(local).length) return local.stream;
    const replacement = await env.navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true }, video: false,
    });
    if (!valid(local)) {
      stopTracks(replacement);
      throw new Error('live_cancelled');
    }
    if (local.stream && local.stream !== replacement) stopTracks(local.stream);
    local.stream = replacement;
    liveAudioTracks(local).forEach(track => { track.enabled = false; });
    observeTracks(local);
    return replacement;
  }
  async function compensate(local) {
    if (local.compensation) return local.compensation;
    local.compensation = (async () => {
      try {
        if (local.call?.call_id && Number.isSafeInteger(local.scope?.call_epoch)
            && local.scope.call_epoch > 0) return await api.control(
          local.scope, local.call.call_id, 'end', local.endKey,
          local.termination || { termination_initiator: 'client_fault', termination_reason: 'startup_failed' },
        );
        if (local.sentStart) return await api.cancelStart(local.scope, local.key,
          local.termination || { termination_initiator: 'client_fault', termination_reason: 'startup_failed' });
        return { ok: true, local_only: true };
      } catch { return { ok: false, error_code: 'live_close_unconfirmed' }; }
    })();
    const pending = local.compensation;
    const receipt = await pending;
    if (receipt?.ok !== true && local.compensation === pending) local.compensation = null;
    return receipt;
  }
  function reportMediaReady(local) {
    if (!currentPeer(local, local.pc) || local.mediaReady || !local.started || !local.playbackUnlocked
        || !local.call?.call_id || !liveAudioTracks(local).some(track => track.enabled)) return;
    local.mediaReady = true;
    observe(local, 'client.media_ready', { input_active: true, playback_unlocked: true });
  }
  function reportUserSpeech(local) {
    if (!valid(local) || local.userSpeechObserved) return;
    local.userSpeechObserved = true;
    observe(local, 'client.user_speech_started');
  }
  async function unlockPlayback(local, pc = local?.pc) {
    if (!local || !currentPeer(local, pc) || local.outputStopped || !local.outputGateOpen || !audioElement?.srcObject) return false;
    try {
      await audioElement.play();
      if (!currentPeer(local, pc) || !local.outputGateOpen || !audioElement.srcObject) return false;
      local.playbackUnlocked = true;
      reportMediaReady(local);
      return true;
    } catch {
      if (currentPeer(local, pc)) {
        local.playbackUnlocked = false;
        observe(local, 'client.playback_blocked', { reason: 'autoplay_rejected' });
        quiet(onPlaybackBlocked);
      }
      return false;
    }
  }
  function observePlayback(local, pc) {
    let lastTime = Number(audioElement?.currentTime) || 0;
    let lastReported = lastTime; let began = false;
    const progress = () => {
      if (!currentPeer(local, pc) || !local.playbackUnlocked || audioElement.paused
          || !local.outputObserved) return;
      const now = Number(audioElement.currentTime);
      if (!Number.isFinite(now) || now <= lastTime) return;
      lastTime = now;
      const detail = { current_time_ms: Math.round(now * 1000),
        ...(local.openingId ? { opening_id: local.openingId } : {}) };
      if (!began) { began = true; observe(local, 'client.playback_started', detail); }
      if (now - lastReported >= 1) {
        lastReported = now;
        observe(local, 'client.playback_progress', detail);
      }
    };
    audioElement?.addEventListener?.('timeupdate', progress);
    local.playbackCleanup = () => audioElement?.removeEventListener?.('timeupdate', progress);
  }
  function configurePeer(local) {
    const pc = new env.RTCPeerConnection();
    local.pc = pc; local.dc = null; local.started = false; local.readySessionId = null;
    local.playbackUnlocked = false; local.mediaReady = false; local.outputObserved = false;
    local.remoteStream = null; local.outputGateOpen = true; local.outputGeneration = 0;
    local.userSpeechObserved = false;
    observePlayback(local, pc);
    local.inputActivityCleanup = watchLiveInputActivity(local.stream, () => {
      if (currentPeer(local, pc)) reportUserSpeech(local);
    }, env);
    local.stream.getTracks().forEach(track => pc.addTrack(track, local.stream));
    pc.addEventListener('track', event => {
      if (!currentPeer(local, pc) || !audioElement) return;
      local.remoteStream = event.streams[0] || new env.MediaStream([event.track]);
      if (local.outputGateOpen && !local.outputStopped) {
        audioElement.srcObject = local.remoteStream;
        void unlockPlayback(local, pc);
      }
    });
    pc.addEventListener('connectionstatechange', () => {
      if (!currentPeer(local, pc)) return;
      const state = String(pc.connectionState || 'unknown');
      observe(local, 'client.peer_connection_state', { state });
      if (local.wsFallbackActive || local.wsFallbackPending) return;
      if (valid(local) && local.pc === pc && ['failed', 'closed'].includes(state)) {
        void markRecovering(local, state === 'failed' ? 'peer_connection_failed' : 'peer_connection_closed');
      }
    });
    pc.addEventListener('iceconnectionstatechange', () => {
      if (currentPeer(local, pc)) observe(local, 'client.ice_connection_state', { state: String(pc.iceConnectionState || 'unknown') });
    });
    pc.addEventListener('icegatheringstatechange', () => {
      if (currentPeer(local, pc)) observe(local, 'client.ice_gathering_state', { state: String(pc.iceGatheringState || 'unknown') });
    });
    const dc = pc.createDataChannel(local.codec.data_channel); local.dc = dc;
    for (const eventName of ['open', 'closing', 'close']) {
      dc.addEventListener(eventName, () => {
        if (!currentPeer(local, pc)) return;
        observe(local, 'client.data_channel_state', { state: eventName });
        if (local.wsFallbackActive || local.wsFallbackPending) return;
        if (valid(local) && local.dc === dc && eventName === 'close') {
          void markRecovering(local, 'data_channel_closed');
        }
      });
    }
    dc.addEventListener('error', () => {
      if (!currentPeer(local, pc)) return;
      observe(local, 'client.data_channel_state', { state: 'error' });
      if (local.wsFallbackActive || local.wsFallbackPending) return;
      if (valid(local) && local.dc === dc) void markRecovering(local, 'data_channel_error');
    });
    dc.addEventListener('message', message => {
      if (!currentPeer(local, pc) || local.dc !== dc || typeof message.data !== 'string' || message.data.length > 65536) return;
      let event; try { event = JSON.parse(message.data); } catch { return; }
      const normalized = local.codec.decode(event);
      if (normalized?.kind === 'output.gate.closed'
          && normalized.generation >= local.outputGeneration) {
        local.outputGeneration = normalized.generation;
        local.outputGateOpen = false;
        local.playbackUnlocked = false;
        silencePlayback(local);
        observe(local, 'client.output_gate_closed', { generation: normalized.generation });
        return;
      }
      if (normalized?.kind === 'output.gate.opened'
          && normalized.generation >= local.outputGeneration) {
        local.outputGeneration = normalized.generation;
        local.outputGateOpen = true;
        if (!local.outputStopped && local.remoteStream && audioElement) {
          audioElement.srcObject = local.remoteStream;
          void unlockPlayback(local, pc);
        }
        return;
      }
      if (normalized?.kind === 'ready') {
        local.started = true; local.readySessionId = normalized.sessionId;
        observe(local, 'client.session_started', { state: 'received' });
        reportMediaReady(local);
      }
      if (normalized?.kind === 'transcript.fragment') {
        if (normalized.detail.speaker === 'user') reportUserSpeech(local);
        if (normalized.detail.speaker === 'assistant') local.outputObserved = true;
        quiet(onProviderEvent, normalized, peerScopes.get(pc) || null);
      }
    });
    return { pc, dc };
  }
  async function waitForReadyOrWsFallback(local, pc, dc, result) {
    const wsUrl = entrypoint === 'translate' && typeof env.WebSocket === 'function'
      ? buildTranslateMediaWsUrl(local.scope, result.call_id, env.location)
      : null;
    if (!wsUrl) {
      await waitUntil(dc, 'message', () => local.started && dc.readyState === 'open', local.aborter.signal, readyTimeoutMs);
      return;
    }
    local.wsFallbackPending = true;
    await new Promise((resolve, reject) => {
      let settled = false;
      let fallbackStarted = false;
      let fallbackTimer = null;
      let overallTimer = null;

      const closePendingFallback = () => {
        if (local.wsFallback && !local.wsFallbackActive) {
          local.wsFallback.close();
          local.wsFallback = null;
        }
      };
      const cleanup = () => {
        local.wsFallbackPending = false;
        clearTimeout(fallbackTimer);
        clearTimeout(overallTimer);
        dc.removeEventListener('message', checkWebRtc);
        pc.removeEventListener('connectionstatechange', checkIceFailed);
        pc.removeEventListener('iceconnectionstatechange', checkIceFailed);
        local.aborter.signal.removeEventListener('abort', onAbort);
      };
      const finish = (err = null) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err || !local.wsFallbackActive) closePendingFallback();
        err ? reject(err) : resolve();
      };
      const onAbort = () => finish(new Error('live_cancelled'));
      const checkWebRtc = () => {
        if (local.started && dc.readyState === 'open') finish();
      };
      const startWsFallback = () => {
        if (settled || fallbackStarted || !valid(local)) return;
        fallbackStarted = true;
        clearTimeout(fallbackTimer);
        let fallback;
        try {
          fallback = createWsAudioFallback({
            url: wsUrl,
            stream: local.stream,
            env,
            isMuted: () => Boolean(local.desiredMuted),
            isOutputAllowed: () => Boolean(local.outputGateOpen && !local.outputStopped),
            onOutputObserved: () => { local.outputObserved = true; },
            onClose: () => {
              if (valid(local) && local.wsFallback === fallback && local.wsFallbackActive) {
                void markRecovering(local, 'peer_connection_closed');
              }
            },
          });
          local.wsFallback = fallback;
        } catch (err) {
          finish(err);
          return;
        }
        fallback.ready.then(() => {
          if (settled || !valid(local)) {
            fallback.close();
            if (local.wsFallback === fallback) local.wsFallback = null;
            if (!settled) finish(new Error('live_cancelled'));
            return;
          }
          local.wsFallbackActive = true;
          local.started = true;
          local.playbackUnlocked = true;
          local.readySessionId = result.provider_session_id || local.readySessionId;
          try { dc.close(); } catch {}
          try { pc.close(); } catch {}
          finish();
        }, (err) => {
          fallback.close();
          if (local.wsFallback === fallback) local.wsFallback = null;
          if (!settled) finish(err);
        });
      };
      const checkIceFailed = () => {
        if (['failed', 'disconnected'].includes(String(pc.iceConnectionState || ''))
            || String(pc.connectionState || '') === 'failed') {
          startWsFallback();
        }
      };

      if (local.aborter.signal.aborted) return finish(new Error('live_cancelled'));
      dc.addEventListener('message', checkWebRtc);
      pc.addEventListener('connectionstatechange', checkIceFailed);
      pc.addEventListener('iceconnectionstatechange', checkIceFailed);
      local.aborter.signal.addEventListener('abort', onAbort, { once: true });
      overallTimer = setTimeout(() => finish(new Error('live_timeout')), readyTimeoutMs);
      fallbackTimer = setTimeout(startWsFallback, Math.max(0, Number(wsFallbackDelayMs) || 2500));
      checkIceFailed();
      checkWebRtc();
    });
  }

  async function negotiate(local, scope, resume = false) {
    let pc, dc, resumeAttempt = null;
    if (resume && local.pendingResume) {
      resumeAttempt = local.pendingResume;
      ({ pc, dc } = resumeAttempt);
    } else {
      if (resume) { local.started = false; local.readySessionId = null; }
      ({ pc, dc } = configurePeer(local));
      await pc.setLocalDescription(await pc.createOffer());
      await waitUntil(pc, 'icegatheringstatechange', () => pc.iceGatheringState === 'complete', local.aborter.signal, iceTimeoutMs);
      if (!valid(local)) throw new Error('live_cancelled');
      if (resume) {
        resumeAttempt = {
          key: id(), scope: Object.freeze({ ...scope }), sdp: pc.localDescription.sdp,
          pc, dc, remoteDescriptionSet: false,
        };
        local.pendingResume = resumeAttempt;
      }
    }
    if (resume) {
      const result = await api.resume(resumeAttempt.scope, local.call.call_id,
        resumeAttempt.sdp, resumeAttempt.key);
      local.call = result;
      local.scope = Object.freeze({ ...local.scope, ...(result.binding || {}) });
      peerScopes.set(pc, Object.freeze({ ...local.scope }));
      if (resolveLiveMediaProtocol(result.media).protocol !== local.codec.protocol) throw new Error('live_media_binding_changed');
      flushObservations(local);
      if (result.sideband_ready !== true || typeof result.sdp_answer !== 'string' || !result.call_id) throw new Error('live_answer_invalid');
      const guardWsFallback = entrypoint === 'translate' && typeof env.WebSocket === 'function';
      if (guardWsFallback) local.wsFallbackPending = true;
      try {
        if (!resumeAttempt.remoteDescriptionSet) {
          await pc.setRemoteDescription({ type: 'answer', sdp: result.sdp_answer });
          resumeAttempt.remoteDescriptionSet = true;
        }
        await waitForReadyOrWsFallback(local, pc, dc, result);
      } finally {
        local.wsFallbackPending = false;
      }
      if (!valid(local)) throw new Error('live_cancelled');
      if (result.provider_session_id && local.readySessionId !== result.provider_session_id) throw new Error('live_provider_binding_changed');
      local.stream.getAudioTracks().forEach(track => { track.enabled = !local.desiredMuted; });
      reportMediaReady(local);
      local.pendingResume = null;
      observe(local, 'client.transport_recovery_completed', { call_epoch: Number(result.binding?.call_epoch || 0) });
      quiet(onPhase, 'active', result);
      return result;
    }
    if (typeof local.beforeAdmission === 'function' && await local.beforeAdmission() !== true)
      throw Object.assign(new Error('desktop_intent_expired'), { code: 'desktop_intent_expired' });
    if (typeof local.admissionGuard === 'function' && local.admissionGuard() !== true)
      throw Object.assign(new Error('desktop_intent_expired'), { code: 'desktop_intent_expired' });
    local.sentStart = true;
    const result = await api.start(scope, pc.localDescription.sdp, local.key);
    local.call = result;
    local.scope = Object.freeze({ ...local.scope, ...(result?.binding || {}),
      ...(result?.call_id ? { call_id: result.call_id } : {}) });
    peerScopes.set(pc, Object.freeze({ ...local.scope }));
    flushObservations(local);
    if (!valid(local)) { await compensate(local); throw new Error('live_cancelled'); }
    if (resolveLiveMediaProtocol(result.media).protocol !== local.codec.protocol) throw new Error('live_media_binding_changed');
    if (result.sideband_ready !== true || typeof result.sdp_answer !== 'string' || !result.call_id) throw new Error('live_answer_invalid');
    const guardWsFallback = entrypoint === 'translate' && typeof env.WebSocket === 'function';
    if (guardWsFallback) local.wsFallbackPending = true;
    try {
      await pc.setRemoteDescription({ type: 'answer', sdp: result.sdp_answer });
      await waitForReadyOrWsFallback(local, pc, dc, result);
    } finally {
      local.wsFallbackPending = false;
    }
    if (!valid(local)) throw new Error('live_cancelled');
    if (result.provider_session_id && local.readySessionId !== result.provider_session_id) throw new Error('live_provider_binding_changed');
    local.desiredMuted = false;
    local.stream.getAudioTracks().forEach(track => { track.enabled = true; });
    reportMediaReady(local);
    quiet(onPhase, 'active');
    return result;
  }
  async function start(scope, options = {}) {
    if (disposed) throw new Error('live_disposed');
    if (current && !current.closed) throw new Error('live_already_open');
    const codec = resolveLiveMediaProtocol(scope.media);
    if (!env.isSecureContext || !env.navigator?.mediaDevices?.getUserMedia || !env.RTCPeerConnection) {
      throw new Error('live_browser_unavailable');
    }
    const local = { scope: Object.freeze({ ...scope }), key: id(), endKey: id(), aborter: new AbortController(),
      closed: false, stream: null, call: null, sentStart: false, started: false, muteVersion: 0, codec,
      admissionGuard: typeof options?.admissionGuard === 'function' ? options.admissionGuard : null,
      beforeAdmission: typeof options?.beforeAdmission === 'function' ? options.beforeAdmission : null,
      desiredMuted: true, controlQueue: Promise.resolve(), termination: null, pendingResume: null, auditSequence: 0,
      pendingObservations: [], auditFlush: null, recoveryPromise: null, resumePromise: null };
    current = local; quiet(onPhase, 'preparing');
    try {
      if (local.admissionGuard && local.admissionGuard() !== true)
        throw Object.assign(new Error('desktop_intent_expired'), { code: 'desktop_intent_expired' });
      await acquireAudio(local);
      quiet(onPhase, 'connecting');
      return await negotiate(local, scope, false);
    } catch (error) {
      const userCancelled = local.closed || disposed || current !== local;
      if (local.call?.call_id && !userCancelled) {
        if (!local.termination) local.termination = { termination_initiator: 'client_fault', termination_reason: 'startup_failed' };
        observe(local, 'client.start_failed', { error_code: String(error?.code || error?.message || 'start_failed').slice(0, 160) });
        await markRecovering(local, 'startup_failed');
        const recoverable = Object.assign(new Error('live_recovery_required'), {
          code: 'live_recovery_required', call: local.call,
        });
        throw recoverable;
      }
      observe(local, 'client.start_failed', { error_code: String(error?.code || error?.message || 'start_failed').slice(0, 160) });
      local.closed = true; local.aborter.abort(); await compensate(local); release(local);
      if (current === local && !userCancelled) quiet(onPhase, error.code === 'live_outcome_unknown' ? 'outcome_unknown' : 'failed');
      throw error;
    }
  }
  async function attachExisting(scope, call) {
    if (disposed || (current && !current.closed)) throw new Error('live_already_open');
    if (!env.isSecureContext || !env.navigator?.mediaDevices?.getUserMedia || !env.RTCPeerConnection) {
      throw new Error('live_browser_unavailable');
    }
    if (!call?.call_id || !call?.binding) throw new Error('live_call_binding_invalid');
    const codec = resolveLiveMediaProtocol(call.media || scope.media);
    const local = { scope: Object.freeze({ ...scope, ...(call.binding || {}),
        phone_revision: call.phone?.revision || scope.phone_revision }),
      key: id(), endKey: id(), aborter: new AbortController(), closed: false, stream: null,
      call: { ...call, binding: call.binding }, sentStart: false, started: false, muteVersion: 0, codec,
      openingId: call.opening?.opening_id || '',
      desiredMuted: true, controlQueue: Promise.resolve(), termination: null, pendingResume: null, auditSequence: 0,
      pendingObservations: [], auditFlush: null, recoveryPromise: null, resumePromise: null };
    current = local;
    quiet(onPhase, 'recovering');
    try {
      await acquireAudio(local);
      try {
        await api.control(local.scope, local.call.call_id, 'end', id(), {
          termination_initiator: 'client_fault', termination_reason: 'page_unload',
        });
      } catch (error) {
        observe(local, 'client.recovery_notice_failed', {
          error_code: String(error?.code || 'live_outcome_unknown').slice(0, 120),
        });
      }
      return await resume();
    } catch (error) {
      if (valid(local)) {
        local.stream?.getAudioTracks().forEach(track => { track.enabled = false; });
        closePeer(local);
        quiet(onPhase, 'recovering', { reason: 'page_reload_recovery_failed' });
      }
      throw error;
    }
  }

  async function resume() {
    const local = current;
    if (!local || local.closed || !local.call?.call_id) throw new Error('live_not_active');
    if (local.resumePromise) return local.resumePromise;
    if (!valid(local)) throw new Error('live_media_track_unavailable');
    local.resumePromise = (async () => {
      await acquireAudio(local);
      liveAudioTracks(local).forEach(track => { track.enabled = false; });
      if (!local.pendingResume) closePeer(local);
      quiet(onPhase, 'connecting');
      observe(local, 'client.transport_resume_started', {});
      try {
        return await negotiate(local, local.scope, true);
      } catch (error) {
        // A hangup can abort an in-flight resume. Once this transport no longer
        // owns the call, it must not issue recovery reads or alter call state.
        if (!valid(local)) throw error;
        observe(local, 'client.transport_resume_failed', {
          error_code: String(error?.code || error?.message || 'live_resume_failed').slice(0, 120),
        });
        const pending = local.pendingResume;
        if (pending && valid(local) && typeof api.snapshot === 'function') {
          try {
            const refreshed = await api.snapshot(local.scope, local.call.call_id);
            const snapshot = refreshed?.snapshot;
            if (valid(local) && snapshot?.scope && snapshot.phase === 'recovering'
                && Number(snapshot.scope.call_epoch) > Number(pending.scope.call_epoch)) {
              local.scope = Object.freeze({ ...local.scope, ...snapshot.scope });
              local.call = { ...local.call, ...snapshot, binding: snapshot.scope };
              local.pendingResume = null;
              closePeer(local);
            }
          } catch { /* Keep the exact pending offer for an idempotent retry. */ }
        }
        await markRecovering(local, 'transport_resume_failed');
        throw error;
      }
    })().finally(() => { local.resumePromise = null; });
    return local.resumePromise;
  }
  async function mute(muted) {
    const local = current;
    if (!local || local.closed || !local.call) throw new Error('live_not_active');
    if (!liveAudioTracks(local).length || !local.pc) await resume();
    const version = ++local.muteVersion; local.desiredMuted = Boolean(muted);
    liveAudioTracks(local).forEach(track => { track.enabled = false; });
    const operation = local.controlQueue.catch(() => {}).then(() => {
      if (local.closed) throw new Error('live_not_active');
      return api.control(local.scope, local.call.call_id, muted ? 'mute' : 'unmute', id());
    });
    local.controlQueue = operation;
    const receipt = await operation;
    if (!local.closed && current === local && version === local.muteVersion && !local.desiredMuted && receipt.applied === true) {
      liveAudioTracks(local).forEach(track => { track.enabled = true; });
      reportMediaReady(local);
    }
    return receipt;
  }
  async function end(termination) {
    if (termination?.termination_initiator !== 'user' || termination?.termination_reason !== 'user_hangup') {
      throw new Error('live_user_hangup_required');
    }
    const local = current;
    if (!local) return { ok: true, local_only: true };
    if (local.termination?.termination_initiator !== 'user'
        || local.termination?.termination_reason !== 'user_hangup') {
      // A fault observation and a later user hangup are distinct requests.
      // Keep user retries idempotent, but never reuse an earlier fault receipt.
      local.compensation = null;
      local.endKey = id();
    }
    local.termination = { ...termination };
    observe(local, 'client.termination_requested', {
      initiator: local.termination.termination_initiator, reason: local.termination.termination_reason,
    });
    local.closed = true; local.desiredMuted = true; local.muteVersion += 1;
    local.stream?.getAudioTracks().forEach(track => { track.enabled = false; });
    silencePlayback(local); local.aborter.abort(); quiet(onPhase, 'ending');
    const receipt = await compensate(local); release(local);
    const result = { ...receipt, local_audio_closed: true };
    quiet(onPhase, receipt.ok ? 'ended' : 'outcome_unknown', result);
    return result;
  }
  function closeLocal() {
    const local = current;
    if (!local || local.closed) return { ok: true, local_only: true };
    local.closed = true; local.desiredMuted = true; local.muteVersion += 1;
    local.stream?.getAudioTracks().forEach(track => { track.enabled = false; });
    silencePlayback(local); local.aborter.abort(); release(local);
    return { ok: true, local_audio_closed: true };
  }
  return { start, resume, attachExisting, mute, end, closeLocal,
    stopSpeech() {
      const local=current;if(!local || local.closed)return false;
      local.outputStopped=true;local.playbackUnlocked=false;local.wsFallback?.stopPlayback();silencePlayback(local);return true;
    },
    enablePlayback() {
      const local=current;if(!local || local.closed)return Promise.resolve(false);
      local.outputStopped=false;
      if(local.outputGateOpen && local.remoteStream && audioElement)audioElement.srcObject=local.remoteStream;
      return unlockPlayback(local);
    },
    setOpening(opening) { if (current) current.openingId = opening?.opening_id || ''; },
    suspend() {
      const local=current;
      if(!local || local.closed)return Promise.resolve({ok:true,local_only:true});
      local.desiredMuted=true;
      const recovery=markRecovering(local,'peer_connection_closed');
      stopTracks(local.stream);local.stream=null;
      return recovery;
    },
    recover(reason = 'network_offline') {
      const allowed = new Set(['network_offline', 'media_track_ended', 'peer_connection_closed',
        'peer_connection_failed', 'data_channel_closed', 'data_channel_error']);
      if (!allowed.has(reason)) throw new Error('live_recovery_reason_invalid');
      return markRecovering(current, reason);
    },
    updateBinding(binding) {
      const local = current;
      if (!local || !binding || local.closed) return false;
      if ((binding.call_id && binding.call_id !== local.call?.call_id)
          || Number(binding.call_epoch) < Number(local.scope.call_epoch)) return false;
      local.scope = Object.freeze({ ...local.scope, ...binding });
      if (local.call) local.call = { ...local.call, binding: { ...(local.call.binding || {}), ...binding } };
      flushObservations(local);
      return true;
    },
    observeClient(event, detail = {}) { observe(current, event, detail); },
    getBinding: () => current?.call?.binding || null,
    getMuted: () => current?.desiredMuted !== false,
    getAttemptKey: () => current?.key || null,
    dispose() { disposed = true; return closeLocal(); } };
}
