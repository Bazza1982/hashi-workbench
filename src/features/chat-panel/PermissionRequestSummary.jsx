import { useState } from 'react';

/** Read-only projection. Nothing here creates or classifies authority choices. */
export function PermissionRequestSummary({ summary, ui, compact = false }) {
  const [copied, setCopied] = useState('');
  const [copyFailed, setCopyFailed] = useState(false);
  if (summary?.version !== 1 || !Array.isArray(summary.resources)) return null;
  return <div className="permission-summary">
    {copyFailed ? <p role="status">{ui.copyFailed}</p> : null}
    {!compact && typeof summary.purpose === 'string' && summary.purpose ? <p className="permission-purpose">{summary.purpose}</p> : null}
    <ul className="permission-resources">
      {(compact ? summary.resources.slice(0, 1) : summary.resources).map((resource, index) => {
        if (typeof resource.resource !== 'string' || !Array.isArray(resource.actions)) return null;
        return <li key={index}>
          <strong>{resource.name || resource.resource}{compact && summary.resources.length > 1 ? ` +${summary.resources.length - 1}` : ''}</strong>
          <span>{resource.actions.map(action => ui.actions[action] || action).join(' · ')}</span>
          {!compact ? <details><summary>{ui.location}</summary>
            <code>{resource.resource}</code>
            <button type="button" data-ui-variant="quiet" onClick={async () => {
              try { await navigator.clipboard.writeText(resource.resource); setCopied(resource.resource); setCopyFailed(false); }
              catch { setCopied(''); setCopyFailed(true); }
            }}>{copied === resource.resource ? ui.copied : ui.copy}</button>
          </details> : null}
        </li>;
      })}
    </ul>
    {!compact && summary.resources.some(resource => resource.actions?.includes('write'))
      ? <p className="permission-warning">{ui.writeWarning}</p> : null}
    {!compact ? <details className="permission-identifiers"><summary>{ui.details}</summary>
      <code>{summary.task_id}</code>
    </details> : null}
  </div>;
}
