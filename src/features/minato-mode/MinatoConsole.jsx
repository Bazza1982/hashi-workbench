import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { decideCanvasApproval, loadCanvas } from '../canvas-mode/canvasApi.js';
import { PermissionRequestSummary } from '../chat-panel/PermissionRequestSummary.jsx';
import { permissionPromptText } from '../chat-panel/permissionPromptText.js';
import {
  readNamespacedStorageValue,
  writeNamespacedStorageValue,
} from '../workbench-runtime/namespacedStorage.js';
import {
  approvalRows,
  approvalStillMatches,
  batchTogglePlan,
  canvasControlRows,
  compactDismissed,
  issueDispatchText,
  issueRows,
  permissionDecisionRows,
  questionDecisionRows,
} from './minatoConsolePolicy.js';
import { useDecisionQueue } from './useDecisionQueue.js';

const DISMISSED_STORAGE_KEY = 'hashi.workbench.minatoDismissedIssues';

function readDismissed(storage) {
  try {
    const raw = readNamespacedStorageValue(storage, DISMISSED_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return compactDismissed(parsed);
  } catch {
    return [];
  }
}

function writeDismissed(storage, values) {
  try {
    writeNamespacedStorageValue(storage, DISMISSED_STORAGE_KEY, JSON.stringify(values));
  } catch {
    // Dismissal is a convenience; a full quota must not break triage.
  }
}

function StateBadge({ state, text }) {
  const label = {
    running: text.consoleStateRunning,
    partial: text.consoleStatePartial,
    paused: text.consoleStatePaused,
    unmanaged: text.consoleStateUnmanaged,
  }[state] || '';
  return <span className="minato-canvas-badge" data-state={state}>{label}</span>;
}

function ApprovalRow({ row, busy, onDecide, text }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const noteRef = useRef(null);
  useEffect(() => setOpen(false), [row.id]);
  const needsReason = () => {
    if (note.trim()) return false;
    setOpen(true);
    globalThis.requestAnimationFrame?.(() => noteRef.current?.focus?.());
    return true;
  };
  return (
    <li className="minato-approval" data-expanded={open ? 'true' : 'false'}>
      <div className="minato-approval-row">
        <button
          type="button"
          className="minato-approval-toggle"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="minato-approval-title" dir="auto">{row.title || row.question || row.canvasTitle}</span>
          <span className="minato-approval-source" dir="auto">{row.canvasTitle}</span>
        </button>
        <div className="minato-approval-actions">
          <button
            type="button"
            data-ui-variant="primary"
            disabled={busy}
            onClick={() => void onDecide(row, 'approve')}
          >
            {text.consoleApprove}
          </button>
          <button
            type="button"
            data-ui-variant="danger"
            disabled={busy}
            onClick={() => {
              if (needsReason()) return;
              void onDecide(row, 'reject', note.trim());
            }}
          >
            {text.consoleReject}
          </button>
        </div>
      </div>
      <div className="minato-approval-detail">
        {row.question ? <p className="minato-approval-question" dir="auto">{row.question}</p> : null}
        {row.proposedAction ? (
          <p className="minato-approval-proposal" dir="auto">{row.proposedAction}</p>
        ) : null}
        <label className="minato-approval-note">
          <span>{text.consoleRationale}</span>
          <textarea
            ref={noteRef}
            rows={2}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
      </div>
    </li>
  );
}

function expiryLabel(expiresAt, locale) {
  try {
    return new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(new Date(expiresAt * 1000));
  } catch {
    return '';
  }
}

function PermissionRow({ row, menu, busy, onDecide, promptUi, text, locale }) {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [row.id]);
  const buttons = menu?.state === 'ready'
    ? (menu.menu.rows || []).flat().filter((button) => !button.disabled && button.button_id)
    : [];
  return (
    <li className="minato-approval minato-decision" data-kind="permission" data-expanded={open ? 'true' : 'false'}>
      <div className="minato-approval-row">
        <button
          type="button"
          className="minato-approval-toggle"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="minato-approval-title" dir="auto">
            {row.summaryLine || text.consolePermissionWaiting}
          </span>
          <span className="minato-approval-source" dir="auto">
            {row.agentName} · {text.consolePermission}
          </span>
        </button>
        <div className="minato-approval-actions">
          {buttons.length ? buttons.map((button) => (
            <button
              key={button.button_id}
              type="button"
              data-ui-variant="secondary"
              disabled={busy}
              onClick={() => void onDecide(row, button)}
            >
              {button.text}
            </button>
          )) : (
            <span className="minato-approval-source">
              {menu?.state === 'failed' ? text.consoleDecisionUnavailable : text.consoleLoadingDecision}
            </span>
          )}
        </div>
      </div>
      <div className="minato-approval-detail">
        {row.summary
          ? <PermissionRequestSummary summary={row.summary} ui={promptUi} />
          : <p className="minato-approval-question" dir="auto">{row.summaryLine}</p>}
        <p className="minato-approval-source">
          {text.consoleExpires.replace('{time}', expiryLabel(row.expiresAt, locale))}
        </p>
        {menu?.state === 'failed' ? (
          <p className="minato-approval-question" role="alert">
            {text.consoleDecisionUnavailable} ({menu.code})
          </p>
        ) : null}
      </div>
    </li>
  );
}

