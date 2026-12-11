import {
  useEffect,
  useMemo,
  useState,
} from 'react';

import CanvasIcon from '../CanvasIcon.jsx';
import CanvasSidePanel from '../CanvasSidePanel.jsx';
import { formatCanvasText } from '../canvasText.js';

const CHANGE_GROUPS = Object.freeze([
  ['nodes_added', 'proposalNodesAdded'],
  ['nodes_updated', 'proposalNodesUpdated'],
  ['nodes_removed', 'proposalNodesRemoved'],
  ['nodes_moved', 'proposalNodesMoved'],
  ['edges_added', 'proposalEdgesAdded'],
  ['edges_updated', 'proposalEdgesUpdated'],
  ['edges_removed', 'proposalEdgesRemoved'],
  ['approval_configuration_changed', 'proposalApprovalsChanged'],
]);

function proposalStatusText(text, status) {
  return text[`proposalStatus_${status}`] || status;
}

function proposalRiskText(text, risk) {
  return text[`proposalRisk_${risk}`] || risk;
}

function changeLabel(change) {
  if (change?.after) return change.after.title || change.after.id;
  if (change?.title) return change.title;
  if (change?.id) return change.id;
  if (change?.source && change?.target) {
    return `${change.source} → ${change.target}`;
  }
  return String(change || '');
}

function proposalTime(value, locale) {
  try {
    return new Intl.DateTimeFormat(locale || 'en', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value));
  } catch {
    return String(value || '');
  }
}

