import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { insightsManagementText } from './insightsManagementText.js';
import { operationFailureDetails, operationFailureMessage } from '../../../shared/operation_failure_contract.js';

const REVISION = /^[a-f0-9]{64}$/u;
const JOB = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;
const KINDS = new Set(['cron', 'heartbeat', 'nudge']);

export function canManageJob(job) {
  return JOB.test(String(job?.id || '')) && KINDS.has(job?.kind);
}
export function hasDeletionRevision(item) {
  return REVISION.test(String(item?.deletion_revision || ''));
}
export function canManageParkedTopic(topic) {
  const slot = String(topic?.slot ?? '');
  return /^[1-9][0-9]*$/u.test(slot) && Number.isSafeInteger(Number(slot));
}

function countsText(template, counts) {
  return Object.entries(counts).reduce((value, [key, count]) =>
    value.replace(`{${key}}`, String(count)), template);
}

export function useInsightsManagement({ agentId, connectionId, connectionScope, language, refresh }) {
  const text = insightsManagementText(language);
  const scope = JSON.stringify([connectionId || '', connectionScope || '', agentId || '']);
  // Returning to an earlier scope must not revive its pending operations.
  const scopeRef = useRef({ value: scope, active: true });
  if (scopeRef.current.value !== scope) scopeRef.current = { value: scope, active: true };
  const scopeToken = scopeRef.current;
  const isCurrentScope = token => token.active && scopeRef.current === token;
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    scopeToken.active = true;
    busyRef.current = false;
    setBusy(false); setConfirmation(null); setMessage('');
    return () => { scopeToken.active = false; };
  }, [scopeToken]);

  const available = Boolean(agentId && connectionId && connectionScope);
  const headers = {
    'Content-Type': 'application/json',
    'X-Workbench-Connection-Id': connectionId || '',
    'X-Workbench-Connection-Scope': fingerprintText(String(connectionScope || '').trim()),
  };

  function open(kind, items, onlyDisabled = false) {
    if (!available || busyRef.current || !['job', 'prompt', 'parked'].includes(kind) || !items.length
        || items.some(item => !hasDeletionRevision(item)
          || (kind === 'job' && !canManageJob(item))
          || (kind === 'parked' && !canManageParkedTopic(item)))) return;
    setMessage('');
    setConfirmation({ kind, items: items.map(item => ({ ...item })), onlyDisabled,
      scope: scopeToken, agentId, headers: { ...headers } });
  }

  async function toggle(job) {
    if (!available || busyRef.current || !canManageJob(job)) return;
    const capturedScope = scopeToken;
    busyRef.current = true; setBusy(true); setMessage('');
    try {
      const response = await fetch(`/api/agents/${encodeURIComponent(agentId)}/scheduler/jobs/${encodeURIComponent(job.id)}`, {
        method: 'PATCH', headers, body: JSON.stringify({ kind: job.kind, enabled: job.enabled !== true }),
      });
      const payload = await response.json();
      if (!response.ok || payload?.ok !== true) {
        throw Object.assign(new Error(payload?.error_code === 'outcome_unknown' ? 'unknown' : 'failed'),
          {failureDetail:operationFailureDetails(payload)});
      }
    } catch (error) {
      if (isCurrentScope(capturedScope)) setMessage(operationFailureMessage(error.failureDetail)
        || (error.message === 'failed' ? text.toggleFailed : text.unknown));
    } finally {
      if (isCurrentScope(capturedScope)) {
        busyRef.current = false; setBusy(false); refresh();
      }
    }
  }

  async function confirm() {
    const snapshot = confirmation;
    if (!snapshot || busyRef.current || !isCurrentScope(snapshot.scope)) return;
    busyRef.current = true; setBusy(true); setConfirmation(null); setMessage('');
    const counts = { done: 0, failed: 0, unknown: 0, remaining: snapshot.items.length };
    let changed = false, failureDetail=null;
    for (const item of snapshot.items) {
      if (!isCurrentScope(snapshot.scope)) return;
      counts.remaining -= 1;
      const root = `/api/agents/${encodeURIComponent(snapshot.agentId)}`;
      const path = snapshot.kind === 'job'
        ? `${root}/scheduler/jobs/${encodeURIComponent(item.id)}/delete-if-unchanged`
        : snapshot.kind === 'parked'
          ? `${root}/parked-topics/${encodeURIComponent(item.slot)}/delete-if-unchanged`
          : `${root}/system-prompts/${encodeURIComponent(item.slot)}/delete-if-unchanged`;
      const body = snapshot.kind === 'job'
        ? { kind:item.kind, expected_revision:item.deletion_revision, only_disabled:snapshot.onlyDisabled,
          authorization:'explicit_user_authorization' }
        : { expected_revision:item.deletion_revision, authorization:'explicit_user_authorization' };
      try {
        const response = await fetch(path, { method:'POST', headers:snapshot.headers, body:JSON.stringify(body) });
        let payload;
        try { payload = await response.json(); } catch { payload = null; }
        if (!isCurrentScope(snapshot.scope)) return;
        if (response.ok && payload?.ok === true) { counts.done += 1; continue; }
        if (response.status === 409 && payload?.error_code === 'snapshot_changed') {
          counts.failed += 1; changed = true; continue;
        }
        failureDetail=operationFailureDetails(payload);
        if (failureDetail.effect_state === 'not_started' || failureDetail.effect_state === 'not_requested') {
          counts.failed += 1;
          continue;
        } else if (!payload || payload.error_code === 'outcome_unknown' || response.status >= 500) {
          counts.unknown += 1;
        } else { counts.failed += 1; }
        break;
      } catch {
        if (!isCurrentScope(snapshot.scope)) return;
        counts.unknown += 1; break;
      }
    }
    if (isCurrentScope(snapshot.scope)) {
      setMessage(countsText(text.result, counts)
        + (changed ? ` ${text.changed}` : '')
        + (counts.unknown ? ` ${text.unknown}` : '')
        + (operationFailureMessage(failureDetail) ? ` ${operationFailureMessage(failureDetail)}` : ''));
      busyRef.current = false; setBusy(false); refresh();
    }
  }

  return { text, available, busy, confirmation, message, open, toggle, confirm,
    cancel: () => { if (!busyRef.current) setConfirmation(null); } };
}

