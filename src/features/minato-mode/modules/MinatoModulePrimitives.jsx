import { formatMinatoText } from '../minatoText.js';
import { minatoStatusGroup } from '../minatoPolicy.js';

function actionText(action, operations, text) {
  if (action.operation_id === 'minato.navigate.open_canvas') return text.openCanvas;
  if (action.operation_id === 'minato.navigate.open_chat') return text.openChat;
  if (action.operation_id === 'minato.navigate.open_workbench') return text.openWorkbench;
  if (action.operation_id?.endsWith('.apply')) return text.approveProposal;
  if (action.operation_id?.endsWith('.discard')) return text.discardProposal;
  return operations.get(action.operation_id)?.title || text.runAction;
}

function itemMetadata(role, item, text) {
  const metadata = item.metadata || {};
  if (role === 'agent_party') return metadata.backend || '';
  if (role === 'approval_queue') return metadata.canvas_title || '';
  if (role === 'workflow_library') return metadata.source_kind || '';
  if (role === 'workflow_runs') {
    return [
      `${metadata.completed_step_count || 0}/${metadata.step_count || 0} · ${metadata.mode || ''}`,
      metadata.run_id ? `${text.workflowRunId}: ${metadata.run_id}` : '',
      metadata.package_sha256 ? `${text.workflowPackage}: ${metadata.package_sha256}` : '',
    ].filter(Boolean).join(' · ');
  }
  if (role === 'canvas_library') {
    return [
      formatMinatoText(text.nodes, { count: metadata.node_count || 0 }),
      formatMinatoText(text.revision, { revision: metadata.revision || 0 }),
    ].join(' · ');
  }
  if (role === 'artefact_inventory') {
    return [
      metadata.artefact_type,
      metadata.revision
        ? formatMinatoText(text.revision, { revision: metadata.revision })
        : '',
    ].filter(Boolean).join(' · ');
  }
  if (role === 'activity_timeline' && metadata.actor) {
    return formatMinatoText(text.actor, { actor: metadata.actor });
  }
  if (role === 'shimanto_chapters' && metadata.compatibility_projection) {
    return text.compatibilityChapter;
  }
  return '';
}

function formattedTimestamp(value, language) {
  if (!value) return '';
  try {
    return new Intl.DateTimeFormat(language, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value));
  } catch {
    return '';
  }
}

export function MinatoModuleActions({ actions, displayTitle, host, operations, text }) {
  if (!actions?.length) return null;
  return (
    <div className="minato-item-actions">
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          data-ui-variant="quiet"
          onClick={() => host.invoke(action.id, displayTitle)}
        >
          {actionText(action, operations, text)}
        </button>
      ))}
    </div>
  );
}

export function MinatoModuleItem({ children, item, language, module, host, operations, text }) {
  const status = minatoStatusGroup(module.semantic_role, item.status);
  const metadata = itemMetadata(module.semantic_role, item, text);
  const timestamp = formattedTimestamp(item.timestamp, language);
  return (
    <li className="minato-item" data-status={status || undefined}>
      <div className="minato-item-heading">
        <span className="minato-item-title">
          {module.semantic_role === 'agent_party' && item.metadata?.emoji ? (
            <span className="minato-agent-emoji" aria-hidden="true">{item.metadata.emoji}</span>
          ) : null}
          {item.title}
        </span>
        {status ? <span className="minato-status">{text[status] || status}</span> : null}
      </div>
      {item.summary ? <p className="minato-item-summary">{item.summary}</p> : null}
      {metadata || timestamp ? (
        <p className="minato-item-meta">{[metadata, timestamp].filter(Boolean).join(' · ')}</p>
      ) : null}
      <MinatoModuleActions
        actions={item.actions}
        displayTitle={item.title}
        host={host}
        operations={operations}
        text={text}
      />
      {children}
    </li>
  );
}

export function MinatoItemList({ ordered = false, ...props }) {
  const List = ordered ? 'ol' : 'ul';
  const items = Array.isArray(props.module?.payload?.items) ? props.module.payload.items : [];
  if (!items.length) return <p className="minato-empty">{props.text.empty}</p>;
  return (
    <List className="minato-item-list">
      {items.map((item, index) => (
        <MinatoModuleItem key={item?.id || `item-${index}`} item={item} {...props} />
      ))}
    </List>
  );
}