function ProposalList({
  locale,
  proposals,
  selectedId,
  text,
  onSelect,
}) {
  if (!proposals.length) {
    return <p className="canvas-inspector-empty">{text.proposalEmpty}</p>;
  }
  return (
    <ul className="canvas-inspector-list canvas-proposal-list">
      {proposals.map((proposal) => (
        <li key={proposal.proposal_id}>
          <button
            type="button"
            className="canvas-inspector-list-button"
            aria-current={proposal.proposal_id === selectedId ? 'true' : undefined}
            onClick={() => onSelect(proposal.proposal_id)}
          >
            <CanvasIcon name="approval" />
            <span className="canvas-inspector-list-title">
              {proposal.content_available === false
                ? proposalStatusText(text, proposal.status)
                : proposal.summary || text.proposalUntitled}
            </span>
            <span className="canvas-inspector-list-meta">
              {proposalStatusText(text, proposal.status)}
              {' · '}
              {proposalRiskText(text, proposal.risk)}
              {' · '}
              {proposalTime(proposal.created_at, locale)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function DiffSummary({ diff, text }) {
  const counts = diff?.change_counts || {};
  return (
    <section className="canvas-proposal-diff" aria-label={text.proposalDiff}>
      <h3>{text.proposalDiff}</h3>
      <div className="canvas-proposal-counts">
        {CHANGE_GROUPS.map(([key, labelKey]) => (
          <span key={key}>
            <strong>{Number(counts[key] || 0)}</strong>
            {' '}
            {text[labelKey]}
          </span>
        ))}
      </div>
      {CHANGE_GROUPS.map(([key, labelKey]) => {
        const changes = Array.isArray(diff?.[key]) ? diff[key] : [];
        if (!changes.length) return null;
        return (
          <details className="canvas-inspector-section" key={key}>
            <summary>
              <span className="canvas-inspector-section-chevron" aria-hidden="true" />
              {formatCanvasText(text.proposalChangeGroup, {
                label: text[labelKey],
                count: changes.length,
              })}
            </summary>
            <div className="canvas-inspector-section-body">
              <ul className="canvas-proposal-change-list">
                {changes.map((change, index) => (
                  <li key={`${key}-${change?.id || change?.after?.id || index}`}>
                    {changeLabel(change)}
                  </li>
                ))}
              </ul>
            </div>
          </details>
        );
      })}
      {Array.isArray(diff?.warnings) && diff.warnings.length ? (
        <details className="canvas-inspector-section">
          <summary>
            <span className="canvas-inspector-section-chevron" aria-hidden="true" />
            {formatCanvasText(text.proposalWarnings, { count: diff.warnings.length })}
          </summary>
          <div className="canvas-inspector-section-body">
            <ul className="canvas-proposal-change-list">
              {diff.warnings.map((warning, index) => (
                <li key={`${warning?.code || 'warning'}-${index}`}>
                  {warning?.message_key || warning?.code || text.proposalWarning}
                </li>
              ))}
            </ul>
          </div>
        </details>
      ) : null}
    </section>
  );
}

export default function CanvasProposalReview({
  action,
  currentRevision,
  detail,
  error,
  locale,
  onApply,
  onClose,
  onDiscard,
  onPreview,
  onRebase,
  onSelect,
  proposals,
  resize,
  selectedId,
  state,
  text,
}) {
  const [confirmed, setConfirmed] = useState(false);
  const proposal = detail?.proposal || proposals.find(
    (candidate) => candidate.proposal_id === selectedId,
  ) || null;
  const pendingCount = proposals.filter((candidate) => (
    ['ready', 'conflicted'].includes(candidate.status)
  )).length;
  const revisionConflict = proposal
    && proposal.status === 'ready'
    && proposal.base_revision !== currentRevision;
  const canApply = proposal?.status === 'ready'
    && !revisionConflict
    && confirmed
    && !action;
  const canRebase = proposal
    && proposal.content_available !== false
    && ['ready', 'conflicted'].includes(proposal.status)
    && !action;
  const canDiscard = proposal
    && proposal.content_available !== false
    && ['ready', 'conflicted'].includes(proposal.status)
    && !action;
  const creator = useMemo(() => {
    if (!proposal?.created_by) return text.proposalUnknownCreator;
    return `${proposal.created_by.principal_type}: ${proposal.created_by.principal_id}`;
  }, [proposal, text]);

  useEffect(() => {
    setConfirmed(false);
  }, [proposal?.proposal_id, proposal?.compiled_change_hash]);

  useEffect(() => {
    onPreview?.(detail || null);
    return () => onPreview?.(null);
  }, [detail, onPreview]);

  return (
    <CanvasSidePanel
      badge={pendingCount ? String(pendingCount) : text.proposalNoneBadge}
      className="canvas-proposal-panel"
      icon="approval"
      onClose={onClose}
      resize={resize}
      text={text}
      title={text.agentProposals}
    >
      <p className="canvas-proposal-intro">{text.proposalIntro}</p>
      {state === 'loading' ? (
        <p className="canvas-inspector-empty" role="status">{text.proposalLoading}</p>
      ) : (
        <ProposalList
          locale={locale}
          onSelect={onSelect}
          proposals={proposals}
          selectedId={selectedId}
          text={text}
        />
      )}
      {error ? (
        <p className="canvas-inspector-status is-failed" role="alert">
          {text.proposalActionFailed}
          {error.code ? ` (${error.code})` : ''}
        </p>
      ) : null}
      {selectedId && state === 'loading-detail' ? (
        <p className="canvas-inspector-empty" role="status">{text.proposalLoadingDetail}</p>
      ) : null}
      {proposal && detail ? (
        <div className="canvas-proposal-detail">
          <div className="canvas-proposal-heading">
            <strong>
              {proposal.content_available === false
                ? proposalStatusText(text, proposal.status)
                : proposal.summary || text.proposalUntitled}
            </strong>
            <span className={`canvas-proposal-risk is-${proposal.risk}`}>
              {formatCanvasText(text.proposalRiskLabel, {
                risk: proposalRiskText(text, proposal.risk),
              })}
            </span>
          </div>
          <dl>
            <div>
              <dt>{text.proposalStatus}</dt>
              <dd>{proposalStatusText(text, proposal.status)}</dd>
            </div>
            <div>
              <dt>{text.proposalCreator}</dt>
              <dd>{creator}</dd>
            </div>
            <div>
              <dt>{text.proposalCreated}</dt>
              <dd>{proposalTime(proposal.created_at, locale)}</dd>
            </div>
            <div>
              <dt>{text.proposalBaseRevision}</dt>
              <dd>{proposal.base_revision}</dd>
            </div>
          </dl>
          {revisionConflict || proposal.status === 'conflicted' ? (
            <p className="canvas-inspector-status is-failed" role="status">
              {text.proposalRevisionConflict}
            </p>
          ) : null}
          <DiffSummary diff={proposal.diff} text={text} />
          {proposal.status === 'ready' ? (
            <label className="canvas-proposal-confirm">
              <input
                type="checkbox"
                checked={confirmed}
                disabled={Boolean(action) || revisionConflict}
                onChange={(event) => setConfirmed(event.target.checked)}
              />
              <span>
                {proposal.risk === 'high'
                  ? text.proposalConfirmHighRisk
                  : text.proposalConfirmApply}
              </span>
            </label>
          ) : null}
          <div className="canvas-proposal-actions">
            <button
              type="button"
              data-ui-variant="primary"
              disabled={!canApply}
              onClick={() => void onApply(proposal).catch(() => undefined)}
            >
              <CanvasIcon name="result" />
              {action === 'apply' ? text.proposalApplying : text.proposalApply}
            </button>
            <button
              type="button"
              disabled={!canRebase}
              onClick={() => void onRebase(proposal).catch(() => undefined)}
            >
              <CanvasIcon name="reload" />
              {action === 'rebase' ? text.proposalRebasing : text.proposalRebase}
            </button>
            <button
              type="button"
              disabled={!canDiscard}
              onClick={() => void onDiscard(proposal).catch(() => undefined)}
            >
              <CanvasIcon name="trash" />
              {action === 'discard' ? text.proposalDiscarding : text.proposalDiscard}
            </button>
          </div>
          <p className="canvas-proposal-safety">{text.proposalSafety}</p>
        </div>
      ) : null}
    </CanvasSidePanel>
  );
}
