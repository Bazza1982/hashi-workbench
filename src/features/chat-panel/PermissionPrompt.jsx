import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { requestCommandUI } from '../command-menu/commandMenuClient.js';
import { normalizeCommandMenu } from '../command-menu/commandMenuPolicy.js';
import { CommandMenuRows } from '../command-menu/CommandMenuControls.jsx';
import { PermissionRequestSummary } from './PermissionRequestSummary.jsx';
import { readPendingRequests } from './permissionRequestDiscovery.js';
import { WORKBENCH_THEME_IDS } from '../../themeCatalog.js';
import { telegramHtmlText } from './telegramHtmlPolicy.js';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { startMessagePolling } from '../workbench-runtime/visiblePolling.js';
import { subscribeWorkbenchEvent } from '../workbench-runtime/workbenchEvents.js';
import { refreshModeQuestionPollInterval } from '../workbench-runtime/refreshModePolicy.js';
import { createLatestWinsRunner } from '../workbench-runtime/latestWinsRefresh.js';
import { permissionPromptText } from './permissionPromptText.js';
import './permission-prompt.css';

export default function PermissionPrompt(props) {
  const key = JSON.stringify([props.connectionId, props.connectionScope, props.agentId,
    props.sessionId, props.contextGeneration]);
  return <ScopedPrompt key={key} {...props} />;
}

