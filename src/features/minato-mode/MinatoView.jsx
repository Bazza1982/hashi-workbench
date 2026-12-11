import { formatMinatoText } from './minatoText.js';
import { minatoStatusGroup } from './minatoPolicy.js';

const VIEW_TITLES = Object.freeze({
  current_objective: 'viewCurrentObjective',
  shimanto_chapters: 'viewShimantoChapters',
  approval_queue: 'viewApprovalQueue',
  agent_party: 'viewAgentParty',
  workflow_library: 'viewWorkflowLibrary',
  workflow_runs: 'viewWorkflowRuns',
  canvas_library: 'viewCanvasLibrary',
  artefact_inventory: 'viewArtefactInventory',
  activity_timeline: 'viewActivityTimeline',
  change_proposals: 'viewChangeProposals',
});

function statusText(group, text) {
  return group ? text[group] || group : '';
}

function itemMetadata(viewKind, item, text) {
  const metadata = item.metadata || {};
  if (viewKind === 'agent_party') return metadata.backend || '';
  if (viewKind === 'approval_queue') return metadata.canvas_title || '';
  if (viewKind === 'workflow_library') return metadata.source_kind || '';
  if (viewKind === 'workflow_runs') {
    return [
      `${metadata.completed_step_count || 0}/${metadata.step_count || 0} · ${metadata.mode || ''}`,
      metadata.run_id ? `${text.workflowRunId}: ${metadata.run_id}` : '',
      metadata.package_sha256 ? `${text.workflowPackage}: ${metadata.package_sha256}` : '',
    ].filter(Boolean).join(' · ');
  }
  if (viewKind === 'canvas_library') {
    return [
      formatMinatoText(text.nodes, { count: metadata.node_count || 0 }),
      formatMinatoText(text.revision, { revision: metadata.revision || 0 }),
    ].join(' · ');
  }
  if (viewKind === 'artefact_inventory') {
    return [
      metadata.artefact_type,
      metadata.revision
        ? formatMinatoText(text.revision, { revision: metadata.revision })
        : '',
    ].filter(Boolean).join(' · ');
  }
  if (viewKind === 'activity_timeline' && metadata.actor) {
    return formatMinatoText(text.actor, { actor: metadata.actor });
  }
  if (viewKind === 'shimanto_chapters' && metadata.compatibility_projection) {
    return text.compatibilityChapter;
  }
  return '';
}

function actionText(action, text) {
  if (action.operation_id === 'minato.navigate.open_canvas') return text.openCanvas;
  if (action.operation_id === 'minato.navigate.open_chat') return text.openChat;
  if (action.operation_id === 'minato.navigate.open_workbench') return text.openWorkbench;
  if (action.operation_id?.endsWith('.apply')) return text.approveProposal;
  if (action.operation_id?.endsWith('.discard')) return text.discardProposal;
  return text.runAction;
}

function MinatoItem({ item, language, onAction, text, viewKind }) {
  const status = minatoStatusGroup(viewKind, item.status);
  const metadata = itemMetadata(viewKind, item, text);
  let timestamp = '';
  if (item.timestamp) {
    try {
      timestamp = new Intl.DateTimeFormat(language, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(item.timestamp));
    } catch {
      timestamp = '';
    }
  }
  return (
    <li className="minato-item" data-status={status || undefined}>
      <div className="minato-item-heading">
        <span className="minato-item-title">
          {viewKind === 'agent_party' && item.metadata?.emoji ? (
            <span className="minato-agent-emoji" aria-hidden="true">{item.metadata.emoji}</span>
          ) : null}
          {item.title}
        </span>
        {status ? <span className="minato-status">{statusText(status, text)}</span> : null}
      </div>
      {item.summary ? <p className="minato-item-summary">{item.summary}</p> : null}
      {metadata || timestamp ? (
        <p className="minato-item-meta">
          {[metadata, timestamp].filter(Boolean).join(' · ')}
        </p>
      ) : null}
      {item.actions?.length ? (
        <div className="minato-item-actions">
          {item.actions.map((record) => (
            <button
              key={record.id}
              type="button"
              data-ui-variant="quiet"
              onClick={() => onAction(record, item.title)}
            >
              {actionText(record, text)}
            </button>
          ))}
        </div>
      ) : null}
    </li>
  );
}

export default function MinatoView({ language, onAction, text, view }) {
  const title = text[VIEW_TITLES[view.kind]] || text.unknownView;
  return (
    <section
      className="minato-view"
      data-minato-view={view.kind}
      data-ui-state={view.state === 'degraded' ? 'warning' : undefined}
      data-emphasis={view.emphasized ? 'true' : undefined}
      aria-labelledby={`minato-view-${view.id}`}
    >
      <div className="minato-view-heading">
        <h2 id={`minato-view-${view.id}`}>{title}</h2>
        <span className="minato-scope">
          {view.scope === 'workspace' ? text.scopeWorkspace : text.scopeProject}
        </span>
      </div>
      {view.items.length ? (
        <ul className="minato-item-list">
          {view.items.map((item) => (
            <MinatoItem
              key={item.id}
              item={item}
              language={language}
              onAction={onAction}
              text={text}
              viewKind={view.kind}
            />
          ))}
        </ul>
      ) : <p className="minato-empty">{text.empty}</p>}
    </section>
  );
}
