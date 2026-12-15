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
  const [custom, setCustom] = useState(!question.options?.length);
  const [option, setOption] = useState(null);
  const [text, setText] = useState('');
  const [status, setStatus] = useState('idle');
  const attempt = useRef(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const saved = question.state !== 'pending';
  const locked = Boolean(attempt.current);
  const submit = async event => {
    event.preventDefault();
    if (status === 'sending' || saved || (!option && !text.trim())) return;
    attempt.current ||= { option_id: option, text: custom ? text.trim() : '', idempotency_key: createBrowserUuid() };
    setStatus('sending');
    try {
      const response = await fetch(`/api/run-questions/${encodeURIComponent(scope.sessionId)}`
        + `/${encodeURIComponent(question.question_id)}/answer`, { method: 'POST', headers,
        body: JSON.stringify(attempt.current) });
      const result = await response.json();
      if (!mounted.current) return;
      if (response.ok && result.ok === true && questionMatchesScope(result.question, scope)
          && result.question.question_id === question.question_id && ['answered', 'consumed'].includes(result.question.state)) {
        refresh(result.question);
      } else if (response.status >= 400 && response.status < 500) {
        setStatus('failed'); attempt.current = null; refresh();
      } else setStatus('unknown');
    } catch { if (mounted.current) setStatus('unknown'); }
  };
  const choices = question.options || [];
  const label = choice => choice.system_action === 'stop' ? ui.stop
    : choice.system_action === 'continue' ? ui.continueTask : choice.label;
  if (saved) {
    const answer = question.answer;
    const chosen = choices.find(choice => choice.id === answer?.option_id);
    const value = [chosen && label(chosen), !answer?.system_action && !chosen?.system_action && answer?.text]
      .filter(Boolean).join(' · ');
    return <details className="run-question-card">
      <summary><span>✓ {ui.saved}</span><b>{value || question.question}</b></summary>
      <p>{question.question}</p>
      {value && <div className="run-question-value">{value}</div>}
    </details>;
  }
  const actions = choices.filter(choice => choice.system_action);
  const renderChoice = choice => (
    <label key={choice.id} className="run-question-choice" data-action={choice.system_action}>
      <span>{label(choice)}{choice.description ? <small>{choice.description}</small> : null}</span>
      <input type="radio" name={question.question_id} value={choice.id} checked={option === choice.id}
        onChange={() => { setCustom(false); setOption(choice.id); }} />
    </label>
  );
  const time = Date.parse(question.created_at);
  return <form className="run-question-card" onSubmit={submit} aria-label={ui.title}>
    <div className="run-question-heading">
      <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <path d="M21 11a9 9 0 0 1-9 9H3l2-4a9 9 0 1 1 16-5ZM9 9a3 3 0 1 1 4 3l-1 1m0 3h.1" />
      </svg>
      {ui.title}
      {Number.isFinite(time) && <time dateTime={question.created_at}>
        {new Date(time).toLocaleTimeString(ui.locale, { hour: '2-digit', minute: '2-digit' })}
      </time>}
    </div>
    <fieldset disabled={locked || status === 'sending'}>
      <legend>{question.question}</legend>
      {choices.filter(choice => !choice.system_action).map(renderChoice)}
      {question.allow_free_text && choices.length > 0 && <label className="run-question-choice" data-custom-answer="">
        {ui.custom}
        <input type="radio" name={question.question_id} checked={custom}
          onChange={() => { setOption(null); setCustom(true); }} />
      </label>}
      {question.allow_free_text && custom && <textarea aria-label={ui.answer} placeholder={ui.answer}
        value={text} maxLength={4000} onChange={event => setText(event.target.value)} rows={2} />}
      {actions.length > 0 && <div className="run-question-actions">{actions.map(renderChoice)}</div>}
    </fieldset>
    <div className="run-question-footer">
      {['unknown', 'failed'].includes(status) ? <span role="status">{ui[status]}</span>
        : <small>{!choices.length ? ui.answer : question.allow_free_text ? ui.hint : ui.pick}</small>}
      {status === 'failed' && <button type="button" onClick={() => refresh()}>{ui.refresh}</button>}
      <button type="submit" data-ui-variant="primary" disabled={status === 'sending'
        || (!attempt.current && !option && !text.trim())}>
        {status === 'sending' ? ui.sending : status === 'unknown' ? ui.retry : ui.send}
      </button>
    </div>
  </form>;
}

export function useRunQuestions({
  agentId, sessionId, contextGeneration, connectionId, connectionScope, locale, visible,
  working = false, refreshMode = 'normal',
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
              && ['pending', 'answered', 'consumed'].includes(question.state));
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
  function refresh(receipt) {
    if (receipt) {
      setQuestions(previous => previous.map(q => q.question_id === receipt.question_id
        ? { ...q, ...receipt } : q));
    }
    setRevision(value => value + 1);
  }

  // Keep cards as keyed siblings so they never become chat messages, receipts or quotes.
  function interleave(messages, rows) {
    if (!visible || !questions.length) return rows;
    const ui = runQuestionText(locale);
    const slots = new Map();
    for (const q of questions) {
      let slot = null;
      const created = Date.parse(q.created_at);
      for (let i = 0; i < messages.length; i++) {
        const m = messages[i];
        const matches = q.run_id && m.runId ? q.run_id === m.runId
          : q.request_id && q.request_id === m.requestId;
        if (!matches) continue;
        if (m.role === 'user' || Date.parse(m.timestamp) <= created || (!m.timestamp && m.role !== 'assistant')) slot = i + 1;
        else if (slot === null) slot = i;
      }
      // Omit old answers whose original turn is outside the loaded window.
      if (slot === null && q.state !== 'pending') continue;
      slot ??= rows.length;
      if (!slots.has(slot)) slots.set(slot, []);
      slots.get(slot).push(<Question key={q.question_id} question={q} scope={scope}
        headers={headers} ui={ui} refresh={refresh} />);
    }
    const result = [];
    rows.forEach((row, index) => {
      if (slots.has(index)) result.push(...slots.get(index));
      result.push(row);
    });
    if (slots.has(rows.length)) result.push(...slots.get(rows.length));
    return result;
  }
  return { interleave, waiting: visible && questions.some(q => q.state === 'pending') };
}
