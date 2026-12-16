import { CAPTURE_FAILURE_LIMIT, needsDesktopSession } from '../../../shared/remote_desktop_recovery.js';
import { createInputQueue, chunkText, isRefusedInput, isReleaseEvent } from './remoteDesktopPolicy.js';
import { frameDisplayIds, normalizeDisplaySelection, viewOptionsForDisplayIds } from './remoteDesktopDisplayPolicy.js';
import { ENGINE_CLASSIC, ENGINE_GPU_VIDEO, ENGINE_PREFERENCE_KEY, ENGINE_TURBO_TILES, createFrameMetrics, isDesktopEngine, normalizeEngine } from './remoteDesktopEngine.js';
import { resolveSupportedVideoDecoders } from './remoteDesktopVideoDecoder.js';

const fastProfile = profile => profile === 'smooth' || profile === 'ultra_smooth';
// Auto must feel immediate too: throttle pointer moves to ~30 Hz instead of
// the slow-profile 10 Hz, without changing the stream profile semantics.
const moveThrottleMs = profile => (profile === 'smooth' || profile === 'ultra_smooth' || profile === 'auto') ? 33 : 100;
// A refused credential is the one frame answer that stops the frame loop.
const controlStoppingFrameErrors = new Set([
  'desktop_auth_required', 'desktop_session_forbidden', 'desktop_sign_in_required',
]);
// Permanently unsupported platforms must not keep triggering discovery
// requests: the answer can never change for this installation.
const permanentDiscoveryErrors = new Set(['desktop_platform_unsupported']);
const legacyMultiDisplayErrors = new Set(['desktop_invalid_fields', 'desktop_invalid_request']);
const refusedEngineErrors = new Set([
  ...legacyMultiDisplayErrors, 'desktop_invalid_operation', 'desktop_unsupported_engine',
]);
// Only the backend saying a session or lease no longer exists may take
// control away. A busy, slow or rate-limited moment must never.
const controlLostCodes = new Set([
  'desktop_control_expired', 'desktop_session_expired', 'desktop_session_forbidden',
  'desktop_auth_required', 'desktop_sign_in_required',
]);
const isControlLost = error => Boolean(error)
  && (controlLostCodes.has(error.message) || [401, 403, 404, 410].includes(error.status));
// 400/429 answers never reached the target: keep the lease and the queue.
const isTransientInput = error => Boolean(error)
  && ([400, 429].includes(error.status)
    || ['desktop_input_rate', 'desktop_worker_busy', 'desktop_input_queue_full'].includes(error.message));
const detailFor = (error, operation) => ({
  layer:error?.layer,
  retryable:error?.retryable === true,
  operation,
  ...error?.failureDetail,
  ...(Number.isInteger(error?.status) ? { status:error.status } : {}),
});