function QuestionRow({ row, busy, onAnswer, text }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => { setOpen(false); setNote(''); }, [row.id]);
  // Two quick answers keep a phone banner to one short row; the rest live in the
  // detail, which a desktop already shows in full.
  const quick = row.options.slice(0, 2);
  const rest = row.options.slice(2);
  return (
    <li className="minato-approval minato-decision" data-kind="question" data-expanded={open ? 'true' : 'false'}>
      <div className="minato-approval-row">
        <button
          type="button"
          className="minato-approval-toggle"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="minato-approval-title" dir="auto">{row.question}</span>
          <span className="minato-approval-source" dir="auto">
            {row.agentName} · {text.consoleQuestion}
          </span>
        </button>
        <div className="minato-approval-actions">
          {quick.map((option) => (
            <button
              key={option.id}
              type="button"
              data-ui-variant="secondary"
              disabled={busy}
              title={option.description || undefined}
              onClick={() => void onAnswer(row, { optionId: option.id })}
            >
              {option.label}
            </button>
          ))}
          {rest.length || row.allowFreeText ? (
            <button
              type="button"
              data-ui-variant="quiet"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
            >
              {text.consoleAnswerMore}
            </button>
          ) : null}
        </div>
      </div>
      <div className="minato-approval-detail">
        {rest.length ? (
          <div className="minato-decision-options">
            {rest.map((option) => (
              <button
                key={option.id}
                type="button"
                data-ui-variant="secondary"
                disabled={busy}
                title={option.description || undefined}
                onClick={() => void onAnswer(row, { optionId: option.id })}
              >
                {option.label}
              </button>
            ))}
          </div>
        ) : null}
        {row.allowFreeText ? (
          <label className="minato-approval-note">
            <span>{text.consoleAnswer}</span>
            <textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} />
            <button
              type="button"
              data-ui-variant="primary"
              disabled={busy || !note.trim()}
              onClick={() => void onAnswer(row, { text: note.trim() })}
            >
              {text.consoleAnswer}
            </button>
          </label>
        ) : null}
      </div>
    </li>
  );
}

function CanvasRow({ row, busy, onToggle, onOpen, text }) {
  const running = row.state === 'running';
  const paused = row.state === 'paused' || row.state === 'unmanaged';
  return (
    <li className="minato-canvas" data-state={row.state}>
      <div className="minato-canvas-head">
        <strong dir="auto">{row.title}</strong>
        <StateBadge state={row.state} text={text} />
      </div>
      <p className="minato-canvas-count" dir="auto">
        {row.total
          ? text.consoleRulesRunning.replace('{enabled}', row.enabled).replace('{total}', row.total)
          : text.consoleNoRules}
      </p>
      <div className="minato-canvas-actions">
        <button
          type="button"
          data-ui-variant="secondary"
          disabled={busy || !row.total || running}
          onClick={() => void onToggle(row, 'start')}
        >
          {text.consoleStartAll}
        </button>
        <button
          type="button"
          data-ui-variant="secondary"
          disabled={busy || paused}
          onClick={() => void onToggle(row, 'stop')}
        >
          {text.consoleStopAll}
        </button>
        <button type="button" data-ui-variant="quiet" onClick={() => onOpen(row)}>
          {text.consoleOpenCanvas}
        </button>
      </div>
    </li>
  );
}

