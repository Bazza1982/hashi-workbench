import { useEffect, useMemo, useRef, useState } from 'react';
import { createBrowserUuid } from '../../browserId.js';
import { startMessagePolling } from '../workbench-runtime/visiblePolling.js';
import { subscribeWorkbenchEvent } from '../workbench-runtime/workbenchEvents.js';
import { refreshModeQuestionPollInterval } from '../workbench-runtime/refreshModePolicy.js';
import { createLatestWinsRunner } from '../workbench-runtime/latestWinsRefresh.js';
import { retainEqualJson } from '../workbench-runtime/stableValuePolicy.js';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { runQuestionText } from './runQuestionText.js';
import './run-questions.css';

export function questionMatchesScope(question, scope) {
  return question?.agent_id === scope.agentId && question.session_id === scope.sessionId
    && question.context_generation === scope.contextGeneration;
}

function Question({ question, scope, headers, ui, refresh }) {
  const [option, setOption] = useState(null);
  const [text, setText] = useState('');
  const [status, setStatus] = useState('idle');
  const attempt = useRef(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const saved = ['answered', 'consumed'].includes(question.state) || status === 'saved';
  const locked = Boolean(attempt.current) || saved || question.state !== 'pending';
  const submit = async event => {
    event.preventDefault();
    if (status === 'sending' || saved || question.state !== 'pending') return;
    attempt.current ||= { option_id: option, text: text.trim(), idempotency_key: createBrowserUuid() };
    setStatus('sending');
    try {
      const response = await fetch(`/api/run-questions/${encodeURIComponent(scope.sessionId)}`
        + `/${encodeURIComponent(question.question_id)}/answer`, { method: 'POST', headers,
        body: JSON.stringify(attempt.current) });
      const result = await response.json();
      if (!mounted.current) return;
      if (response.ok && result.ok === true && questionMatchesScope(result.question, scope)
          && ['answered', 'consumed'].includes(result.question.state)) {
        setStatus('saved'); refresh();
      } else if (response.status >= 400 && response.status < 500) {
        setStatus('failed'); attempt.current = null; refresh();
      } else setStatus('unknown');
    } catch { if (mounted.current) setStatus('unknown'); }
  };
  return <form className="run-question-card" onSubmit={submit} aria-label={ui.title}>
    <strong>{ui.title}</strong><p>{question.question}</p>
    <fieldset disabled={locked || status === 'sending'}>
      {(question.options || []).map(choice => <label key={choice.id} className="run-question-choice">
        <input type="radio" name={question.question_id} value={choice.id} checked={option === choice.id}
          onChange={() => setOption(choice.id)} />
        <span>{choice.label}{choice.description ? <small>{choice.description}</small> : null}</span>
      </label>)}
      {question.allow_free_text ? <textarea aria-label={ui.answer} value={text} maxLength={4000}
        onChange={event => setText(event.target.value)} rows={2} /> : null}
    </fieldset>
    {saved ? <span role="status">{ui.saved}</span> : <>
      <button type="submit" data-ui-variant="primary" disabled={status === 'sending'
        || question.state !== 'pending' || (!attempt.current && !option && !text.trim())}>
        {status === 'sending' ? ui.sending : status === 'unknown' ? ui.retry : ui.send}
      </button>
      {['unknown', 'failed'].includes(status) ? <span role="status">{ui[status]}</span> : null}
      {status === 'failed' ? <button type="button" onClick={refresh}>{ui.refresh}</button> : null}
    </>}
  </form>;
}

export default function RunQuestionCards({
  agentId,
  sessionId,
  contextGeneration,
  connectionId,
  connectionScope,
  locale,
  visible,
  working = false,
  refreshMode = 'normal',
}) {
  const scope = useMemo(() => ({ agentId, sessionId, contextGeneration }), [agentId, sessionId, contextGeneration]);
  const headers = useMemo(() => ({ 'Content-Type': 'application/json', 'X-Workbench-Connection-Id': connectionId,
    'X-Workbench-Connection-Scope': fingerprintText(connectionScope || '') }), [connectionId, connectionScope]);
  const [questions, setQuestions] = useState([]);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!visible || !connectionId || !connectionScope || !sessionId || !Number.isSafeInteger(contextGeneration)) return undefined;
    let stopped = false, pending = false, emptyCount = 0;
    let upstreamConnected = false;
    let hubOpen = false;
    const abort = new AbortController();
    // Latest-wins gate: SSE-triggered reads and interval reads may overlap.
    // Only the newest request may apply its result; older in-flight responses
    // are discarded, so a slow stale response can never overwrite fresh state.
    const { request: read, isLatest } = createLatestWinsRunner(
      () => stopped,
      async (seq) => {
        try {
          const response = await fetch(`/api/run-questions/${encodeURIComponent(sessionId)}`, {
            headers, signal: abort.signal, cache: 'no-store' });
          const result = await response.json();
          if (stopped || !isLatest(seq)) return;
          if (response.ok && result.ok === true && Array.isArray(result.questions)) {
            const next = result.questions.filter(question => questionMatchesScope(question, scope)
              && ['pending', 'answered'].includes(question.state));
            pending = next.some(question => question.state === 'pending');
            emptyCount = pending ? 0 : Math.min(20, emptyCount + 1);
            setQuestions(previous => retainEqualJson(previous, next));
          }
        } catch {
          if (!stopped && isLatest(seq)) emptyCount = Math.min(20, emptyCount + 1);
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
        // Transport lost (error/CONNECTING): read once immediately so cards
        // catch up, then schedule with the live (non-SSE) cadence below.
        onClose: () => { hubOpen = false; void read(); },
      },
    );
    const stopPolling = startMessagePolling(
      read,
      // Read live SSE health at scheduling time: during CONNECTING or after a
      // close the interval must fall back to normal polling immediately.
      () => refreshModeQuestionPollInterval(refreshMode, { working, pending, emptyCount, sseConnected: upstreamConnected && hubOpen }),
      { immediate: true },
    );
    return () => { stopped = true; abort.abort(); unsubscribeEvents(); stopPolling(); };
  }, [
    scope,
    sessionId,
    contextGeneration,
    visible,
    working,
    refreshMode,
    connectionId,
    connectionScope,
    headers,
    revision,
  ]);
  if (!visible || !questions.length) return null;
  return <section className="run-question-dock" aria-label={runQuestionText(locale).title}>
    {questions.map(question => <Question key={question.question_id} question={question} scope={scope}
      headers={headers} ui={runQuestionText(locale)} refresh={() => setRevision(value => value + 1)} />)}
  </section>;
}
