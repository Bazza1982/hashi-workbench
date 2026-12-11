import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  defaultApprovalPolicy,
  evaluateApproval,
} from '../../../shared/canvas_approval_contract.js';
import CanvasIcon from './CanvasIcon.jsx';
import { formatCanvasText } from './canvasText.js';

function ApprovalSection({ children, defaultOpen = true, title }) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  return (
    <details
      className="canvas-inspector-section"
      open={isOpen}
      onToggle={(event) => setIsOpen(event.currentTarget.open)}
    >
      <summary>
        <span className="canvas-inspector-section-chevron" aria-hidden="true" />
        <span>{title}</span>
      </summary>
      <div className="canvas-inspector-section-body">{children}</div>
    </details>
  );
}

function statusLabel(text, status) {
  return text[`approvalStatus_${status}`] || status;
}

function agentName(agent) {
  return agent?.displayName || agent?.name || agent?.id || '';
}

function DecisionHistory({ decisions, text }) {
  if (!decisions.length) return <p className="canvas-inspector-empty">{text.approvalNoDecisions}</p>;
  return (
    <ol className="canvas-approval-decisions">
      {decisions.map((decision) => (
        <li key={decision.decision_id} className={`is-${decision.outcome}`}>
          <div>
            <strong>{statusLabel(text, decision.outcome)}</strong>
            <span dir="auto">
              {decision.principal?.principal_id}
              {' · '}
              {decision.principal?.principal_type === 'agent'
                ? text.approvalPrincipalAgent
                : text.approvalPrincipalHuman}
            </span>
          </div>
          {decision.rationale ? <p dir="auto">{decision.rationale}</p> : null}
        </li>
      ))}
    </ol>
  );
}

