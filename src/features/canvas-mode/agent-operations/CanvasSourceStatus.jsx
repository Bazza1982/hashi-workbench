import {
  useEffect,
  useState,
} from 'react';

import CanvasIcon from '../CanvasIcon.jsx';
import CanvasSidePanel from '../CanvasSidePanel.jsx';

function sourceStateText(text, state) {
  return text[`sourceState_${state}`] || state;
}

export default function CanvasSourceStatus({
  binding,
  error,
  onCheck,
  onClose,
  onDetach,
  resize,
  state,
  text,
}) {
  const [confirmDetach, setConfirmDetach] = useState(false);

  useEffect(() => {
    setConfirmDetach(false);
  }, [binding?.binding_id, binding?.sync_state]);

  return (
    <CanvasSidePanel
      badge={sourceStateText(text, binding?.sync_state || 'detached')}
      className="canvas-source-panel"
      icon="branch"
      onClose={onClose}
      resize={resize}
      text={text}
      title={text.sourceStatusTitle}
    >
      {!binding || binding.sync_state === 'detached' ? (
        <p className="canvas-inspector-empty">{text.sourceDetached}</p>
      ) : (
        <>
          <p className="canvas-source-intro">{text.sourceIntro}</p>
          <dl className="canvas-source-details">
            <div>
              <dt>{text.sourceSystem}</dt>
              <dd>{binding.source?.system || '—'}</dd>
            </div>
            <div>
              <dt>{text.sourceKind}</dt>
              <dd>{binding.source?.kind || '—'}</dd>
            </div>
            <div>
              <dt>{text.sourceId}</dt>
              <dd className="is-mono">{binding.source?.id || '—'}</dd>
            </div>
            <div>
              <dt>{text.sourceRevision}</dt>
              <dd className="is-mono">{binding.source?.revision || '—'}</dd>
            </div>
            <div>
              <dt>{text.sourceAdapter}</dt>
              <dd>{binding.adapter?.id || '—'}</dd>
            </div>
            <div>
              <dt>{text.sourceSyncState}</dt>
              <dd>{sourceStateText(text, binding.sync_state)}</dd>
            </div>
          </dl>
          {binding.sync_state === 'stale' ? (
            <p className="canvas-approval-alert" role="status">{text.sourceStaleHelp}</p>
          ) : null}
          {binding.sync_state === 'source_unavailable' ? (
            <p className="canvas-approval-alert is-danger" role="alert">
              {text.sourceUnavailableHelp}
            </p>
          ) : null}
          {error ? (
            <p className="canvas-inspector-status is-failed" role="alert">
              {text.sourceActionFailed}{error.code ? ` (${error.code})` : ''}
            </p>
          ) : null}
          <div className="canvas-source-actions">
            <button
              type="button"
              disabled={['checking', 'detaching'].includes(state)}
              onClick={() => void onCheck().catch(() => undefined)}
            >
              <CanvasIcon name="reload" />
              {state === 'checking' ? text.sourceChecking : text.sourceCheck}
            </button>
          </div>
          <label className="canvas-source-detach-confirm">
            <input
              type="checkbox"
              checked={confirmDetach}
              disabled={state === 'detaching'}
              onChange={(event) => setConfirmDetach(event.target.checked)}
            />
            <span>{text.sourceDetachConfirm}</span>
          </label>
          <button
            type="button"
            data-ui-variant="danger"
            disabled={!confirmDetach || state === 'detaching'}
            onClick={() => void onDetach().catch(() => undefined)}
          >
            <CanvasIcon name="branch" />
            {state === 'detaching' ? text.sourceDetaching : text.sourceDetach}
          </button>
          <p className="canvas-proposal-safety">{text.sourceSafety}</p>
        </>
      )}
    </CanvasSidePanel>
  );
}