function IssueRow({ row, agents, onDispatch, onDismiss, text }) {
  return (
    <li className="minato-issue" data-severity={row.severity}>
      <div className="minato-issue-head">
        <span className="minato-issue-severity">{row.severity}</span>
        <code dir="auto">{row.code}</code>
        {row.component ? <span className="minato-issue-component" dir="auto">{row.component}</span> : null}
      </div>
      <p className="minato-issue-summary" dir="auto">
        {row.summary || row.code}
      </p>
      {row.affectedAgents.length ? (
        <p className="minato-issue-agents" dir="auto">{row.affectedAgents.join(', ')}</p>
      ) : null}
      <div className="minato-issue-actions">
        <label className="minato-issue-dispatch">
          <span className="minato-visually-hidden">{text.consoleDispatchToAgent}</span>
          <select
            value=""
            onChange={(event) => {
              const agentId = event.target.value;
              if (agentId) onDispatch(row, agentId);
            }}
          >
            <option value="">{text.consoleDispatchToAgent}</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>{agent.displayName || agent.name || agent.id}</option>
            ))}
          </select>
        </label>
        <button type="button" data-ui-variant="quiet" onClick={() => onDismiss(row)}>
          {text.consoleDismiss}
        </button>
      </div>
    </li>
  );
}

