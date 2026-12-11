import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { HOST_RUNTIME_SOURCE } from './blackboardHostRuntime.js';
import { createBlackboardClient } from './blackboardClient.js';
import {
  BLACKBOARD_EGRESS_HOST_REQUIRED,
  buildSrcDoc,
  createStateCoalescer,
  libraryPlan,
  narrationSegments,
  parseBridgeMessage,
  sandboxEgressPolicy,
} from './blackboardPolicy.js';
import { formatBlackboardText, getBlackboardText } from './blackboardText.js';

const NARRATION_DWELL_MIN_MS = 2500;
const NARRATION_DWELL_PER_CHAR_MS = 90;
const NARRATION_DWELL_MAX_MS = 9000;

function dwellFor(segment) {
  const length = String(segment && segment.text ? segment.text : '').length;
  return Math.min(NARRATION_DWELL_MAX_MS, Math.max(NARRATION_DWELL_MIN_MS, length * NARRATION_DWELL_PER_CHAR_MS));
}

/**
 * Blackboard mode: a peer of Chat and Canvas that renders an Agent-authored
 * document in an opaque-origin sandbox and talks to it only through the
 * validated bridge. Nothing here imports Chat or Canvas code.
 */
const CAPTURE_POLL_MS = 1500;

export default function BlackboardMode({
  instance = '',
  blackboardId = '',
  language = 'en',
  onExit = null,
  client = null,
}) {
  const text = useMemo(() => getBlackboardText(language), [language]);
  const api = useMemo(() => client || createBlackboardClient(), [client]);

  // A refusal belongs to the board that asked for it: while the reader moves
  // to another board this keeps a late receipt off the new document.
  const docKey = `${instance}|${blackboardId}`;
  // The same key, read live: an erase that finishes after the reader moved
  // to another board must not pull them back to the list.
  const docKeyRef = useRef(docKey);
  docKeyRef.current = docKey;

  const [status, setStatus] = useState('loading');
  const [doc, setDoc] = useState(null);
  const [error, setError] = useState(null);
  const [warnings, setWarnings] = useState([]);
  const [srcDoc, setSrcDoc] = useState('');
  const [history, setHistory] = useState(null);
  const [historyError, setHistoryError] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [captionsVisible, setCaptionsVisible] = useState(true);
  const [voice, setVoice] = useState({ index: -1, playing: false, muted: false, degraded: false });
  const [lastEvent, setLastEvent] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [frameKey, setFrameKey] = useState(0);
  const [speakCaption, setSpeakCaption] = useState('');
  const [egressMode, setEgressMode] = useState('');

  const iframeRef = useRef(null);
  const frameLoaded = useRef(false);
  const audioRef = useRef(null);
  const voiceToken = useRef(0);
  const coalescerRef = useRef(null);
  const dwellRef = useRef(null);
  const voiceRef = useRef(voice);
  voiceRef.current = voice;

  // Leaving the mode unmounts this component; a late reply from an action
  // started here must not steer the page any more.
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const fail = useCallback((code, message) => {
    setStatus('error');
    setError({ code, message });
  }, []);

  const deleteBoard = useCallback(async (item) => {
    if (!item || !item.blackboardId) return;
    try {
      await api.remove(item.blackboardId, { instance: item.instance || instance });
      setHistoryError(false);
      setHistory((current) => (current || []).filter((entry) => entry.blackboardId !== item.blackboardId));
    } catch {
      setHistoryError(true);
    }
  }, [api, instance]);

  const eraseBoard = useCallback(async () => {
    if (!blackboardId) return;
    const ask = typeof globalThis.confirm === 'function' ? globalThis.confirm(text.eraseConfirm) : true;
    if (!ask) return;
    const startedFor = docKeyRef.current;
    try {
      await api.remove(blackboardId, { instance });
      if (aliveRef.current && docKeyRef.current === startedFor) globalThis.location.assign('/blackboard');
    } catch (error) {
      setActionError({ key: docKey, message: (error && error.message) || text.eraseFailed });
    }
  }, [api, blackboardId, docKey, instance, text.eraseConfirm, text.eraseFailed]);

  // Load the document, then the library sources it asked for. Libraries live in
  // the static directory and are inlined; a missing one is reported, never faked.
  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    setError(null);
    setWarnings([]);
    setSrcDoc('');
    setDoc(null);
    setActionError(null);
    setHistoryError(false);

    (async () => {
      if (!blackboardId) {
        try {
          const recent = await api.list();
          if (cancelled) return;
          setHistory(recent);
          setHistoryError(false);
          setStatus('idle');
        } catch {
          if (cancelled) return;
          setHistory([]);
          setHistoryError(true);
          setStatus('idle');
        }
        return;
      }
      // A document only runs where its egress is contained: a desktop host
      // refuses the requests before they leave, a plain browser refuses them
      // with the document's own CSP and puts the frame back if it navigates
      // away. A desktop host *without* its guard still refuses to render.
      const host = typeof globalThis === 'undefined' ? null : globalThis.hashiDesktop;
      const hostState = host && typeof host.getState === 'function'
        ? await host.getState().catch(() => null)
        : null;
      if (cancelled) return;
      const egress = sandboxEgressPolicy({ present: Boolean(host), state: hostState });
      if (!egress.enforced) {
        // Nothing an Agent wrote runs here: this page cannot refuse the requests
        // it would make. The board still has words (its title and the last state
        // HASHI holds), and those are shown as text instead of as a document.
        if (egress.reason === BLACKBOARD_EGRESS_HOST_REQUIRED) {
          // Only the browser case is worth a read: a broken desktop install is
          // told to reload, and nothing of the board is fetched for it.
          try {
            const seen = await api.read(blackboardId, { instance });
            if (cancelled) return;
            setDoc(seen);
          } catch {
            /* the refusal is the message; the read is only a courtesy */
          }
        }
        if (cancelled) return;
        setError({ code: egress.reason, message: '' });
        setStatus('readonly');
        return;
      }
      setEgressMode(egress.mode);
      try {
        const loaded = await api.read(blackboardId, { instance });
        if (cancelled) return;
        const manifest = await api.libraries().catch(() => ({ libraries: [] }));
        const plan = libraryPlan(loaded.libraries, manifest);
        if (cancelled) return;
        // Libraries the manifest does not carry *and* those whose source failed
        // to load are both reported; neither is silently skipped.
        const unavailable = [...plan.unavailable];
        const inlined = [];
        for (const entry of plan.load) {
          const source = await api.librarySource(entry.url).catch(() => null);
          if (cancelled) return;
          if (typeof source !== 'string' || !source) {
            // A library whose script will not load is reported and skipped; the
            // others still inline, so one bad file cannot take the board down.
            unavailable.push(entry.name);
            continue;
          }
          // A stylesheet belongs to the library (KaTeX ships one) and the frame
          // has no network: it must arrive with the script or not at all.
          const cssSource = entry.cssUrl
            ? await api.librarySource(entry.cssUrl).catch(() => null)
            : '';
          if (cancelled) return;
          inlined.push({
            ...entry,
            source,
            cssSource: typeof cssSource === 'string' ? cssSource : '',
          });
        }
        const document = buildSrcDoc({
          html: loaded.html,
          blackboardId: loaded.blackboardId,
          hostRuntime: HOST_RUNTIME_SOURCE,
          libraries: inlined,
          title: loaded.title,
        });
        if (cancelled) return;
        // Binding: a deep link names the instance it was opened on. A board that
        // belongs to another instance is refused instead of rendered under the
        // wrong name.
        // HASHI publishes its id in its own casing; the deep link may use
        // another, so the binding compares the two the same way the proxy does.
        const owner = String(loaded.instance || '').trim().toLowerCase();
        const named = String(instance || '').trim().toLowerCase();
        if (named && owner && owner !== named) {
          fail('blackboard_instance_mismatch', `Blackboard ${loaded.blackboardId} belongs to ${loaded.instance}, not ${instance}.`);
          return;
        }
        setDoc(loaded);
        setWarnings(unavailable.map((name) => ({ kind: 'library', name })));
        setSrcDoc(document);
        setStatus('ready');
      } catch (loadError) {
        if (cancelled) return;
        fail(loadError && loadError.code ? loadError.code : 'blackboard_invalid', loadError && loadError.message);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [api, blackboardId, attempt, fail]);

  // State reports are throttled and coalesced; the newest snapshot wins.
  useEffect(() => {
    const coalescer = createStateCoalescer({
      intervalMs: 2000,
      onSend: (state, events) => {
        api.postState(blackboardId, { state, events }, { instance }).catch(() => {
          setWarnings((current) => (
            current.some((entry) => entry.kind === 'state')
              ? current
              : [...current, { kind: 'state' }]
          ));
        });
      },
    });
    coalescerRef.current = coalescer;
    return () => {
      coalescer.flush();
      coalescerRef.current = null;
    };
  }, [api, blackboardId, instance]);

  // A clip inherits the mute toggle the moment it exists. Applying the toggle only
  // when the reader presses it leaves a mute chosen before the first beat
  // unapplied, and that first beat is audible.
  const makeClip = useCallback(() => {
    const clip = new Audio();
    clip.muted = voiceRef.current.muted === true;
    return clip;
  }, []);

  // Ad-hoc speech from the document: synthesize what it asked for, play it, and
  // keep the words as a caption. A failed synthesis never blocks the page.
  const speakText = useCallback(async (raw) => {
    const spoken = String(raw === undefined || raw === null ? '' : raw).slice(0, 2000).trim();
    if (!spoken) return;
    setSpeakCaption(spoken);
    try {
      const result = await api.synthesize(blackboardId, { text: spoken, language, instance });
      if (!result || !result.ok) return;
      let audio = audioRef.current;
      if (!audio && typeof Audio === 'function') audio = makeClip();
      if (!audio) return;
      audioRef.current = audio;
      if (result.url) audio.src = result.url;
      else if (result.audioBase64) audio.src = `data:audio/wav;base64,${result.audioBase64}`;
      else return;
      audio.play().catch(() => {});
    } catch (error) {
      /* the caption still carries the words */
    }
  }, [api, blackboardId, instance, language]);

  // Bridge: only messages from *this* frame and *this* document are considered.
  useEffect(() => {
    if (status !== 'ready') return undefined;
    const onMessage = (event) => {
      const frame = iframeRef.current;
      if (!frame || !frame.contentWindow || event.source !== frame.contentWindow) return;
      const message = parseBridgeMessage(event.data, { blackboardId });
      if (!message) return;
      if (message.kind === 'state') {
        const snapshot = message.payload && message.payload.state !== undefined
          ? message.payload.state
          : message.payload;
        if (snapshot !== null && snapshot !== undefined) coalescerRef.current?.offer(snapshot);
        return;
      }
      if (message.kind === 'event') {
        const payload = message.payload || {};
        const label = payload.label ? String(payload.label) : (payload.type ? String(payload.type) : '');
        setLastEvent(label.slice(0, 80));
        if (payload.type === 'navigation-blocked') {
          setWarnings((current) => (current.some((entry) => entry.kind === 'navigation')
            ? current
            : [...current, { kind: 'navigation' }]));
        } else if (label && label !== 'close') {
          // A named event schedules its own report: a board that only emits —
          // never calls setState — still reaches HASHI. It stays data-only.
          coalescerRef.current?.offerEvent({
            type: label.slice(0, 64),
            data: payload && payload.data !== undefined ? payload.data : null,
            at: new Date().toISOString(),
          });
        }
        return;
      }
      if (message.kind === 'narration') {
        const payload = message.payload || {};
        if (payload.action === 'speak') void speakText(payload.text);
        return;
      }
      if (message.kind === 'capture') {
        // The frame is the only party that can read its own pixels, so the
        // picture arrives here and is handed to HASHI as-is. A board that could
        // not be captured sends `null` with the reason: the Agent is told there
        // is no picture instead of receiving a stale one.
        const payload = message.payload || {};
        void api
          .postScreenshot(blackboardId, {
            // A picture the page took because it was *asked* answers that ask.
            requestId: String(payload.request_id || ''),
            screenshot: typeof payload.screenshot === 'string' ? payload.screenshot : null,
            reason: String(payload.reason || ''),
            instance,
          })
          .catch(() => null);
        return;
      }
      if (message.kind === 'ready') {
        // The board's stored state lives with HASHI; hand it to the runtime once
        // the document says it is listening.
        frame.contentWindow.postMessage({
          channel: 'workbench.blackboard',
          blackboard_id: blackboardId,
          direction: 'to-page',
          kind: 'hydrate',
          payload: { state: (doc && doc.state) || {}, events: (doc && doc.recentEvents) || [] },
        }, '*');
        return;
      }
      if (message.kind === 'error') {
        const detail = message.payload && message.payload.message ? String(message.payload.message) : '';
        setWarnings((current) => [...current, { kind: 'bridge', message: detail }]);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [status, blackboardId, doc, speakText]);

  const segments = useMemo(() => narrationSegments(doc && doc.narration), [doc]);

  // Containment: Chromium has no `navigate-to`, so a direct `location`
  // assignment cannot be refused before it starts. Any load past the injected
  // document means the frame left it: put the document straight back and say so.
  const onFrameLoad = useCallback(() => {
    if (!frameLoaded.current) {
      frameLoaded.current = true;
      return;
    }
    setWarnings((current) => (current.some((entry) => entry.kind === 'navigation')
      ? current
      : [...current, { kind: 'navigation' }]));
    frameLoaded.current = false;
    setFrameKey((value) => value + 1);
  }, []);

  const tellPage = useCallback((kind, payload) => {
    const frame = iframeRef.current;
    if (!frame || !frame.contentWindow) return;
    frame.contentWindow.postMessage(
      { channel: 'workbench.blackboard', blackboard_id: blackboardId, direction: 'to-page', kind, payload },
      '*',
    );
  }, [blackboardId]);

  const stopVoice = useCallback(() => {
    // Bumping the token abandons any clip still being synthesised for an older
    // beat, so a pause cannot be followed by that beat starting on its own.
    voiceToken.current += 1;
    if (dwellRef.current) {
      clearTimeout(dwellRef.current);
      dwellRef.current = null;
    }
    const audio = audioRef.current;
    if (audio) {
      try {
        audio.pause();
        audio.src = '';
      } catch {
        /* the element may already be detached */
      }
    }
    setVoice((current) => ({ ...current, playing: false }));
  }, []);

  // One synthesis per segment, shared with the prefetch below: asking for the
  // next sentence while this one plays costs nothing extra when it is played.
  // A cached answer is only reused while the text still matches, so a document
  // that changes between loads never plays the previous narration.
  const synthCache = useRef(new Map());
  const synthesizeOnce = useCallback((index, text) => {
    const cache = synthCache.current;
    const hit = cache.get(index);
    if (hit && hit.text === text) return hit.promise;
    const promise = api
      .synthesize(blackboardId, { text, language, instance })
      .catch(() => ({ ok: false, degraded: true, reason: 'tts_failed' }));
    cache.set(index, { text, promise });
    return promise;
  }, [api, blackboardId, language, instance]);
  const prefetchSegment = useCallback((index) => {
    const segment = segments[index];
    if (!segment) return;
    void synthesizeOnce(index, segment.text);
  }, [segments, synthesizeOnce]);

  const playSegment = useCallback(async (index) => {
    const segment = segments[index];
    if (!segment) return;
    // stopVoice() bumps the token, so a clip still being synthesised for an
    // earlier beat is abandoned: pausing while HASHI is thinking must not start
    // talking a few seconds later.
    stopVoice();
    const token = voiceToken.current;
    setVoice((current) => ({ ...current, index, playing: true }));

    // The next sentence starts being made now, while this one plays: the beat
    // between segments is whatever the clip needs, not a synthesis wait.
    prefetchSegment(index + 1);

    let audio = audioRef.current;
    if (!audio && typeof Audio === 'function') {
      audio = makeClip();
      audioRef.current = audio;
    }

    // The document is told a beat has begun when that beat really begins — when
    // its first sound is audible — not when the request goes out.
    const beginBeat = () => tellPage('narration', {
      action: 'segment',
      index,
      total: segments.length,
      text: segment.text,
      caption: segment.caption,
    });

    const advance = () => {
      if (voiceToken.current !== token) return;
      const next = index + 1;
      if (next < segments.length) {
        void playSegment(next);
      } else {
        setVoice((current) => ({ ...current, playing: false }));
      }
    };

    if (audio) {
      try {
        const answer = await synthesizeOnce(index, segment.text);
        // Paused (or skipped) while HASHI was still making this clip.
        if (voiceToken.current !== token) return;
        if (answer && answer.ok && (answer.url || answer.audioBase64)) {
          audio.src = answer.url || `data:audio/wav;base64,${answer.audioBase64}`;
          audio.onended = () => {
            if (voiceToken.current !== token) return;
            tellPage('narration', {
              action: 'segment-end',
              index,
              total: segments.length,
              durationMs: Number.isFinite(audio.duration) && audio.duration > 0
                ? Math.round(audio.duration * 1000)
                : 0,
            });
            advance();
          };
          await audio.play();
          // A pause that landed while the clip was starting silences it; the
          // beat never begins, so the document does not animate over silence.
          if (voiceToken.current !== token) {
            try { audio.pause(); } catch { /* ignore */ }
            return;
          }
          setVoice((current) => ({ ...current, degraded: false }));
          beginBeat();
          return;
        }
      } catch {
        // A refusal caused by our own pause (or by a replaced clip) is not an
        // autoplay refusal. Falling through here made a pause arrive as a beat.
        if (voiceToken.current !== token) return;
        /* fall through to the caption-only path */
      }
    }

    // Degraded: keep the same beat with captions, never block the page.
    setVoice((current) => ({ ...current, degraded: true }));
    beginBeat();
    dwellRef.current = setTimeout(advance, dwellFor(segment));
  }, [api, blackboardId, language, segments, stopVoice, tellPage]);

  // On-demand capture: an Agent watching this board can ask for one picture of
  // it. The page showing the board is the only party that can read its pixels,
  // so it asks the server what is waiting and answers with the picture, which
  // the server hands back to whoever asked (board_not_open if nobody claimed).
  useEffect(() => {
    if (status !== 'ready') return undefined;
    let cancelled = false;
    const tick = async () => {
      const claim = await api.claimCaptureRequest(blackboardId, { instance }).catch(() => null);
      if (cancelled || !claim || !claim.request_id) return;
      tellPage('capture-request', { request_id: claim.request_id });
    };
    const timer = setInterval(tick, CAPTURE_POLL_MS);
    void tick();
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [api, blackboardId, instance, status, tellPage]);
  useEffect(() => () => {
    if (dwellRef.current) clearTimeout(dwellRef.current);
    const audio = audioRef.current;
    if (audio) {
      try {
        audio.pause();
        audio.src = '';
      } catch {
        /* ignore */
      }
    }
  }, []);

  const togglePlay = useCallback(() => {
    if (voice.playing) {
      stopVoice();
      tellPage('narration', { action: 'pause' });
      return;
    }
    const resume = voice.index >= 0 ? voice.index : 0;
    void playSegment(resume);
  }, [playSegment, stopVoice, tellPage, voice.index, voice.playing]);

  const replay = useCallback(() => {
    if (!segments.length) return;
    void playSegment(0);
  }, [playSegment, segments.length]);

  const toggleMute = useCallback(() => {
    setVoice((current) => {
      const muted = !current.muted;
      if (audioRef.current) audioRef.current.muted = muted;
      return { ...current, muted };
    });
  }, []);

  const caption = voice.index >= 0 && segments[voice.index] ? segments[voice.index].caption : '';
  const libraryWarning = warnings.filter((entry) => entry.kind === 'library');
  const bridgeWarning = warnings.filter((entry) => entry.kind === 'bridge');
  const stateWarning = warnings.some((entry) => entry.kind === 'state');

  const openHref = instance && blackboardId ? `/blackboard/${encodeURIComponent(instance)}/${encodeURIComponent(blackboardId)}` : '';

  return (
    <main
      className="blackboard-mode"
      data-blackboard-mode="true"
      data-blackboard-status={status}
      data-blackboard-warnings={warnings.map((entry) => entry.kind).join(',')}
    >
      <header className="blackboard-bar">
        <button type="button" className="blackboard-back" data-ui-variant="quiet" onClick={onExit}>
          ‹ {text.back}
        </button>
        <div className="blackboard-heading">
          <h1>{doc && doc.title ? doc.title : text.title}</h1>
          <p className="blackboard-meta">
            {status === 'error' && instance ? (
              <span data-blackboard-instance="true">{text.instanceLabel}: {instance}</span>
            ) : null}
            {doc && doc.agent ? <span>{text.agentLabel}: {doc.agent}</span> : null}
            {doc && doc.updatedAt ? <span>{text.updatedLabel}: {doc.updatedAt}</span> : null}
          </p>
        </div>
        <div className="blackboard-actions">
          {openHref ? (
            <a className="blackboard-open" href={openHref} target="_blank" rel="noreferrer">{text.openExternally}</a>
          ) : null}
          {doc ? (
            <button
              type="button"
              className="blackboard-reload"
              data-ui-variant="quiet"
              aria-label={text.reload}
              title={text.reload}
              onClick={() => setAttempt((value) => value + 1)}
            >
              ↻
            </button>
          ) : null}
        </div>
      </header>

      {libraryWarning.length ? (
        <p className="blackboard-note" data-blackboard-warning="library">
          {formatBlackboardText(text.libraryUnavailable, { names: libraryWarning.map((entry) => entry.name).join(', ') })}
        </p>
      ) : null}
      {bridgeWarning.length ? (
        <p className="blackboard-note blackboard-note-error" data-blackboard-warning="bridge">
          {formatBlackboardText(text.bridgeError, { message: bridgeWarning[bridgeWarning.length - 1].message || '' })}
        </p>
      ) : null}
      {stateWarning ? <p className="blackboard-note" data-blackboard-warning="state">state</p> : null}
      {actionError && actionError.key === docKey ? (
        <p className="blackboard-note" data-blackboard-action-error="erase">{actionError.message}</p>
      ) : null}

      <div className="blackboard-stage">
        {status === 'ready' && doc && doc.html && blackboardId ? (
          <div className="blackboard-erase">
            <button type="button" data-blackboard-action="erase" onClick={() => { void eraseBoard(); }}>
              {text.erase}
            </button>
          </div>
        ) : null}
        {status === 'ready' && !(doc && doc.html) ? (
          <div className="blackboard-welcome" data-blackboard-welcome="true">
            <span className="blackboard-welcome-chalk" aria-hidden="true" />
            <h2>{text.welcomeTitle}</h2>
            <p>{text.welcomeBody}</p>
          </div>
        ) : null}
        {status === 'loading' ? (
          <p className="blackboard-interim" data-blackboard-interim="loading">{text.loading}</p>
        ) : null}
        {status === 'error' ? (
          <div className="blackboard-failure" data-blackboard-interim="error">
            <h2>{error && error.code === 'blackboard_egress_unenforced' ? text.egressTitle : text.errorTitle}</h2>
            <p>{error && error.code === 'blackboard_not_found'
              ? text.notFound
              : error && error.code === 'blackboard_egress_unenforced' ? text.egressBody : text.errorBody}</p>
            <div className="blackboard-fallback-actions">
              {error && error.code === 'blackboard_egress_unenforced' ? null : (
                <button type="button" onClick={() => setAttempt((value) => value + 1)}>{text.reload}</button>
              )}
              {onExit ? <button type="button" data-ui-variant="quiet" onClick={onExit}>{text.back}</button> : null}
            </div>
          </div>
        ) : null}
        {status === 'readonly' ? (
          <div className="blackboard-failure" data-blackboard-interim="readonly">
            <h2>{text.egressTitle}</h2>
            <p>{error && error.code === 'blackboard_host_required' ? text.egressBody : text.egressBrokenBody}</p>
            {doc && doc.state && Object.keys(doc.state).length ? (
              <pre className="blackboard-readonly" data-blackboard-readonly="true">
                {JSON.stringify(doc.state, null, 2)}
              </pre>
            ) : null}
            <div className="blackboard-fallback-actions">
              {onExit ? <button type="button" data-ui-variant="quiet" onClick={onExit}>{text.back}</button> : null}
            </div>
          </div>
        ) : null}
        {status === 'idle' ? (
          history !== null && !historyError && history.length === 0 ? (
            <div className="blackboard-welcome" data-blackboard-welcome="true">
              <span className="blackboard-welcome-chalk" aria-hidden="true" />
              <h2>{text.welcomeTitle}</h2>
              <p>{text.welcomeBody}</p>
            </div>
          ) : (
            <div className="blackboard-history" data-blackboard-history="true">
              <h2>{text.history}</h2>
              {historyError && history && history.length ? (
                <p className="blackboard-note" data-blackboard-history-error="true">{text.historyFailed}</p>
              ) : null}
              {history && history.length ? (
                <ul>
                  {history.map((item) => (
                    <li key={item.blackboardId}>
                      <a href={`/blackboard/${encodeURIComponent(item.instance || instance)}/${encodeURIComponent(item.blackboardId)}`}>
                        {item.title || item.blackboardId}
                      </a>
                      {item.updatedAt ? (
                        <span className="blackboard-meta">
                          {Number.isNaN(Date.parse(item.updatedAt)) ? item.updatedAt : new Date(item.updatedAt).toLocaleString()}
                        </span>
                      ) : null}
                      <button
                        type="button"
                        className="blackboard-history-delete"
                        data-ui-variant="quiet"
                        data-blackboard-action="delete-board"
                        aria-label={text.deleteBoard}
                        title={text.deleteBoard}
                        onClick={() => { void deleteBoard(item); }}
                      >
                        {'\u00d7'}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p data-blackboard-history-state={historyError ? 'failed' : history === null ? 'loading' : 'empty'}>
                  {historyError ? text.historyFailed : history === null ? text.loading : text.emptyHistory}
                </p>
              )}
              <p className="blackboard-meta">{text.missingEntry}</p>
            </div>
          )
        ) : null}
        {srcDoc ? (
          <iframe
            ref={iframeRef}
            className="blackboard-frame"
            data-blackboard-frame="true"
            // Which layer keeps this frame away from the network: a desktop host
            // refuses the requests, a plain browser runs it on its own CSP.
            data-sandbox-mode={egressMode || undefined}
            title={doc && doc.title ? doc.title : text.title}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            key={frameKey}
            srcDoc={srcDoc}
            onLoad={onFrameLoad}
          />
        ) : null}
      </div>

      {segments.length ? (
        <footer className="blackboard-narration" data-blackboard-narration="true">
          <div className="blackboard-narration-controls">
            <button type="button" onClick={togglePlay} data-blackboard-action="play">
              {voice.playing ? text.pause : text.play}
            </button>
            <button type="button" data-ui-variant="quiet" onClick={replay} data-blackboard-action="replay">
              {text.replay}
            </button>
            <button type="button" data-ui-variant="quiet" onClick={toggleMute} data-blackboard-action="mute">
              {voice.muted ? text.unmute : text.mute}
            </button>
            <button
              type="button"
              data-ui-variant="quiet"
              onClick={() => setCaptionsVisible((value) => !value)}
              data-blackboard-action="captions"
            >
              {captionsVisible ? text.captionsOff : text.captionsOn}
            </button>
            {voice.degraded ? <span className="blackboard-degraded">{text.voiceUnavailable}</span> : null}
          </div>
          {captionsVisible && (caption || speakCaption) ? (
            <p className="blackboard-caption" data-blackboard-caption="true" aria-live="polite">{caption || speakCaption}</p>
          ) : null}
          {lastEvent ? <span className="blackboard-last-event" data-blackboard-last-event>{lastEvent}</span> : null}
        </footer>
      ) : null}
    </main>
  );
}