export default function CanvasApprovalInspector({
  agents = [],
  node,
  onAction,
  onCommitNodeData,
  text,
}) {
  const data = node.data || {};
  const evaluation = useMemo(() => evaluateApproval(data), [data]);
  const request = data.approval_request;
  const policy = data.approval_policy || defaultApprovalPolicy();
  const activeAgents = useMemo(
    () => agents.filter((agent) => agent.isActive !== false),
    [agents],
  );
  const [manual, setManual] = useState({
    summary: '',
    proposed_action: '',
    risk_summary: '',
    evidence_node_ids: '',
  });
  const [rationale, setRationale] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [actionState, setActionState] = useState(null);
  const syncingRef = useRef(false);

  useEffect(() => {
    setManual({
      summary: '',
      proposed_action: '',
      risk_summary: '',
      evidence_node_ids: '',
    });
    setRationale('');
    setConfirmed(false);
    setActionState(null);
  }, [node.id]);

  useEffect(() => {
    setRationale('');
    setConfirmed(false);
  }, [request?.proposal_hash, request?.revision]);

  const run = async (action, payload = {}, { silent = false } = {}) => {
    if (!silent) setActionState({ status: 'working', action });
    try {
      const result = await onAction(node.id, action, payload);
      if (!silent) setActionState({ status: 'done', action });
      return result;
    } catch (error) {
      if (!silent) {
        setActionState({
          status: 'error',
          action,
          code: error?.code || 'canvas_request_failed',
        });
      }
      throw error;
    }
  };

  const currentDispatches = data.approval_dispatches || [];
  const approvalHistory = data.approval_history || [];
  const shouldPoll = Boolean(
    (!request
      && data.approval_requester_dispatch
      && data.approval_requester_dispatch.status !== 'failed')
    || evaluation.next_slots.some((slot) => (
      slot.principal_type === 'agent'
      && currentDispatches.some((dispatch) => (
        dispatch.approver_slot_id === slot.slot_id
        && dispatch.request_revision === request?.revision
        && dispatch.proposal_hash === request?.proposal_hash
        && dispatch.status !== 'failed'
      ))
    )),
  );
  const approvalPollKey = [
    data.approval_requester_dispatch?.dispatched_at || '',
    data.approval_requester_dispatch?.status || '',
    request?.proposal_hash || '',
    ...currentDispatches.map((dispatch) => (
      `${dispatch.dispatch_id}:${dispatch.status}:${dispatch.dispatched_at}`
    )),
  ].join('|');

  useEffect(() => {
    if (!shouldPoll) return undefined;
    let active = true;
    const poll = async () => {
      if (!active || syncingRef.current) return;
      syncingRef.current = true;
      try {
        await run('sync', {}, { silent: true });
      } catch {
        // Keep the gate visibly blocked. Explicit Sync exposes an actionable error.
      } finally {
        syncingRef.current = false;
      }
    };
    const first = globalThis.setTimeout(poll, 900);
    const timer = globalThis.setInterval(poll, 3_000);
    return () => {
      active = false;
      globalThis.clearTimeout(first);
      globalThis.clearInterval(timer);
    };
  // onAction is stable in CanvasMode; dispatch/request changes restart the poll window.
  }, [approvalPollKey, node.id, onAction, shouldPoll]);

  const configLocked = Boolean(request);
  const requesterId = String(data.requester_agent_id || '');
  const agentSlots = policy.approvers.filter((slot) => slot.principal_type === 'agent');
  const selectedReviewer = agentSlots[0]?.principal_id || '';
  const selfReviewConflict = Boolean(
    requesterId
    && agentSlots.some((slot) => (
      slot.distinct_from_requester && slot.principal_id === requesterId
    )),
  );
  const busy = actionState?.status === 'working';
  const manualReady = [
    manual.summary,
    manual.proposed_action,
    manual.risk_summary,
  ].every((value) => value.trim());

  const commitPreset = (preset) => {
    const fallbackAgent = activeAgents.find((agent) => agent.id !== requesterId)?.id || '';
    onCommitNodeData(node.id, {
      approval_policy: defaultApprovalPolicy(preset, {
        agentId: selectedReviewer || fallbackAgent,
      }),
    });
  };

  const commitReviewer = (agentId) => {
    onCommitNodeData(node.id, {
      approval_policy: {
        ...policy,
        approvers: policy.approvers.map((slot) => (
          slot.principal_type === 'agent'
            ? { ...slot, principal_id: agentId }
            : slot
        )),
      },
    });
  };

  return (
    <>
      <ApprovalSection title={text.approvalConfiguration}>
        <p className="canvas-inspector-note">{text.approvalConfigurationHint}</p>
        <label>
          <span>{text.approvalQuestion}</span>
          <textarea
            key={`${node.id}-question-${data.approval_question || ''}`}
            defaultValue={data.approval_question || ''}
            disabled={configLocked}
            maxLength={4000}
            onBlur={(event) => onCommitNodeData(node.id, {
              approval_question: event.target.value,
            })}
          />
        </label>
        <label>
          <span>{text.approvalRequester}</span>
          <select
            disabled={configLocked}
            value={requesterId}
            onChange={(event) => onCommitNodeData(node.id, {
              requester_agent_id: event.target.value,
            })}
          >
            <option value="">{text.approvalRequesterHuman}</option>
            {activeAgents.map((agent) => (
              <option key={agent.id} value={agent.id}>{agentName(agent)}</option>
            ))}
          </select>
        </label>
        <label>
          <span>{text.approvalPolicy}</span>
          <select
            disabled={configLocked}
            value={policy.preset || 'human'}
            onChange={(event) => commitPreset(event.target.value)}
          >
            <option value="human">{text.approvalPresetHuman}</option>
            <option value="independent_agent">{text.approvalPresetAgent}</option>
            <option value="agent_then_human">{text.approvalPresetAgentHuman}</option>
          </select>
        </label>
        {agentSlots.length ? (
          <label>
            <span>{text.approvalReviewerAgent}</span>
            <select
              disabled={configLocked}
              value={selectedReviewer}
              onChange={(event) => commitReviewer(event.target.value)}
            >
              <option value="">{text.approvalSelectAgent}</option>
              {activeAgents.map((agent) => (
                <option key={agent.id} value={agent.id}>{agentName(agent)}</option>
              ))}
            </select>
          </label>
        ) : null}
        {selfReviewConflict ? (
          <p className="canvas-approval-alert is-danger" role="alert">
            {text.approvalSelfReviewBlocked}
          </p>
        ) : null}
        {configLocked ? (
          <p className="canvas-inspector-note">{text.approvalConfigurationLocked}</p>
        ) : null}
      </ApprovalSection>

      <ApprovalSection title={text.approvalRequestSection}>
        <div className={`canvas-approval-status is-${evaluation.status}`} role="status">
          <CanvasIcon name="approval" />
          <span>
            <strong>{statusLabel(text, evaluation.status)}</strong>
            <small>
              {formatCanvasText(text.approvalProgress, {
                approved: evaluation.approvals,
                required: evaluation.required,
              })}
            </small>
          </span>
        </div>

        {!request ? (
          <>
            {requesterId ? (
              <div className="canvas-approval-agent-step">
                <p>{text.approvalAgentPrepareHint}</p>
                {data.approval_requester_dispatch?.status === 'unknown' ? (
                  <p className="canvas-approval-alert">{text.approvalDispatchUnknown}</p>
                ) : null}
                {data.approval_requester_dispatch?.status === 'failed' ? (
                  <p className="canvas-approval-alert is-danger">{text.approvalDispatchFailed}</p>
                ) : null}
                <button
                  type="button"
                  data-ui-variant="primary"
                  disabled={
                    busy
                    || Boolean(
                      data.approval_requester_dispatch
                      && data.approval_requester_dispatch.status !== 'failed'
                    )
                  }
                  onClick={() => void run('dispatch_requester')}
                >
                  <CanvasIcon name="send" />
                  {data.approval_requester_dispatch?.status === 'failed'
                    ? text.approvalRetryAgent
                    : data.approval_requester_dispatch
                      ? text.approvalWaitingForAgent
                    : text.approvalAskRequester}
                </button>
              </div>
            ) : null}
            <details className="canvas-approval-manual" open={!requesterId}>
              <summary>{text.approvalWriteManually}</summary>
              <div>
                <label>
                  <span>{text.approvalSummary}</span>
                  <textarea
                    value={manual.summary}
                    onChange={(event) => setManual((current) => ({
                      ...current,
                      summary: event.target.value,
                    }))}
                  />
                </label>
                <label>
                  <span>{text.approvalProposedAction}</span>
                  <textarea
                    value={manual.proposed_action}
                    onChange={(event) => setManual((current) => ({
                      ...current,
                      proposed_action: event.target.value,
                    }))}
                  />
                </label>
                <label>
                  <span>{text.approvalRisks}</span>
                  <textarea
                    value={manual.risk_summary}
                    onChange={(event) => setManual((current) => ({
                      ...current,
                      risk_summary: event.target.value,
                    }))}
                  />
                </label>
                <label>
                  <span>{text.approvalEvidenceNodes}</span>
                  <input
                    value={manual.evidence_node_ids}
                    placeholder={text.approvalEvidencePlaceholder}
                    onChange={(event) => setManual((current) => ({
                      ...current,
                      evidence_node_ids: event.target.value,
                    }))}
                  />
                </label>
                <button
                  type="button"
                  data-ui-variant="primary"
                  disabled={busy || !manualReady}
                  onClick={() => void run('request', {
                    summary: manual.summary,
                    proposed_action: manual.proposed_action,
                    risk_summary: manual.risk_summary,
                    evidence_node_ids: manual.evidence_node_ids
                      .split(',')
                      .map((item) => item.trim())
                      .filter(Boolean),
                  })}
                >
                  <CanvasIcon name="approval" />
                  {text.approvalOpenRequest}
                </button>
              </div>
            </details>
          </>
        ) : (
          <article className="canvas-approval-request-card">
            <h4>{request.question}</h4>
            <dl>
              <div><dt>{text.approvalSummary}</dt><dd dir="auto">{request.summary}</dd></div>
              <div><dt>{text.approvalProposedAction}</dt><dd dir="auto">{request.proposed_action}</dd></div>
              <div><dt>{text.approvalRisks}</dt><dd dir="auto">{request.risk_summary}</dd></div>
            </dl>
          </article>
        )}

        {request && ['waiting', 'escalated'].includes(evaluation.status) ? (
          <div className="canvas-approval-next-steps">
            {evaluation.next_slots.map((slot) => {
              const dispatch = currentDispatches.find((record) => (
                record.approver_slot_id === slot.slot_id
                && record.request_revision === request.revision
                && record.proposal_hash === request.proposal_hash
              ));
              if (slot.principal_type === 'agent') {
                return (
                  <div key={slot.slot_id} className="canvas-approval-agent-step">
                    <strong>{text.approvalAgentReview}: {slot.principal_id || text.approvalSelectAgent}</strong>
                    {dispatch?.status === 'unknown' ? (
                      <p className="canvas-approval-alert">{text.approvalDispatchUnknown}</p>
                    ) : null}
                    {dispatch?.status === 'failed' ? (
                      <p className="canvas-approval-alert is-danger">{text.approvalDispatchFailed}</p>
                    ) : null}
                    <button
                      type="button"
                      data-ui-variant="primary"
                      disabled={
                        busy
                        || !slot.principal_id
                        || Boolean(dispatch && dispatch.status !== 'failed')
                      }
                      onClick={() => void run('dispatch_approver', { slotId: slot.slot_id })}
                    >
                      <CanvasIcon name="send" />
                      {dispatch?.status === 'failed'
                        ? text.approvalRetryAgent
                        : dispatch
                          ? text.approvalWaitingForAgent
                          : text.approvalRequestAgentReview}
                    </button>
                  </div>
                );
              }
              return (
                <div key={slot.slot_id} className="canvas-approval-human-step">
                  <strong>{text.approvalHumanDecision}</strong>
                  <label>
                    <span>{text.approvalRationale}</span>
                    <textarea
                      value={rationale}
                      onChange={(event) => setRationale(event.target.value)}
                    />
                  </label>
                  <label className="canvas-approval-confirm">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(event) => setConfirmed(event.target.checked)}
                    />
                    <span>{text.approvalExplicitConfirm}</span>
                  </label>
                  <div className="canvas-approval-decision-actions">
                    <button
                      type="button"
                      data-ui-variant="primary"
                      disabled={busy || !confirmed}
                      onClick={() => void run('decide', {
                        outcome: 'approve',
                        rationale,
                        confirmed: true,
                      })}
                    >
                      {text.approvalApprove}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !rationale.trim()}
                      onClick={() => void run('decide', {
                        outcome: 'changes_requested',
                        rationale,
                      })}
                    >
                      {text.approvalRequestChanges}
                    </button>
                    <button
                      type="button"
                      data-ui-variant="danger"
                      disabled={busy || !rationale.trim()}
                      onClick={() => void run('decide', { outcome: 'reject', rationale })}
                    >
                      {text.approvalReject}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {shouldPoll ? (
          <button type="button" disabled={busy} onClick={() => void run('sync')}>
            <CanvasIcon name="reload" />
            {text.approvalSync}
          </button>
        ) : null}
        {actionState?.status === 'error' ? (
          <p className="canvas-approval-alert is-danger" role="alert">
            {text.approvalActionFailed} ({actionState.code})
          </p>
        ) : null}
      </ApprovalSection>

      {request || approvalHistory.length ? (
        <ApprovalSection defaultOpen={evaluation.decisions.length > 0} title={text.approvalDecisionHistory}>
          {request ? <DecisionHistory decisions={evaluation.decisions} text={text} /> : null}
          {approvalHistory.length ? (
            <div className="canvas-approval-history">
              <strong>{text.approvalPreviousCycles}</strong>
              {[...approvalHistory].reverse().map((cycle) => (
                <article key={`${cycle.request.request_id}-${cycle.closed_at}`}>
                  <header>
                    <span>{statusLabel(text, cycle.final_status)}</span>
                    <time dateTime={cycle.closed_at}>{cycle.closed_at}</time>
                  </header>
                  <p dir="auto">{cycle.request.summary}</p>
                  <DecisionHistory decisions={cycle.decisions || []} text={text} />
                </article>
              ))}
            </div>
          ) : null}
          {request && !['waiting', 'escalated'].includes(evaluation.status) ? (
            <>
              <p className="canvas-inspector-note">
                {evaluation.status === 'approved'
                  ? text.approvalDownstreamUnlocked
                  : text.approvalDownstreamBlocked}
              </p>
              <button type="button" disabled={busy} onClick={() => void run('reset')}>
                <CanvasIcon name="reload" />
                {text.approvalPrepareNext}
              </button>
            </>
          ) : null}
        </ApprovalSection>
      ) : null}
    </>
  );
}