function ScopedPrompt({ agentId, sessionId, contextGeneration, connectionId, connectionScope,
  locale = 'en', visible, working = false, refreshMode = 'normal', variant = 'standard' }) {
  const ui = permissionPromptText(locale);
  const scope = useMemo(() => ({ connectionId, language: locale, sessionId, contextGeneration }),
    [connectionId, locale, sessionId, contextGeneration]);
  const headers = useMemo(() => ({ 'X-Workbench-Connection-Id': connectionId,
    'X-Workbench-Connection-Scope': fingerprintText(connectionScope || '') }),
  [connectionId, connectionScope]);
  const [requests, setRequests] = useState([]);
  const [activeKey, setActiveKey] = useState('');
  const [notice, setNotice] = useState('');
  const [discoveryFailed, setDiscoveryFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const hadPending = useRef(false);
  const closeReview = useCallback(() => setActiveKey(''), []);
  const refreshDiscovery = useCallback(() => setRefresh(value => value + 1), []);
  const recorded = useCallback(text => {
    hadPending.current = false;
    setNotice(text || ui.done);
    refreshDiscovery();
  }, [refreshDiscovery, ui.done]);

  useEffect(() => {
    if (!visible || !connectionId || !connectionScope || !sessionId
        || !Number.isSafeInteger(contextGeneration) || contextGeneration < 1) return undefined;
    let stopped = false;
    let pending = false;
    let emptyCount = 0, failures = 0;
    let upstreamConnected = false;
    let hubOpen = false;
    const abort = new AbortController();
    // Latest-wins gate: SSE-triggered reads and interval reads may overlap.
    // Only the newest request may apply its result; an older slow response can
    // never overwrite fresher state (e.g. a just-approved request reappearing).
    const { request: read, isLatest } = createLatestWinsRunner(
      () => stopped,
      async (seq) => {
        try {
          const { requests: next, partial } = await readPendingRequests(agentId, sessionId, contextGeneration, headers, abort.signal);
          if (stopped || !isLatest(seq)) return;
          if (!partial) failures = 0;
          pending = next.length > 0;
          emptyCount = pending ? 0 : Math.min(20, emptyCount + 1);
          if (!pending && hadPending.current) setNotice(ui.changed);
          hadPending.current = pending;
          setRequests(next);
          setDiscoveryFailed(partial);
        } catch {
          if (!stopped && isLatest(seq) && !abort.signal.aborted) { failures++; setDiscoveryFailed(true); }
        }
      },
    );
    const unsubscribeEvents = subscribeWorkbenchEvent(
      ['hashi.session_change', 'hashi.sse_state'],
      (event) => {
        let payload = null;
        try { payload = JSON.parse(String(event?.data || '{}')); } catch { return; }
        if (!payload || typeof payload !== 'object') return;
        if (payload.type === 'hashi.sse_state') {
          upstreamConnected = payload.state === 'connected';
          if (payload.resumed) void read();
          return;
        }
        if (payload.type === 'hashi.session_change') {
          upstreamConnected = true;
          const matchesSession = !payload.session_id || payload.session_id === sessionId;
          const matchesAgent = !payload.agent_id || payload.agent_id === String(agentId || '').toLowerCase();
          if (matchesSession && matchesAgent) {
            void read();
          }
        }
      },
      {
        // Browser transport health: only trust the reduced SSE cadence while the
        // EventSource is actually open. On close, fall back to normal polling.
        onOpen: ({ reconnected }) => { hubOpen = true; if (reconnected) void read(); },
        // Transport lost (error/CONNECTING): read once immediately so the card
        // catches up, then schedule with the live (non-SSE) cadence below.
        onClose: () => { hubOpen = false; void read(); },
      },
    );
    const interval = () => failures ? Math.min(30000, 1000 * (2 ** Math.min(failures - 1, 5)))
      // Read live SSE health at scheduling time: during CONNECTING or after a
      // close the interval must fall back to normal polling immediately.
      : refreshModeQuestionPollInterval(refreshMode, { working, pending, emptyCount, sseConnected: upstreamConnected && hubOpen });
    const stop = startMessagePolling(read, interval, { immediate: true, environment: window });
    return () => { stopped = true; abort.abort(); unsubscribeEvents(); stop(); };
  }, [agentId, sessionId, contextGeneration, connectionId, connectionScope, headers, visible,
    working, refreshMode, refresh, ui.changed]);

  if (!visible) return null;
  return <>
    {requests.map(request => {
      const key = request.request_id + ':' + request.revision;
      return <RequestReview key={key} request={request} agentId={agentId} scope={scope} headers={headers}
        ui={ui} locale={locale} variant={variant} open={activeKey === key}
        onOpen={() => setActiveKey(key)} onClose={closeReview}
        discoveryFailed={discoveryFailed} onRefreshDiscovery={refreshDiscovery} onRecorded={recorded} />;
    })}
    {discoveryFailed && requests.length > 0 ? <div className="permission-prompt-status">
      <p role="alert">{ui.unavailable}</p>
      <button type="button" onClick={refreshDiscovery}>{ui.refresh}</button>
    </div> : null}
    {notice ? <p role="status" className="permission-prompt-status">{notice}</p> : null}
  </>;
}

function RequestReview({ request, agentId, scope, headers, ui, locale, variant, open, onOpen,
  onClose, discoveryFailed, onRefreshDiscovery, onRecorded }) {
  const [card, setCard] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const [resolved, setResolved] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [expired, setExpired] = useState(false);
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const dialog = useRef(null);
  const themeAnchor = useRef(null);
  const summary = request.summary?.version === 1 && Array.isArray(request.summary.resources) ? request.summary : null;
  const deadline = Math.min(request.expires_at * 1000, card?.menu.expires_at ?? Infinity);
  const stale = expired || deadline <= Date.now();
  const blocked = busy || failed || resolved || stale;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    const delay = deadline - Date.now();
    setExpired(delay <= 0);
    if (delay <= 0) return undefined;
    const timer = setTimeout(() => setExpired(true), Math.min(delay + 1, 2147483647));
    return () => clearTimeout(timer);
  }, [deadline]);

  const load = useCallback(async signal => {
    setCard(null);
    setNotice('');
    try {
      const result = await requestCommandUI(agentId,
        { op: 'open', command: '/safety prompt ' + request.request_id }, scope, { signal });
      if (!mounted.current || signal.aborted) return;
      const message = result.payload.messages?.find(item => normalizeCommandMenu(item.command_ui)?.rows.length);
      if (!result.ok || !message) throw new Error('unavailable');
      // Revisions are monotonic. Re-read after menu issue to fence changes
      // between discovery and presentation of an opaque server action.
      const { requests: current } = await readPendingRequests(agentId, scope.sessionId, scope.contextGeneration, headers, signal);
      if (!mounted.current || signal.aborted) return;
      if (!current.some(item => item.request_id === request.request_id && item.revision === request.revision)) {
        throw new Error('stale');
      }
      const lines = telegramHtmlText(message.text || '').split('\n');
      const title = lines.shift()?.trim() || ui.title;
      const text = lines.filter(line => !/^[ \t]*[─━]{3,}[ \t]*$/.test(line))
        .join('\n').trim().replace(/\n{3,}/g, '\n\n');
      setCard({ title, text, menu: normalizeCommandMenu(message.command_ui) });
    } catch (error) {
      if (mounted.current && !signal.aborted) {
        setFailed(true);
        setNotice(error.message === 'stale' ? ui.stale : ui.unavailable);
      }
    }
  }, [agentId, request.request_id, request.revision, scope, headers, ui.title, ui.stale, ui.unavailable]);

  useEffect(() => {
    if (!open || failed || resolved) return undefined;
    const abort = new AbortController();
    void load(abort.signal);
    return () => abort.abort();
  }, [open, failed, resolved, load, refresh]);

  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    dialog.current?.focus();
    const key = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!inFlight.current) onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const elements = [...dialog.current?.querySelectorAll('button:not(:disabled), a[href], summary, [tabindex="0"]') || []]
        .filter(element => element.getClientRects().length > 0 || element === document.activeElement);
      if (!elements.length) { event.preventDefault(); return; }
      const first = elements[0], last = elements.at(-1);
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.current)) {
        event.preventDefault(); first.focus();
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      if (previous?.isConnected) previous.focus();
    };
  }, [open, onClose]);

  async function act(button) {
    if (inFlight.current || blocked || !card || button.disabled) return;
    if (deadline <= Date.now()) { setExpired(true); return; }
    inFlight.current = true;
    setBusy(true);
    setNotice('');
    try {
      const result = await requestCommandUI(agentId, { op: 'act', menu_id: card.menu.menu_id,
        revision: card.menu.revision, connection_key: card.menu.connection_key, button_id: button.button_id }, scope);
      if (!mounted.current) return;
      if (!result.ok) throw new Error('decision_unconfirmed');
      const text = (result.payload.messages || []).map(item => telegramHtmlText(item.text || '')).join('\n');
      setResolved(true);
      onClose();
      onRecorded(text);
    } catch {
      if (mounted.current) { setFailed(true); setNotice(ui.failed); }
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const rows = card?.menu.rows.map(row => row.map(button => {
    if (!button.url) return button;
    const url = new URL(button.url);
    if (!url.pathname.startsWith('/api/auth/permission-approval/')) return button;
    const owner = themeAnchor.current?.closest('.simple-mode, .app');
    const theme = WORKBENCH_THEME_IDS.find(id => owner?.classList.contains('theme-' + id)
      || owner?.classList.contains('simple-theme-' + id));
    if (!theme) return button;
    url.searchParams.set('theme', theme);
    url.searchParams.set('mode', owner.classList.contains('simple-mode') ? 'simple' : 'chat');
    return { ...button, url: url.href };
  }));

  return <>
    <span hidden ref={themeAnchor} />
    {!resolved ? <aside className="permission-prompt-card" aria-label={ui.waiting}>
      <div className="permission-prompt-card-heading"><span aria-hidden="true">◇</span>
        <strong>{ui.waiting}</strong><span>{agentId}</span></div>
      <PermissionRequestSummary summary={summary} ui={ui} compact />
      <button type="button" className="permission-prompt-waiting" data-ui-variant="secondary"
        aria-haspopup="dialog" aria-expanded={open}
        onClick={() => { if (!failed) setCard(null); onOpen(); }}>{ui.review}</button>
    </aside> : null}
    {open ? createPortal(<div className={'permission-prompt-backdrop permission-prompt-backdrop--' + (variant === 'simple' ? 'simple' : 'chat')}>
      <section ref={dialog} className="permission-prompt" role="dialog" aria-modal="true"
        aria-label={ui.title} tabIndex={-1} aria-busy={busy}>
        <header className="permission-prompt-header"><div>
          <p className="permission-prompt-eyebrow">{agentId}</p><h2>{ui.title}</h2>
        </div><button type="button" data-ui-variant="quiet" aria-label={ui.later}
          disabled={busy} onClick={onClose}>×</button></header>
        <div className="permission-prompt-body">
          <PermissionRequestSummary summary={summary} ui={ui} />
          {!summary ? <p className="permission-legacy-text">{card?.text || (failed ? '' : ui.loading)}</p> : null}
          <p className="permission-security-note">{ui.security}</p>
          <details className="permission-identifiers"><summary>{ui.requestDetails}</summary>
            <code>{request.request_id} · {request.revision}</code>
            <time dateTime={new Date(request.expires_at * 1000).toISOString()}>
              {ui.expires} {new Date(request.expires_at * 1000).toLocaleString(locale)}
            </time>
          </details>
        </div>
        <footer className="permission-prompt-footer">
          {!card && !failed && !discoveryFailed ? <p role="status">{ui.loading}</p> : null}
          {card ? <CommandMenuRows rows={rows} blocked={blocked}
            disabledLabel={ui.stale} onAction={button => void act(button)} /> : null}
          {notice ? <p role={failed ? 'alert' : 'status'}>{notice}</p> : null}
          {discoveryFailed ? <p role="alert">{ui.unavailable}</p> : null}
          {stale ? <p role="status">{ui.stale}</p> : null}
          {failed || stale || discoveryFailed ? <button type="button" className="permission-prompt-refresh" disabled={busy}
            onClick={() => { setFailed(false); setCard(null); setRefresh(value => value + 1); onRefreshDiscovery(); }}>
            {ui.refresh}</button> : null}
          <button type="button" className="permission-prompt-later" data-ui-variant="quiet" disabled={busy}
            onClick={onClose}>{busy ? ui.sending : ui.later}</button>
        </footer>
      </section>
    </div>, themeAnchor.current?.closest('.simple-mode, .app') || document.body) : null}
  </>;
}