export default function MinatoConsole({
  activeCanvasId = '',
  agents = [],
  announcements = [],
  approvals,
  canvases,
  connectionId = '',
  connectionScope = '',
  decisionScopes = [],
  issues = [],
  language = 'en',
  onNavigate,
  onRefresh,
  onDispatchIssue,
  text,
}) {
  const storage = globalThis.localStorage;
  const promptUi = useMemo(() => permissionPromptText(language), [language]);
  const [dismissed, setDismissed] = useState(() => readDismissed(storage));
  const [hal, setHal] = useState({ state: 'loading', rules: [], instanceId: '', error: '' });
  const [halToken, setHalToken] = useState(0);
  const [busyKey, setBusyKey] = useState('');
  const [notice, setNotice] = useState('');
  const [decideError, setDecideError] = useState('');

  useEffect(() => {
    let alive = true;
    setHal((current) => ({ ...current, state: 'loading' }));
    (async () => {
      try {
        const [rulesResponse, connectionResponse] = await Promise.all([
          fetch('/api/hal/rules', { headers: { Accept: 'application/json' } }),
          fetch('/api/hal/connection', { headers: { Accept: 'application/json' } }),
        ]);
        if (!rulesResponse.ok) throw new Error(`HTTP_${rulesResponse.status}`);
        const rulesBody = await rulesResponse.json();
        const connection = connectionResponse.ok ? await connectionResponse.json() : {};
        if (!alive) return;
        setHal({
          state: 'ready',
          rules: Array.isArray(rulesBody?.rules) ? rulesBody.rules : [],
          instanceId: String(connection?.instance_id || '').trim(),
          error: '',
        });
      } catch (error) {
        if (!alive) return;
        setHal({
          state: 'unavailable',
          rules: [],
          instanceId: '',
          error: String(error?.message || 'hal_unavailable').slice(0, 120),
        });
      }
    })();
    return () => { alive = false; };
  }, [halToken]);

  const approvalList = useMemo(() => approvalRows(approvals), [approvals]);
  const canvasRows = useMemo(
    () => canvasControlRows({ view: canvases, rules: hal.rules, activeCanvasId }),
    [canvases, hal.rules, activeCanvasId],
  );
  const issueList = useMemo(() => issueRows({ warnings: issues, dismissed }), [issues, dismissed]);
  const queue = useDecisionQueue({
    connectionId,
    connectionScope,
    language,
    scopes: decisionScopes,
  });
  const permissionRows = useMemo(
    () => permissionDecisionRows(queue.permission, { agents }),
    [agents, queue.permission],
  );
  const questionRows = useMemo(
    () => questionDecisionRows(queue.questions, { agents }),
    [agents, queue.questions],
  );
  const decisionCount = approvalList.length + permissionRows.length + questionRows.length;

  const decide = useCallback(async (row, outcome, rationale = '') => {
    setBusyKey(row.id);
    setDecideError('');
    try {
      const loaded = await loadCanvas(row.canvasId);
      const document = loaded?.document;
      const revision = Number(document?.revision);
      if (!Number.isSafeInteger(revision)) throw Object.assign(new Error('canvas_unreadable'), { code: 'canvas_unreadable' });
      // The server records a decision against the request the Canvas holds right
      // now. Refuse to act on a proposal this row never showed, reload instead of
      // deciding, and let the human confirm the new one on purpose.
      const node = (Array.isArray(document?.nodes) ? document.nodes : [])
        .find((candidate) => candidate?.id === row.nodeId);
      if (!approvalStillMatches(row, node)) {
        setDecideError(text.consoleApprovalChanged);
        await onRefresh?.();
        return;
      }
      await decideCanvasApproval(row.canvasId, row.nodeId, revision, {
        outcome,
        rationale,
        ...(outcome === 'approve' ? { confirmed: true } : {}),
      });
      setNotice(outcome === 'approve' ? text.consoleApproved : text.consoleRejected);
      await onRefresh?.();
    } catch (error) {
      setDecideError(`${text.consoleDecideFailed} (${String(error?.code || error?.message || 'unknown').slice(0, 120)})`);
    } finally {
      setBusyKey('');
    }
  }, [onRefresh, text]);

  const toggle = useCallback(async (row, action) => {
    const plan = batchTogglePlan({
      rules: hal.rules,
      canvasId: row.canvasId,
      action,
      instanceId: hal.instanceId,
    });
    if (!plan.length) {
      setNotice(text.consoleNothingToSwitch);
      return;
    }
    setBusyKey(row.canvasId);
    setNotice('');
    const failures = [];
    let changed = 0;
    for (const step of plan) {
      try {
        const response = await fetch(
          `/api/hal/rules/${encodeURIComponent(step.ruleId)}/${action === 'start' ? 'enable' : 'disable'}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ hal_instance_id: step.instanceId }),
          },
        );
        if (response.ok) changed += 1;
        else failures.push(`${step.ruleId}:HTTP_${response.status}`);
      } catch (error) {
        failures.push(`${step.ruleId}:${String(error?.message || 'failed').slice(0, 60)}`);
      }
    }
    setBusyKey('');
    if (failures.length) {
      setNotice(text.consoleBatchFailed
        .replace('{count}', failures.length)
        .replace('{detail}', failures.slice(0, 3).join(', ')));
    } else {
      setNotice((action === 'start' ? text.consoleBatchStarted : text.consoleBatchStopped)
        .replace('{count}', changed));
    }
    setHalToken((value) => value + 1);
  }, [hal.instanceId, hal.rules, text]);

  const dispatch = useCallback(async (row, agentId) => {
    const at = new Date().toISOString();
    const body = issueDispatchText(row, { at });
    try {
      await onDispatchIssue?.(agentId, body);
      setNotice(text.consoleDispatched.replace('{agent}', agentId));
    } catch (error) {
      setNotice(`${text.consoleDispatchFailed} (${String(error?.code || error?.message || 'unknown').slice(0, 120)})`);
    }
  }, [onDispatchIssue, text]);

  const dismiss = useCallback(async (row) => {
    // Hide the occurrence the person pointed at, and tell the server which one
    // it was: it refuses a stamp that has lapsed instead of resolving it to
    // whatever the same code reports now.
    const instance = row.dismissKey || row.instance || row.id;
    // Hide at once, then tell the server: an Ignore that only lived in this tab
    // would come back on the next poll, and an Agent reading the queue would
    // still see what the person put away.
    // Written before the request leaves, not from inside a state updater: the
    // row must be gone even if the answer is slow, and a reload that races the
    // answer has to see the same list this click produced.
    const hiddenAtOnce = compactDismissed([...readDismissed(storage), instance]);
    writeDismissed(storage, hiddenAtOnce);
    setDismissed(hiddenAtOnce);
    try {
      const response = await fetch('/api/system/issues/dismiss', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instance: row.instance,
          code: row.code,
          component: row.component,
          agents: row.affectedAgents || [],
          observed_at: row.observedAt || '',
        }),
      });
      if (response.status === 409) {
        // The occurrence this row named is over (it recovered, or the operator
        // switched HASHI) between this page's read and the click. Nothing was
        // recorded, so the local hide must not outlive it either: keeping a key
        // the server no longer honours could only hide a later report.
        const lapsed = readDismissed(storage).filter((value) => value !== instance);
        writeDismissed(storage, lapsed);
        setDismissed(lapsed);
        setNotice('');
        return;
      }
      if (!response.ok) throw new Error(`dismiss failed: ${response.status}`);
      setNotice('');
    } catch {
      const refused = readDismissed(storage).filter((value) => value !== instance);
      writeDismissed(storage, refused);
      setDismissed(refused);
      setNotice(text.consoleDismissFailed);
    }
  }, [storage, text]);

  return (
    <div className="minato-console" data-minato-console="operations">
      <section className="minato-panel" data-minato-panel="approvals" aria-labelledby="minato-panel-approvals">
        <header className="minato-panel-heading">
          <h2 id="minato-panel-approvals">{text.consoleApprovals}</h2>
          <span className="minato-panel-count" data-count={decisionCount}>{decisionCount}</span>
        </header>
        {approvalList.length ? (
          <ul className="minato-approval-list">
            {approvalList.map((row) => (
              <ApprovalRow
                key={row.id}
                row={row}
                busy={busyKey === row.id}
                onDecide={decide}
                text={text}
              />
            ))}
          </ul>
        ) : null}
        {permissionRows.length || questionRows.length ? (
          <ul className="minato-approval-list" data-minato-decisions="agent">
            {permissionRows.map((row) => (
              <PermissionRow
                key={row.id}
                row={row}
                menu={queue.menus[row.id]}
                busy={queue.busyKey === row.id}
                onDecide={queue.decidePermission}
                promptUi={promptUi}
                text={text}
                locale={language}
              />
            ))}
            {questionRows.map((row) => (
              <QuestionRow
                key={row.id}
                row={row}
                busy={queue.busyKey === row.id}
                onAnswer={queue.answerQuestion}
                text={text}
              />
            ))}
          </ul>
        ) : null}
        {decisionCount ? null : <p className="minato-panel-empty">{text.consoleApprovalsEmpty}</p>}
        {queue.error ? (
          <p className="minato-notice is-error" role="alert">
            {text.consoleDecisionFailed} ({queue.error})
          </p>
        ) : null}
        {decideError ? <p className="minato-notice is-error" role="alert">{decideError}</p> : null}
      </section>

      <section className="minato-panel" data-minato-panel="canvas-controls" aria-labelledby="minato-panel-canvas">
        <header className="minato-panel-heading">
          <h2 id="minato-panel-canvas">{text.consoleCanvas}</h2>
          {hal.state === 'ready' ? null : (
            <span className="minato-panel-hint">
              {hal.state === 'loading' ? text.consoleHalLoading : text.consoleHalUnavailable}
            </span>
          )}
        </header>
        {canvasRows.length ? (
          <ul className="minato-canvas-list">
            {canvasRows.map((row) => (
              <CanvasRow
                key={row.id}
                row={row}
                busy={busyKey === row.canvasId}
                onToggle={toggle}
                onOpen={(target) => onNavigate?.({ kind: 'open_canvas', resourceId: target.canvasId })}
                text={text}
              />
            ))}
          </ul>
        ) : <p className="minato-panel-empty">{text.consoleCanvasEmpty}</p>}
      </section>

      {announcements.length ? (
        <section className="minato-panel" data-minato-panel="announcements" aria-labelledby="minato-panel-announcements">
          <header className="minato-panel-heading">
            <h2 id="minato-panel-announcements">{text.consoleAnnouncements}</h2>
            <span className="minato-panel-count" data-count={announcements.length}>{announcements.length}</span>
          </header>
          <ul className="minato-announcement-list">
            {announcements.map((message) => (
              <li key={message} dir="auto">{message}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="minato-panel" data-minato-panel="issues" aria-labelledby="minato-panel-issues">
        <header className="minato-panel-heading">
          <h2 id="minato-panel-issues">{text.consoleIssues}</h2>
          <span className="minato-panel-count" data-count={issueList.length}>{issueList.length}</span>
        </header>
        {issueList.length ? (
          <ul className="minato-issue-list">
            {issueList.map((row) => (
              <IssueRow
                key={row.id}
                row={row}
                agents={agents}
                onDispatch={dispatch}
                onDismiss={dismiss}
                text={text}
              />
            ))}
          </ul>
        ) : <p className="minato-panel-empty">{text.consoleIssuesEmpty}</p>}
      </section>

      <p className="minato-console-notice" role="status" aria-live="polite">{notice}</p>
    </div>
  );
}