/** A disposable projection, not a second desktop authority. */
export class RemoteDesktopClient {
  constructor(api, onState, { small = false, autoControl = false, maxSizeMode = null, local = false, onProfileUnsupported = () => {}, onLifecycle = () => {},
    selectDisplays = displays => [(displays.find(row => row.primary) || displays[0])?.id].filter(Boolean), onDisplaySelection = () => {},
    engineStorage } = {}) {
    this.api = api; this.onState = onState; this.small = small; this.autoControl = autoControl; this.local = local === true;
    // Auto is the shipped default: the picture follows the window instead of
    // waiting for someone to open the preset menu and pick it back.
    this.maxSizeMode = maxSizeMode || (this.local ? "auto" : null);
    this.onViewportResize = () => {
      if (!this.local || this.maxSizeMode !== "auto" || this.disposed) return;
      clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => this.refreshSizeCap(), 160);
    };
    if (typeof globalThis.addEventListener === "function") globalThis.addEventListener("resize", this.onViewportResize);
    this.onProfileUnsupported = onProfileUnsupported; this.onLifecycle = onLifecycle;
    this.selectDisplays = selectDisplays; this.onDisplaySelection = onDisplaySelection;
    this.state = { targets: [], session: null, meta: null, blob: null, frame: null, transport: 'http', effectiveProfile: 'standard', selectedDisplayIds: [], requestedDisplayIds: [], viewError: '', controlling: false, inputPaused: false, busy: false, error: '', errorDetail:null, receivedAt: 0 };
    this.epoch = 0; this.disposed = false; this.interval = 500; this.refreshProfile = 'auto'; this.pendingMove = null;
    // Engine tier in force plus what this connection proved it can run. The
    // metrics ring feeds the HUD; both are cheap, per-client objects.
    this.engine = ENGINE_CLASSIC;
    this.preferredEngine = ENGINE_CLASSIC;
    this.engineRequestId = 0;
    this.engineDecoders = [];
    try {
      this.engineStorage = engineStorage ?? globalThis.localStorage;
      const saved = this.engineStorage?.getItem(ENGINE_PREFERENCE_KEY);
      if (isDesktopEngine(saved)) this.preferredEngine = saved;
    } catch { /* the preference is optional when storage is unavailable */ }
    this.engineSupport = { turboTiles: false, gpuVideo: false };
    this.engineNotice = false;
    this.metrics = createFrameMetrics();
    this.pollPromise = null; this.refreshPending = false; this.interactionUntil = 0;
    this.streamFailures = 0;
    this.active = true; this.foreground = true; this.enabled = true; this.connectionWanted = true;
    this.rebinding = false;
    this.viewDispatch = null; this.viewRequest = null; this.viewSequence = 0;
  }
  update(patch) {
    if (this.disposed) return;
    const value=Object.hasOwn(patch,'error') && !Object.hasOwn(patch,'errorDetail')
      ? {...patch,errorDetail:null} : patch;
    this.state = { ...this.state, ...value }; this.onState(this.state);
  }
  lifecycle(event, details = {}) { try { this.onLifecycle(event, details); } catch {} }
  canRecover() { return !this.disposed && this.enabled && this.connectionWanted && this.active && this.foreground; }
  terminateDisabled(error, operation = 'desktop') {
    if (error?.message !== 'desktop_disabled') return false;
    const hadSession=Boolean(this.state.session);
    this.enabled=false; this.connectionWanted=false; this.controlFailure=false;
    ++this.epoch; this.viewRequest = null;
    clearTimeout(this.pollTimer); this.pollTimer=null;
    clearTimeout(this.discoveryTimer); this.discoveryTimer=null;
    clearTimeout(this.controlRetryTimer); this.controlRetryTimer=null;
    clearTimeout(this.streamRetryTimer); this.streamRetryTimer=null;
    clearTimeout(this.heartbeatTimer); this.heartbeatTimer=null;
    this.discardMove();
    this.frameAbort?.abort(); this.frameAbort=null;
    this.refreshPending=false; this.interactionUntil=0;
    this.queue?.close(); this.queue=null; this.lease=null;
    this.stopStream();
    this.update({
      targets:[],session:null,meta:null,blob:null,frame:null,transport:'http',
      selectedDisplayIds:[],requestedDisplayIds:[],viewError:'',controlling:false,inputPaused:false,busy:false,
      error:'desktop_disabled',
      errorDetail:{ ...detailFor(error,operation),retryable:false },
    });
    if (hadSession) this.lifecycle('session_closed',{ reason:'desktop_disabled',intentional:false });
    return true;
  }
  start(enabled = true) {
    this.disposed = false; this.enabled = Boolean(enabled); this.connectionWanted = Boolean(enabled);
    if (this.enabled) this.resume('client_started');
  }
  setActive(active) {
    this.active = Boolean(active);
    this.stream?.configure(this.active && this.foreground ? this.refreshProfile : 'economy');
    if (!this.active) this.resetInput('layout_hidden');
    else this.resume('layout_visible');
  }
  setForeground(foreground) {
    this.foreground = Boolean(foreground);
    this.stream?.configure(this.active && this.foreground ? this.refreshProfile : 'economy');
    if (!this.foreground) this.resetInput('page_hidden');
    else this.resume('page_visible');
  }
  resetInput(reason = 'focus_changed') {
    if (this.state.controlling) this.input({ kind:'reset' });
    this.lifecycle('input_reset', { reason });
  }
  resume(reason = 'resume') {
    if (!this.canRecover()) return;
    this.lifecycle('resume', { reason, has_session:Boolean(this.state.session), controlling:this.state.controlling });
    if (!this.state.session) { clearTimeout(this.discoveryTimer); void this.discover(); return; }
    this.requestFreshFrame();
    if (!this.stream) void this.startStream(this.epoch);
    if (this.state.controlling && this.lease) {
      clearTimeout(this.heartbeatTimer);
      this.heartbeat(this.epoch, this.state.session.session_id, this.lease, 0);
    } else this.scheduleAutoControl(0);
  }
  pauseCapture(error) {
    this.forceKeyframe = true;
    this.update({ inputPaused:true, error:'desktop_capture_failed', errorDetail:detailFor(error, 'frame') });
    this.discardMove();
    this.queue?.discardPendingInput();
  }
  recoverSession(error) {
    if (!needsDesktopSession(error?.message)) return false;
    // Invalidate the epoch and drop pending input before rediscovery.
    // Old lease cleanup must not delay binding to the current console.
    void this.disconnect({ intentional:false, reason:error.message });
    this.update({ error:'desktop_session_expired', errorDetail:detailFor(error, 'session') });
    // A console can disappear briefly during a switch. Revalidate until
    // the first usable picture, pacing repeated losses during startup.
    const delay = this.rebinding ? 1000 : 0;
    this.rebinding = true;
    this.scheduleDiscovery(delay);
    return true;
  }
  scheduleDiscovery(delay = 2000) {
    clearTimeout(this.discoveryTimer);
    if (!this.canRecover() || this.state.session) return;
    this.discoveryTimer = setTimeout(() => { this.discoveryTimer = null; void this.discover(); }, delay);
  }
  scheduleAutoControl(delay = 0) {
    if (this.controlRetryTimer) return;
    if (!this.autoControl || !this.canRecover() || !this.state.session || this.state.controlling || this.rebinding) return;
    // Targeted suppression only: a confirmed control failure (heartbeat
    // release, failed or unknown acquisition outcome) is never silently
    // replayed just because a fresh frame arrived. Initial connection and
    // lock/unlock recovery clear the flag and keep automatic acquisition.
    if (this.controlFailure) return;
    this.controlRetryTimer = setTimeout(() => {
      this.controlRetryTimer = null;
      void this.acquire({ automatic:true });
    }, delay);
  }
  setRefreshProfile(profile) {
    if (!['auto', 'economy', 'standard', 'smooth', 'ultra_smooth'].includes(profile)) throw new Error('desktop_invalid_refresh_profile');
    this.refreshProfile = profile;
    this.interval = profile === 'economy' ? 1000 : fastProfile(profile) ? 0 : profile === 'auto' ? 250 : 500;
    this.stream?.configure(profile);
  }
  /** Remember the user's choice separately from a negotiated fallback. */
  setEngine(engine) {
    if (!isDesktopEngine(engine) || normalizeEngine(engine, this.engineSupport) !== engine) return this.engine;
    this.preferredEngine = engine;
    try { this.engineStorage?.setItem(ENGINE_PREFERENCE_KEY, engine); } catch { /* optional storage */ }
    this.applyEngine(engine);
    return engine;
  }

  applyEngine(engine, { fallback = false, reason = null, configure = true } = {}) {
    if (this.engine !== engine) {
      this.engine = engine;
      if (configure) this.engineRequestId += 1;
      this.forceKeyframe = true;
      this.metrics.reset();
      if (configure) this.configureStreamEngine();
    }
    this.engineNotice = fallback;
    this.update({ engine, engineNotice: fallback, gpuFallbackReason: reason, hud: this.metrics.snapshot() });
  }

  configureStreamEngine() {
    this.stream?.configureEngine?.(this.engine,
      this.engine === ENGINE_GPU_VIDEO ? this.engineDecoders : [], this.engineRequestId);
  }

  acceptEngineNotice(message) {
    if (!isDesktopEngine(message?.engine)) return;
    const requestId = message.engine_request_id;
    if (requestId !== undefined && requestId !== this.engineRequestId) return;
    if (requestId === undefined && this.engineRequestId !== 0 && message.requested !== this.engine) return;
    if (message.engine === this.engine) return;
    // A different tier is authoritative only as a refusal of this request
    // or as a decoder failure tied to the requested video frame.
    const decoderFailed = message.requested === this.engine && typeof message.fallback_reason === 'string';
    if (message.supported !== false && !decoderFailed) return;
    const wasGpu = this.engine === ENGINE_GPU_VIDEO;
    this.engineSupport = {
      ...this.engineSupport,
      ...(wasGpu ? { gpuVideo: false } : { turboTiles: false, gpuVideo: false }),
    };
    this.applyEngine(message.engine, { fallback: true,
      reason: wasGpu ? (message.fallback_reason || '') : null, configure: decoderFailed });
    this.update({ engineSupport: this.engineSupport });
  }

  /** What a poll asks for: the cursor, the tier in force and the profile. */
  pollArgs(requestedProfile = this.refreshProfile) {
    return {
      session_id: this.state.session?.session_id,
      // Patches are only requested once this client can paint them; the
      // capture source answers a caller without the flag with a whole keyframe.
      after_frame: this.forceKeyframe ? '' : (this.state.meta?.frame_id || ''),
      patch_capable: true,
      // The capture source only produces source-side patches for the tier it is
      // asked for; dropping it here kept every poll on the Classic re-encoder.
      ...(this.engine && this.engine !== 'classic' ? { engine_mode: this.engine } : {}),
      ...this.maxSizeOptions(),
      ...(fastProfile(requestedProfile) ? { refresh_profile: requestedProfile } : {}),
    };
  }
  requestFreshFrame() {
    if (this.disposed || !this.state.session) return;
    if (this.stream) return;
    clearTimeout(this.pollTimer);
    if (this.pollPromise) { this.refreshPending = true; return; }
    void this.poll(this.epoch);
  }
  noteInteraction() {
    if (this.refreshProfile !== 'economy') return;
    const now = performance.now(), wasIdle = now >= this.interactionUntil;
    this.interactionUntil = now + 5000;
    // Economy stays cheap while idle, then briefly uses the standard cadence
    // when the user returns.
    if (wasIdle) this.requestFreshFrame();
  }
  async discover(force = this.rebinding) {
    if (this.state.busy || this.state.session || !this.canRecover()) return;
    const epoch = ++this.epoch; this.update({ busy: true, error: '', targets: [] });
    try {
      const r = await this.api('targets', force ? { revalidate:true } : {});
      if (epoch !== this.epoch || this.disposed) return;
      const targets = r.targets || [];
      this.discoveryFailures=0;
      this.update({ targets });
      if (targets.length === 1) await this.open(targets[0], epoch);
      else if (targets.length > 1) {
        // The server orders and pins the binding; never dead-end on ambiguity.
        this.lifecycle('target_ambiguous', { count: targets.length });
        await this.open(targets[0], epoch);
      }
    } catch (e) {
      if (epoch === this.epoch) {
        if (this.terminateDisabled(e,'targets')) return;
        this.update({ error:e.message,errorDetail:{layer:e.layer,retryable:e.retryable === true,...e.failureDetail} });
        this.discoveryFailures=(this.discoveryFailures || 0)+1;
        // A forced probe can invalidate the old binding with a 409. A
        // fresh discovery then builds the new one, even without retryable.
        if ((needsDesktopSession(e.message) || e.retryable === true) && !permanentDiscoveryErrors.has(e.message)) {
          this.scheduleDiscovery(Math.min(10000, 1000 * (2 ** Math.min(3, this.discoveryFailures - 1))));
        }
      }
    }
    finally { if (epoch === this.epoch) this.update({ busy: false }); }
  }
  async probeTurboTier() {
    const sessionId = this.state.session?.session_id;
    if (!sessionId) return null;
    const epoch = this.epoch;
    // Give capture and view changes time to settle on the same session.
    for (const delay of [0, 150, 450]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (this.disposed || epoch !== this.epoch || this.state.session?.session_id !== sessionId) return null;
      try {
        const frame = await this.api('frame', { session_id: sessionId, after_frame: '', engine_mode: 'turbo_tiles', patch_capable: true });
        // HASHI answers an empty cursor with a binary keyframe. Classic can
        // also label a keyframe but sends a JPEG.
        const encoding = frame?.meta?.encoding;
        return encoding === 'tiles' || (encoding === 'keyframe' && frame?.package === true);
      } catch (error) {
        // A view change invalidates this capture even when HASHI does not mark the reply retryable.
        const captureInterrupted = ['desktop_capture_busy', 'desktop_view_changed'].includes(error.message);
        if (!captureInterrupted && error.retryable !== true) return false;
      }
    }
    return null;
  }

  async refreshEngineSupport() {
    const epoch = this.epoch;
    const sessionId = this.state.session?.session_id;
    const modes = this.state.session?.engine_modes;
    const declared = Array.isArray(modes);
    const turboTiles = declared ? modes.includes(ENGINE_TURBO_TILES) : await this.probeTurboTier();
    // Transient failures and replies from a closed session leave capability unchanged.
    if (turboTiles === null || this.disposed || epoch !== this.epoch || this.state.session?.session_id !== sessionId) return null;
    let decoders = [];
    if (declared && modes.includes(ENGINE_GPU_VIDEO)) {
      try { decoders = await resolveSupportedVideoDecoders(); } catch { /* unsupported browser */ }
    }
    if (this.disposed || epoch !== this.epoch || this.state.session?.session_id !== sessionId) return null;
    this.engineDecoders = decoders;
    // The standalone capture worker advertises GPU video but encodes H.264 only.
    const gpuVideo = decoders.some(codec => !this.local || codec.startsWith('avc1.'));
    this.engineSupport = { turboTiles, gpuVideo };
    this.update({ engineSupport: this.engineSupport });
    const next = normalizeEngine(this.preferredEngine, this.engineSupport);
    const unavailable = next !== this.preferredEngine;
    this.applyEngine(next, { fallback: unavailable,
      reason: unavailable && this.preferredEngine === ENGINE_GPU_VIDEO ? '' : null });
    return turboTiles;
  }

  async open(target, epoch = this.epoch) {
    if (epoch !== this.epoch || this.disposed || this.state.session) return;
    this.update({ busy: true, error: '' });
    let session;
    try {
      session = await this.api('open', { target });
      if (epoch !== this.epoch || this.disposed) { await this.api('close', { session_id: session.session_id }).catch(() => {}); return; }
      this.viewSequence = 0; this.viewDispatch = null; this.viewRequest = null;
      session = { ...session, binding:session.binding || target };
      this.engine = ENGINE_CLASSIC; this.engineNotice = false;
      this.engineSupport = { turboTiles: false, gpuVideo: false };
      this.update({ session, engine: ENGINE_CLASSIC, effectiveEngine: null, hudTransport: null, hud: null, engineSupport: this.engineSupport, engineNotice: false,
        gpuFallbackReason: null, selectedDisplayIds:[], requestedDisplayIds:[], viewError:'' });
      const displayIds = normalizeDisplaySelection(session.displays, this.selectDisplays(session.displays, session.binding || target));
      if (!displayIds.length) throw new Error('desktop_invalid_display');
      await this.view(displayIds, { initial:true });
    } catch (e) {
      if (epoch !== this.epoch || this.disposed) return;
      if (this.terminateDisabled(e,'open')) return;
      if (session) await this.api('close', { session_id: session.session_id }).catch(() => {});
      if (epoch === this.epoch) {
        this.update({ errorDetail:{layer:e.layer,retryable:e.retryable === true,...e.failureDetail}, error: e.message, session: null });
        if (!['desktop_auth_required','desktop_session_forbidden','desktop_platform_unsupported'].includes(e.message)) this.scheduleDiscovery(2000);
      }
    } finally { if (epoch === this.epoch) this.update({ busy: false }); }
  }
  applyFrameEngine({ meta, engine }) {
    const report = meta.engine;
    const reported = typeof report === 'string' ? report : report?.engine;
    const effectiveEngine = isDesktopEngine(reported) ? reported
      : meta.video_fallback ? ENGINE_TURBO_TILES : engine || this.engine;
    if (this.engine === ENGINE_GPU_VIDEO && effectiveEngine !== ENGINE_GPU_VIDEO
        && (meta.video_fallback || report?.requested === ENGINE_GPU_VIDEO || typeof report === 'string' || engine === ENGINE_GPU_VIDEO)) {
      this.applyEngine(effectiveEngine, { fallback: true, reason: report?.fallback_reason || meta.fallback_reason || meta.video_fallback || '' });
    }
    return effectiveEngine;
  }
  async acceptFrame(r, epoch, started = performance.now()) {
    if (this.disposed || epoch !== this.epoch || !r?.meta) return null;
    if (r.engineRequestId !== undefined && r.engineRequestId !== this.engineRequestId) return false;
    // An HTTP decode failure negotiates the next engine but supplies no
    // pixels to confirm a view, advance the cursor or resume input.
    if (r.meta.video_fallback && !r.frame && !r.blob) {
      this.applyFrameEngine(r);
      this.forceKeyframe = true;
      return false;
    }
    // A patch encoded against a baseline this client no longer holds cannot be
    // applied; the next poll restarts from a keyframe without blanking the view.
    // An unchanged receipt contains no pixels to restore a lost picture.
    if (r.needsKeyframe || (r.visible === false && (this.rebinding || this.forceKeyframe))) {
      this.forceKeyframe = true;
      return false;
    }
    const requested = this.viewRequest;
    if (requested) {
      if (!requested.acknowledged) return false;
      const displays = r.meta.displays || this.state.session?.displays || [];
      const actual = frameDisplayIds(r.meta, displays, displays.length === 1 ? [displays[0].id] : []);
      const matches = actual.length === requested.ids.length && requested.ids.every(id => actual.includes(id));
      const missing = requested.ids.some(id => !displays.some(row => row.id === id));
      if (!matches && !requested.readbackOnly && !missing && performance.now() < requested.deadline) return false;
      this.viewRequest = null;
      this.update({ requestedDisplayIds:[], ...(!matches && !requested.readbackOnly
        ? {viewError:missing ? 'desktop_display_changed' : 'desktop_view_unconfirmed'} : {}) });
      if (matches && requested.persist) this.onDisplaySelection(actual, this.state.session?.binding);
    }
    if (this.disposed || epoch !== this.epoch) return null;
    this.rebinding = false;
    this.frameFailures = 0;
    const receivedAt = performance.now();
    // HTTP age excludes request transit. WebSocket is already a pushed frame,
    // so only the server-provided age is counted there.
    const transit = r.transport === 'websocket' ? 0 : Math.max(0, receivedAt - started);
    const meta = { ...r.meta, age_ms: r.meta.age_ms + transit };
    const displays = meta.displays || this.state.session?.displays || [];
    const selectedDisplayIds = frameDisplayIds(meta, displays, this.state.selectedDisplayIds);
    if (this.state.selectedDisplayIds.some(id => !displays.some(row => row.id === id))) {
      this.update({viewError:'desktop_display_changed'});
    }
    // The decoder carries the frame header's own length; the HTTP fallback has no
    // header length, so the blob it fetched is the measure there.
    const frameBytes = Number.isFinite(meta.payload_length)
      ? meta.payload_length
      : (Number.isFinite(r.blob?.size) ? r.blob.size : 0);
    this.metrics.observe({
      at: receivedAt,
      bytes: frameBytes,
      latencyMs: meta.age_ms,
      encoding: meta.encoding,
      visible: r.visible !== false,
    });
    // A tiles frame here is not evidence of the bound endpoint's tier: the
    // Workbench relay re-encodes plain JPEGs into keyframe then tiles patches,
    // so a Classic source produces the same marker. Only probeTurboTier() --
    // an answer to an explicit engine_mode request -- may unlock Turbo.
    const effectiveEngine = this.applyFrameEngine(r);
    this.update({
      meta,
      receivedAt,
      selectedDisplayIds,
      inputPaused: false,
      engine: this.engine,
      engineSupport: { ...this.engineSupport },
      engineNotice: this.engineNotice,
      ...(!meta.video_fallback ? { effectiveEngine, hudTransport: r.transport || 'http' } : {}),
      hud: this.metrics.snapshot(),
      transport: r.transport || 'http',
      effectiveProfile: r.effectiveProfile || meta.effective_profile || this.refreshProfile,
      ...(r.frame ? { frame: r.frame, blob: null } : r.blob ? { blob: r.blob, frame: null } : {}),
      ...(!this.controlFailure ? { error: '', errorDetail: null } : {}),
    });
    this.forceKeyframe = false;
    this.scheduleAutoControl(0);
    return true;
  }
  async startStream(epoch = this.epoch) {
    if (this.disposed || epoch !== this.epoch || !this.state.session || this.stream || this.streamStarting || typeof this.api.openStream !== 'function') return false;
    clearTimeout(this.streamRetryTimer); this.streamRetryTimer = null;
    const engineRequestId = this.engineRequestId;
    const opening = this.api.openStream({
      sessionId: this.state.session.session_id,
      refreshProfile: this.active && this.foreground ? this.refreshProfile : 'economy',
      engine: this.engine,
      engineRequestId,
      afterFrame: this.state.meta?.frame_id || '',
      onEngine: message => {
        if (!this.disposed && epoch === this.epoch) this.acceptEngineNotice(message);
      },
      onFrame: frame => { void this.acceptFrame(frame, epoch); },
      onError: error => { queueMicrotask(() => this.handleStreamFailure(error, epoch)); },
      onStatus: transport => this.lifecycle('transport_changed', { transport }),
    });
    this.streamStarting = opening;
    try {
      const stream = await opening;
      if (this.disposed || epoch !== this.epoch || !this.state.session) { stream.close(); return false; }
      this.stream = stream;
      if (this.engineRequestId !== engineRequestId) this.configureStreamEngine();
      this.streamFailures = 0;
      clearTimeout(this.pollTimer);
      this.frameAbort?.abort();
      this.update({ transport: 'websocket' });
      return true;
    } catch (error) {
      if (!this.disposed && epoch === this.epoch && this.state.session) {
        if (this.terminateDisabled(error,'stream') || this.recoverSession(error)) return false;
        this.streamFailures = (this.streamFailures || 0) + 1;
        this.lifecycle('transport_fallback', { from: 'websocket', to: 'http', error_code: error.message });
        this.useHttpFallback();
        const backoff = Math.min(30000, 3000 * (2 ** Math.min(3, this.streamFailures - 1)));
        this.scheduleStreamRetry(epoch, backoff);
      }
      return false;
    } finally {
      if (this.streamStarting === opening) this.streamStarting = null;
    }
  }
  handleStreamFailure(error, epoch) {
    if (this.disposed || epoch !== this.epoch || !this.state.session || !this.stream) return;
    if (this.terminateDisabled(error,'stream') || this.recoverSession(error)) return;
    if (error?.status >= 500) this.pauseCapture(error);
    const stream = this.stream;
    this.stream = null;
    stream.close();
    this.streamFailures = (this.streamFailures || 0) + 1;
    this.useHttpFallback();
    this.lifecycle('transport_fallback', { from: 'websocket', to: 'http', error_code: error?.message || 'desktop_stream_unavailable' });
    if (this.canRecover()) {
      void this.poll(epoch);
      const backoff = Math.min(30000, 3000 * (2 ** Math.min(3, this.streamFailures - 1)));
      this.scheduleStreamRetry(epoch, backoff);
    }
  }
  useHttpFallback() {
    this.update({ transport: 'http' });
  }
  scheduleStreamRetry(epoch = this.epoch, delay = 3000) {
    if (this.streamRetryTimer || this.stream || this.disposed || !this.state.session || !this.canRecover()) return;
    this.streamRetryTimer = setTimeout(async () => {
      this.streamRetryTimer = null;
      if (epoch !== this.epoch || !this.canRecover() || !this.state.session || this.stream || this.streamStarting) return;
      await this.startStream(epoch);
    }, delay);
  }
  stopStream(clearRetry = true) {
    if (clearRetry) { clearTimeout(this.streamRetryTimer); this.streamRetryTimer = null; }
    const stream = this.stream;
    this.stream = null;
    stream?.close();
  }
  operation(operation, value, options) {
    if (this.stream && !options?.keepalive && ['input', 'control'].includes(operation)) {
      return this.stream.operation(operation, value);
    }
    return this.api(operation, value, options);
  }
  async poll(epoch) {
    if (this.disposed || epoch !== this.epoch || !this.state.session || this.stream || this.streamStarting) return;
    if (this.pollPromise) { this.refreshPending = true; return this.pollPromise; }
    const run = this.pollOnce(epoch);
    this.pollPromise = run;
    try { return await run; }
    finally {
      if (this.pollPromise === run) this.pollPromise = null;
      if (this.refreshPending && !this.disposed && this.state.session) {
        this.refreshPending = false;
        clearTimeout(this.pollTimer);
        this.pollTimer = setTimeout(() => this.poll(this.epoch), 0);
      }
    }
  }
  async pollOnce(epoch) {
    if (this.disposed || epoch !== this.epoch || !this.state.session || this.stream || this.streamStarting) return;
    const started = performance.now();
    const requestedProfile = this.refreshProfile;
    const engineRequestId = this.engineRequestId, engine = this.engine;
    const frameAbort = new AbortController();
    this.frameAbort = frameAbort;
    try {
      const r = await this.api('frame', this.pollArgs(requestedProfile), { signal: frameAbort.signal });
      if (this.disposed || epoch !== this.epoch || this.stream) return;
      if (engineRequestId !== this.engineRequestId) { this.refreshPending = true; return; }
      const inputReady = await this.acceptFrame({ ...r, engine, engineRequestId }, epoch, started);
      if (inputReady === null) return;
      const activeInterval = this.refreshProfile === 'economy' && performance.now() < this.interactionUntil ? 500 : this.interval;
      const suggestedDelay = Number(r.meta.next_poll_ms);
      const delay = Math.max(activeInterval, Number.isFinite(suggestedDelay) && suggestedDelay >= 0 ? suggestedDelay : 500);
      const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      const background = hidden || !this.active || !this.foreground;
      this.pollTimer = setTimeout(() => this.poll(epoch), Math.max(background ? 1000 : fastProfile(this.refreshProfile) ? 10 : 50, delay - (performance.now()-started)));
    } catch (e) {
      if (epoch !== this.epoch || this.disposed || this.stream) return;
      if (this.terminateDisabled(e,'frame')) return;
      if (engineRequestId !== this.engineRequestId) { this.refreshPending = true; return; }
      if (engine !== ENGINE_CLASSIC && e.status === 400 && refusedEngineErrors.has(e.message)) {
        const next = engine === ENGINE_GPU_VIDEO && this.engineSupport.turboTiles ? ENGINE_TURBO_TILES : ENGINE_CLASSIC;
        this.acceptEngineNotice({ engine: next, supported: false, engine_request_id: engineRequestId });
        this.refreshPending = true;
        return;
      }
      if (e.message === 'desktop_view_changed') {
        if (epoch !== this.epoch || this.disposed) return;
        this.frameFailures = 0;
        this.update({ meta:null, blob:null, frame:null, receivedAt:0, inputPaused:this.state.inputPaused || !this.controlFailure,
          ...(!this.controlFailure ? { error:'desktop_view_changed', errorDetail:detailFor(e, 'frame') } : {}) });
        this.pollTimer = setTimeout(() => this.poll(epoch), 0);
        return;
      }
      if (this.recoverSession(e)) return;
      if (fastProfile(requestedProfile) && this.refreshProfile === requestedProfile && ['desktop_invalid_fields', 'desktop_invalid_request', 'desktop_invalid_refresh_profile'].includes(e.message)) {
        const unsupported = requestedProfile;
        this.setRefreshProfile('standard');
        this.onProfileUnsupported(unsupported);
        return this.pollOnce(epoch);
      }
      if (e.status === 429) {
        const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        this.pollTimer = setTimeout(() => this.poll(epoch), hidden && this.refreshProfile === 'ultra_smooth' ? 1000 : fastProfile(this.refreshProfile) ? 125 : 500);
        return;
      }
        if (e.status === 423 || e.message === 'desktop_locked') {
          // A locked/secure desktop keeps the last picture on screen and marks
          // it stale; control is released and input paused. Polling continues
          // at a bounded cadence and the first fresh frame after unlock
          // restores the view (and auto-control where enabled).
          this.frameFailures = 0;
          this.controlFailure = false;
          await this.release('desktop_locked');
          if (epoch !== this.epoch || this.disposed) return;
          this.update({ inputPaused: true, error: 'desktop_locked', errorDetail: detailFor(e, 'frame') });
          this.pollTimer = setTimeout(() => this.poll(epoch), 2000);
          return;
      }
      // A refused credential is not a hiccup: say so and stop the loop.
      if (controlStoppingFrameErrors.has(e.message)) {
        await this.release('frame_failed');
        this.update({ errorDetail:detailFor(e, 'frame'), error: e.message });
        return;
      }
      this.frameFailures = (this.frameFailures || 0) + 1;
      if (this.frameFailures === CAPTURE_FAILURE_LIMIT) this.pauseCapture(e);
      const retryDelay = Math.min(5000, 500 * (2 ** Math.min(3, this.frameFailures - 1)));
      this.pollTimer = setTimeout(() => this.poll(epoch), retryDelay);
    } finally {
      if (this.frameAbort === frameAbort) this.frameAbort = null;
    }
  }
  // A resolution preset caps the picture the capture sends. "auto" follows
  // the window, so a small window never pays for pixels it cannot show and a
  // large one asks for the sharpest capture the adapter offers.
  maxSizeOptions() {
    // Only the local capture answers this; a remote binding has its own contract.
    if (!this.local) return {};
    const mode = this.maxSizeMode;
    if (!mode) return {};
    if (mode === "full") return { max_width: 1920, max_height: 1080 };
    if (mode === "hd") return { max_width: 1280, max_height: 720 };
    if (mode === "compact") return { max_width: 960, max_height: 540 };
    // Auto follows the window at its true pixel density: a laptop reports a
    // 1440-wide window but captures 2880 pixels across, and asking for the
    // CSS width alone would hand back a picture half that size and stretch it.
    const density = Math.min(2, Math.max(1, Number(globalThis.devicePixelRatio) || 1));
    const width = Math.round((Number(globalThis.innerWidth) || 1280) * density);
    const height = Math.round((Number(globalThis.innerHeight) || 720) * density);
    return { max_width: Math.min(3840, Math.max(320, width)), max_height: Math.min(2160, Math.max(240, height)) };
  }

  /** Auto follows the window; a resize has to reach the capture, not just the UI. */
  refreshSizeCap() {
    if (this.maxSizeMode === "auto") this.applySizeToView();
  }

  applySizeToView() {
    if (!this.local || this.disposed || !this.state.session) return;
    const ids = this.viewRequest?.ids || this.state.selectedDisplayIds;
    if (ids.length) void this.view(ids);
  }

  setMaxSize(mode) {
    const next = ["auto", "full", "hd", "compact"].includes(mode) ? mode : null;
    if (next === this.maxSizeMode) return;
    this.maxSizeMode = next;
    this.applySizeToView();
  }

  async view(selection, { initial = false } = {}) {
    const session = this.state.session;
    if (!session) return;
    const displays = this.state.meta?.displays || session.displays || [];
    const wanted = Array.isArray(selection) ? selection
      : Array.isArray(selection?.display_ids) ? selection.display_ids
        : selection?.display_id ? [selection.display_id] : [];
    const ids = normalizeDisplaySelection(displays, wanted);
    if (!ids.length) return;
    // A display switch changes the picture, not the session: the lease, the
    // heartbeat and the live transport all keep running.
    const epoch = this.epoch, request = {
      ids, sequence:++this.viewSequence, sessionId:session.session_id,
      acknowledged:false, persist:true, deadline:Infinity,
    };
    this.viewRequest = request;
    clearTimeout(this.pollTimer); this.frameAbort?.abort();
    this.refreshPending = false;
    this.update({ requestedDisplayIds:ids, inputPaused:true, busy:false, viewError:'' });
    const previous = this.viewDispatch || Promise.resolve();
    const current = () => !this.disposed && this.viewRequest === request
      && epoch === this.epoch && this.state.session?.session_id === request.sessionId;
    const dispatch = (async () => {
      await previous.catch(() => {});
      if (!current()) return;
      // Switching displays keeps control: only the picture changes.
      this.update({ inputPaused:true });
      const apply = displayIds => this.api('view', { session_id:request.sessionId,
        options:{...viewOptionsForDisplayIds(displayIds),small:this.small,...this.maxSizeOptions(),
          ...(session.view_sequence_supported === true ? {sequence:request.sequence} : {})} });
      try {
        try { await apply(request.ids); }
        catch (error) {
          if (!current()) return;
          if (!initial || request.ids.length < 2 || !legacyMultiDisplayErrors.has(error.message)) throw error;
          request.ids = [request.ids[0]]; request.persist = false;
          this.update({ requestedDisplayIds:request.ids });
          await apply(request.ids);
        }
        if (!current()) return;
        request.acknowledged = true; request.deadline = performance.now() + 5000;
        this.update({ meta:null,blob:null,frame:null,inputPaused:true });
      } catch (error) {
        if (!current() || this.terminateDisabled(error,'view') || this.recoverSession(error)) return;
        request.acknowledged = true; request.readbackOnly = true; request.deadline = 0;
        this.update({ requestedDisplayIds:[], viewError:error.message,meta:null,blob:null,frame:null,
          errorDetail:detailFor(error,'view'), inputPaused:true });
      }
      if (!this.disposed && epoch === this.epoch && this.state.session?.session_id === request.sessionId) {
        // A failed acknowledgement never proves a rollback. Read the actual
        // view once; no view mutation is repeated automatically. A live socket
        // only holds a cursor for the old view, so re-base the same connection
        // for a keyframe instead of closing it and giving up the lease.
        if (!this.stream?.restart?.()) { void this.poll(epoch); void this.startStream(epoch); }
      }
    })();
    this.viewDispatch = dispatch;
    return dispatch;
  }
  async acquire({ automatic = false } = {}) {
    if (this.state.busy || !this.state.session || this.state.controlling) return;
    const epoch = this.epoch, sid = this.state.session.session_id;
    this.controlFailure = false;
    this.update({ busy: true, error: '', errorDetail:null });
    try {
      const r = await this.operation('control', { session_id: sid, mode: 'acquire' });
      if (epoch !== this.epoch || this.disposed) { await this.api('control', { session_id: sid, mode: 'release', lease_id: r.lease_id }).catch(() => {}); return; }
      this.lease = r.lease_id;
      const lease = this.lease;
      this.queue = createInputQueue(event => this.operation('input', { session_id: sid, lease_id: lease, event }), e => {
        if (epoch !== this.epoch || this.lease !== lease || this.disposed) return false;
        if (this.terminateDisabled(e,'input') || this.recoverSession(e)) return false;
        if (e.message === 'desktop_stale_frame') {
          this.requestFreshFrame();
          return true;
        }
        // A named refusal never reached the target, so the lease is intact and
        // the queue stays open: the draft box explains it and the user retries.
        if (isRefusedInput(e)) return true;
        if (isTransientInput(e)) return true;
        this.controlFailure = true;
        this.update({ errorDetail:{layer:e.layer,retryable:e.retryable === true,...e.failureDetail}, error: e.message }); void this.release('input_failed');
        return false;
      });
      this.update({ controlling: true, inputPaused: this.state.inputPaused || Boolean(this.viewRequest) });
      this.lifecycle('control_acquired', { automatic });
      this.noteInteraction();
      this.heartbeat(epoch, sid, lease);
    } catch (e) { if (epoch === this.epoch) {
      if (this.terminateDisabled(e,'control') || this.recoverSession(e)) return;
      this.controlFailure = true;
      this.update({ errorDetail:{layer:e.layer,retryable:e.retryable === true,...e.failureDetail}, error: e.message });
      // A failed acquisition is never automatically replayed: re-acquiring is
      // not idempotent. The frame loop stays live; the user can take control
      // explicitly, and a foreground resume may try once.
    } }
    finally { if (epoch === this.epoch) this.update({ busy: false }); }
  }
  heartbeat(epoch, sid, lease, delay = 2000) {
    this.heartbeatTimer = setTimeout(async () => {
      if (epoch !== this.epoch || this.lease !== lease || this.disposed) return;
      try {
        const r = await this.operation('control', { session_id: sid, mode: 'heartbeat', lease_id: lease });
        if (!r.controlling) throw new Error('desktop_control_expired');
        if (epoch === this.epoch && this.lease === lease) this.heartbeat(epoch, sid, lease);
      } catch (e) { if (epoch === this.epoch && this.lease === lease) {
        if (this.terminateDisabled(e,'control') || this.recoverSession(e)) return;
        // A single busy, timeout or missed heartbeat is ignored: wait for
        // the next round. Only an explicit session/lease loss gives up
        // control; the input path surfaces that when it matters.
        if (!isControlLost(e)) { this.heartbeat(epoch, sid, lease); return; }
        this.controlFailure = true;
        this.update({ errorDetail:{layer:e.layer,retryable:e.retryable === true,...e.failureDetail}, error: e.message });
        void this.release('control_lost');
        this.requestFreshFrame();
      } }
    }, delay);
  }
  controlIdentity() {
    const sessionId = this.state.session?.session_id || '';
    const lease = this.lease || '';
    if (!sessionId || !lease || !this.state.controlling || this.disposed) return null;
    return { epoch: this.epoch, sessionId, lease };
  }
  _matchesControlIdentity(origin) {
    if (!origin) return false;
    const current = this.controlIdentity();
    return Boolean(current && current.epoch === origin.epoch && current.sessionId === origin.sessionId && current.lease === origin.lease);
  }
  input(event, onSettled, expectedIdentity = null) {
    if (expectedIdentity && !this._matchesControlIdentity(expectedIdentity)) {
      onSettled?.('rejected');
      return false;
    }
    if (!this.state.controlling) return false;
    const release = isReleaseEvent(event);
    if (!release && this.state.inputPaused) {
      // inputPaused blocks new presses, moves, wheel and text at the
      // client boundary. Cleanup events stay available so no mouse
      // button or key is ever left stuck while the picture recovers.
      this.lifecycle('input_blocked', { reason: 'input_paused', kind: event.kind });
      onSettled?.('rejected');
      return false;
    }
    if (!release) this.noteInteraction();
    const item = { ...event, frame_id: this.state.meta?.frame_id, view_revision: this.state.meta?.view_revision };
    if (event.kind === 'move') {
      this.pendingMove?.onSettled?.('rejected');
      this.pendingMove = { event:item, onSettled };
      if (!this.moveTimer) this.moveTimer = setTimeout(() => this.flushMove(), moveThrottleMs(this.refreshProfile));
      return true;
    }
    // Positional down/wheel already moves the native pointer atomically.
    // Only discard a still-pending move to that exact same position.
    if (['down','wheel'].includes(event.kind) && this.pendingMove?.event.x === event.x && this.pendingMove?.event.y === event.y) {
      this.discardMove();
    } else this.flushMove();
    return this.queue ? this.queue.push(item, onSettled) : false;
  }
  takePendingMove() {
    clearTimeout(this.moveTimer); this.moveTimer = null;
    const pending = this.pendingMove;
    this.pendingMove = null;
    return pending;
  }
  discardMove() { this.takePendingMove()?.onSettled?.('rejected'); }
  flushMove() {
    const pending = this.takePendingMove();
    if (pending) this.queue?.push(pending.event, pending.onSettled);
  }
  /** Clipboard transfer is gated exactly like a keystroke: session plus control
   *  lease. Without both there is nothing to authorize, so say so up front. */
  _clipboardScope() {
    const sid = this.state.session?.session_id;
    const lease = this.lease;
    return sid && lease && !this.state.inputPaused ? { session_id: sid, lease_id: lease } : null;
  }
  async sendClipboard({ kind, text = '', imageBase64 = '', mime = '', autoPaste = true } = {}) {
    const scope = this._clipboardScope();
    if (!scope) return { status: 'rejected', reason: 'desktop_clipboard_needs_control' };
    const payload = { ...scope, kind, auto_paste: autoPaste === true };
    if (kind === 'text') payload.text = text;
    else { payload.image_base64 = imageBase64; payload.mime = mime; }
    try { return { status: 'sent', ...(await this.api.clipboardPush(payload)) }; }
    catch (error) { return { status: 'failed', reason: error.message, retryable: error.retryable === true }; }
  }
  async sendClipboardFile(file, { autoPaste = false } = {}) {
    const scope = this._clipboardScope();
    if (!scope) return { status: 'rejected', reason: 'desktop_clipboard_needs_control' };
    try {
      return { status: 'sent', ...(await this.api.clipboardPushFile({ ...scope, name: file.name, blob: file, auto_paste: autoPaste === true })) };
    } catch (error) { return { status: 'failed', reason: error.message, retryable: error.retryable === true }; }
  }
  async pullClipboard() {
    const scope = this._clipboardScope();
    if (!scope) return { status: 'rejected', reason: 'desktop_clipboard_needs_control' };
    try { return { status: 'ok', ...(await this.api.clipboardPull(scope)) }; }
    catch (error) { return { status: 'failed', reason: error.message, retryable: error.retryable === true }; }
  }
  /** Send text with real backpressure: one chunk is confirmed before the next
   *  is queued. Bound to the starting session/lease so reconnects never leak
   *  remaining chunks into a new session. */
  async sendText(text) {
    const chunks = chunkText(text);
    const total = chunks.length;
    if (total === 0) return { status: 'rejected', confirmed: 0, rejected: 0, unknown: 0, total: 0, unsent: text, uncertain: '', refusal: '' };
    const origin = this.controlIdentity();
    if (this._textSending || !origin) {
      return { status: 'rejected', confirmed: 0, rejected: total, unknown: 0, total, unsent: text, uncertain: '', refusal: '' };
    }
    this._textSending = true;
    // A long draft travels as several events, and a segment split before the
    // break holds none of its own. Say on every segment whether the draft it
    // belongs to carries one, so the target refuses the whole draft before its
    // first segment is typed instead of after.
    const draftLineBreak = /[\r\n]/.test(text);
    const outcomes = new Array(total).fill('unknown');
    // A named refusal is the one failure with a definite, explainable cause: the
    // target will not take this text. Keep the code so the draft box can say why.
    let refusal = '';
    try {
      for (let i = 0; i < total; i++) {
        if (!this._matchesControlIdentity(origin)) {
          outcomes[i] = 'rejected';
          break;
        }
        const answer = await this._inputOutcome(draftLineBreak ? { kind: 'text', text: chunks[i], draft_line_break: true } : { kind: 'text', text: chunks[i] }, origin);
        outcomes[i] = answer.outcome;
        if (outcomes[i] !== 'confirmed') {
          if (isRefusedInput(answer.error)) refusal = answer.error.message;
          break;
        }
      }
    } finally {
      this._textSending = false;
    }
    const confirmed = outcomes.filter(o => o === 'confirmed').length;
    const failedOutcome = confirmed < total ? outcomes[confirmed] : null;
    const rejected = outcomes.filter(o => o === 'rejected').length;
    const unknown = total - confirmed - rejected;
    const status = confirmed === total ? 'confirmed' : confirmed > 0 ? 'partial' : rejected > 0 ? 'rejected' : 'unknown';
    // An 'unknown' chunk was already dispatched and may have executed; do not
    // return it in `unsent` where a retry would duplicate it. Preserve only the
    // known unsent remainder.
    const uncertain = failedOutcome === 'unknown' ? chunks[confirmed] : '';
    const unsentStart = failedOutcome === 'unknown' ? confirmed + 1 : confirmed;
    return { status, confirmed, rejected, unknown, total, unsent: chunks.slice(unsentStart).join(''), uncertain, refusal };
  }
  _inputOutcome(event, origin = null) {
    return new Promise(resolve => {
      let settled = false;
      const done = (outcome, error) => { if (settled) return; settled = true; resolve({ outcome, error }); };
      const accepted = this.input(event, done, origin);
      if (!accepted) done('rejected');
    });
  }
  async release(reason = 'released') {
    clearTimeout(this.heartbeatTimer); this.discardMove();
    this.queue?.close(); this.queue = null;
    const lease = this.lease, sid = this.state.session?.session_id;
    this.lease = null; this.update({ controlling: false });
    if (lease && sid) await this.api('control', { session_id: sid, mode: 'release', lease_id: lease }, { keepalive: true }).catch(() => {});
    if (lease) this.lifecycle('control_released', { reason });
  }
  async disconnect({ intentional = true, reason = 'user_disconnect' } = {}) {
    if (intentional) this.connectionWanted = false;
    this.controlFailure = false; this.streamFailures = 0; this.frameFailures = 0; this.viewRequest = null;
    ++this.epoch; clearTimeout(this.pollTimer); clearTimeout(this.discoveryTimer); clearTimeout(this.controlRetryTimer); clearTimeout(this.streamRetryTimer); this.controlRetryTimer = null; this.streamRetryTimer = null; this.frameAbort?.abort();
    this.pollPromise = null; this.streamStarting = null;
    this.refreshPending = false; this.interactionUntil = 0;
    const sid = this.state.session?.session_id;
    const releasing = this.release(reason);
    this.stopStream();
    this.engine = ENGINE_CLASSIC; this.engineNotice = false;
    this.update({ session: null, meta: null, blob: null, frame:null, receivedAt:0, transport:'http', engine: ENGINE_CLASSIC, effectiveEngine:null, hudTransport:null, hud:null, engineNotice: false, gpuFallbackReason: null, selectedDisplayIds:[], requestedDisplayIds:[], viewError:'', inputPaused:false, busy: false, error: '' });
    await releasing;
    if (sid && reason !== 'desktop_session_expired') await this.api('close', { session_id: sid }, { keepalive: true }).catch(() => {});
    if (sid) this.lifecycle('session_closed', { reason, intentional });
  }
  async reconnect() {
    this.discoveryFailures=0; this.connectionWanted = true;
    await this.disconnect({ intentional:false, reason:'manual_reconnect' });
    if (!this.disposed) await this.discover(true);
  }
  dispose() {
    this.connectionWanted = false;
    clearTimeout(this.resizeTimer);
    if (typeof globalThis.removeEventListener === "function") globalThis.removeEventListener("resize", this.onViewportResize);
    void this.disconnect({ intentional:false, reason:'component_disposed' });
    this.disposed = true;
  }
}

/** @deprecated Use RemoteDesktopClient. */
export const DesktopClient = RemoteDesktopClient;
