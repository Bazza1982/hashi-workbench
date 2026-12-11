import { createPortal } from 'react-dom';
import { rebootOperationNeedsObservation } from '../workbench-runtime/rebootOperationObserver.js';
import { useEffect, useId, useRef, useState } from 'react';
import { rebootOperationProgressLabel, rebootRemoteCatchUpProblem } from '../workbench-runtime/rebootOperationPolicy.js';

function interpolate(text, values = {}) {
  return Object.entries(values).reduce(
    (result, [key, value]) => result.replaceAll(`{${key}}`, String(value ?? '')),
    String(text || ''),
  );
}

/** Explicit operational controls; confirmation precedes one exact controller write. */
export default function InstanceRestartActions({
  ui,
  instanceLabel = 'HASHI',
  restartAction = null,
  restartProgress = null,
  canHotRestart = false,
  canColdRestart = false,
  onRestart,
  compact = false,
}) {
  const titleId = useId();
  const dialogTitleId = useId();
  const dialogDescriptionId = useId();
  const cancelRef = useRef(null);
  const openerRef = useRef(null);
  const pendingRef = useRef(false);
  const [dialogAction, setDialogAction] = useState(null);
  const [localBusy, setLocalBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = localBusy || Boolean(restartAction)
    || Boolean(restartProgress && rebootOperationNeedsObservation(restartProgress));
  const operationPhase = rebootOperationProgressLabel(restartProgress);
  const workingLabel = operationPhase
    ? interpolate(ui.restartProgress || ui.restartWorking, { phase: operationPhase })
    : ui.restartWorking;
  // The Remote can stay behind a finished reboot. This is the panel where it is
  // restarted, so the settled sub-result is stated here instead of staying in
  // the receipt's warnings.
  const remoteProblem = rebootRemoteCatchUpProblem(restartProgress);

  useEffect(() => {
    if (dialogAction) cancelRef.current?.focus();
  }, [dialogAction]);

  const closeDialog = () => {
    if (pendingRef.current || busy) return;
    setDialogAction(null);
    setFailed(false);
    queueMicrotask(() => openerRef.current?.focus());
  };

  const openDialog = (action, event) => {
    if (busy) return;
    openerRef.current = event.currentTarget;
    setFailed(false);
    setDialogAction(action);
  };

  const execute = async () => {
    if (!dialogAction || pendingRef.current || busy || typeof onRestart !== 'function') return;
    pendingRef.current = true;
    setLocalBusy(true);
    setFailed(false);
    try {
      await onRestart(dialogAction);
      setDialogAction(null);
      queueMicrotask(() => openerRef.current?.focus());
    } catch (_error) {
      setFailed(true);
    } finally {
      pendingRef.current = false;
      setLocalBusy(false);
    }
  };

  const dialogIsHot = dialogAction === 'hot';
  const confirmTitle = dialogIsHot ? ui.hotRestartConfirmTitle : ui.coldRestartConfirmTitle;
  const confirmEffect = interpolate(
    dialogIsHot ? ui.hotRestartConfirmEffect : ui.coldRestartConfirmEffect,
    { instance: instanceLabel },
  );
  const confirmLabel = dialogIsHot ? ui.restartConfirmHot : ui.restartConfirmCold;
  const portalTarget = typeof document === 'undefined'
    ? null
    : document.querySelector('.app') || document.body;

  const dialog = dialogAction ? (
    <div
      className="instance-restart-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) closeDialog();
      }}
    >
      <section
        className="instance-restart-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={dialogTitleId}
        aria-describedby={dialogDescriptionId}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            closeDialog();
          }
        }}
      >
        <div className="instance-restart-dialog-copy">
          <h2 id={dialogTitleId}>{confirmTitle}</h2>
          <p id={dialogDescriptionId}>{confirmEffect}</p>
          <p className="instance-restart-target">
            {ui.restartTarget}: <strong>{instanceLabel}</strong>
          </p>
          {failed ? <p className="instance-restart-error" role="alert">{ui.restartFailed}</p> : null}
        </div>
        <div className="instance-restart-dialog-actions">
          <button ref={cancelRef} type="button" data-ui-variant="secondary"
            onClick={closeDialog} disabled={busy}>
            {ui.restartCancel}
          </button>
          <button type="button" data-ui-variant={dialogIsHot ? 'secondary' : 'danger'}
            className={dialogIsHot ? 'instance-restart-hot' : 'instance-restart-cold'}
            onClick={() => void execute()} disabled={busy}>
            {busy ? workingLabel : confirmLabel}
          </button>
        </div>
      </section>
    </div>
  ) : null;

  return (
    <section className={`instance-restart-actions${compact ? ' is-compact' : ''}`} aria-labelledby={titleId}>
      <div className="instance-restart-copy">
        <h2 id={titleId}>{ui.instanceActions}</h2>
        {!compact ? <p>{ui.instanceActionsHint}</p> : null}
      </div>
      <div className="instance-restart-buttons">
        <button type="button" data-ui-variant="secondary" className="instance-restart-hot"
          disabled={busy || !canHotRestart}
          title={canHotRestart ? ui.hotRestartTitle : ui.restartUnavailable}
          onClick={(event) => openDialog('hot', event)}>
          {restartAction === 'hot' ? workingLabel : ui.hotRestart}
        </button>
        <button type="button" data-ui-variant="danger" className="instance-restart-cold"
          disabled={busy || !canColdRestart}
          title={canColdRestart ? ui.coldRestartTitle : ui.restartUnavailable}
          onClick={(event) => openDialog('cold', event)}>
          {restartAction === 'cold' ? workingLabel : ui.coldRestart}
        </button>
      </div>
      {remoteProblem ? <p className="instance-restart-error" role="status">
        {remoteProblem === 'failed' ? ui.restartRemoteFailed : ui.restartRemoteUnconfirmed}
      </p> : null}
      {portalTarget && dialog ? createPortal(dialog, portalTarget) : null}
    </section>
  );
}