export function InsightsManagementDialog({ management, ui, portalRoot }) {
  const { confirmation, text, cancel, confirm } = management;
  if (!confirmation) return null;
  const isJob = confirmation.kind === 'job';
  const isParked = confirmation.kind === 'parked';
  const onKeyDown = event => {
    if (event.key === 'Escape') { event.preventDefault(); cancel(); return; }
    if (event.key !== 'Tab') return;
    const buttons = [...event.currentTarget.querySelectorAll('button:not(:disabled)')];
    const first = buttons[0], last = buttons.at(-1);
    if (!first) return;
    if (event.shiftKey && (document.activeElement === first || !event.currentTarget.contains(document.activeElement))) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !event.currentTarget.contains(document.activeElement))) {
      event.preventDefault(); first.focus();
    }
  };
  return createPortal(
    <div className="insights-confirm-backdrop" onKeyDown={onKeyDown}>
      <div className="insights-confirm-surface" role="dialog" aria-modal="true"
        aria-labelledby="insights-confirm-title">
        <h2 id="insights-confirm-title">{isJob ? text.jobsTitle : isParked ? text.parkedTitle : text.promptsTitle}</h2>
        <p>{confirmation.agentId} · {text.confirmCount.replace('{count}', String(confirmation.items.length))}</p>
        <p>{isJob ? text.jobsWarning : isParked ? text.parkedWarning : text.promptsWarning}</p>
        <ul>
          {confirmation.items.map(item => (
            <li key={isJob ? `${item.kind}:${item.id}` : item.slot}>
              <strong>{isJob ? (item.note || item.id) : isParked ? `#${item.slot} ${item.title || ''}` : `SYS ${item.slot}`}</strong>
              {isJob && item.note && item.note !== item.id ? <span> ({item.id})</span> : null}
              {!isJob && !isParked && item.preview ? <span> — {item.preview}</span> : null}
              {!isParked ? <span> · {(isJob ? item.enabled : item.state === 'on') ? ui.insightsOn : ui.insightsOff}</span> : null}
            </li>
          ))}
        </ul>
        <div className="insights-confirm-actions">
          <button type="button" autoFocus onClick={cancel}>{text.cancel}</button>
          <button type="button" data-ui-variant="danger" onClick={() => void confirm()}>{text.confirm}</button>
        </div>
      </div>
    </div>, portalRoot || document.body,
  );
}
