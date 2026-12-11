import { useEffect, useMemo, useState } from 'react';

const SLOW_CONNECTION_MS = 8_000;

function formatText(template, values = {}) {
  return String(template || '').replace(/\{([^}]+)\}/gu, (_match, key) => values[key] ?? '');
}

function phaseText(transition, ui) {
  if (transition.phase === 'loading') return ui.connectionSwitchLoading;
  if (transition.phase === 'preparing') return ui.connectionSwitchPreparing;
  return ui.connectionSwitchConnecting;
}

/**
 * Non-blocking status for a HASHI connection transition. Only backend-bound
 * operations need to observe the changing connection generation; Canvas,
 * local desktop, Minato and settings must remain interactive.
 */
export default function HashiConnectionTransition({
  transition,
  ui,
  onRetry,
  onReturn,
}) {
  const [slow, setSlow] = useState(false);
  const failed = transition?.status === 'failed';
  const values = useMemo(() => ({
    target: transition?.targetLabel || transition?.targetId || 'HASHI',
    previous: transition?.previousLabel || transition?.previousId || 'HASHI',
  }), [transition]);


  useEffect(() => {
    setSlow(false);
    if (!transition || failed) return undefined;
    const elapsed = Math.max(0, Date.now() - Number(transition.startedAt || Date.now()));
    const timer = setTimeout(() => setSlow(true), Math.max(0, SLOW_CONNECTION_MS - elapsed));
    return () => clearTimeout(timer);
  }, [failed, transition?.attempt, transition?.startedAt]);

  if (!transition) return null;
  return (
    <section
      className={`hashi-connection-transition is-${failed ? 'failed' : transition.phase || 'connecting'}`}
      role="status"
      aria-live="polite"
      aria-labelledby="hashi-transition-title"
      aria-describedby="hashi-transition-detail"
    >
      <div className="hashi-transition-card">
        <div className="hashi-transition-mark" aria-hidden="true">橋</div>
        <div className="hashi-transition-route" aria-hidden="true">
          <span className="hashi-transition-endpoint">{values.previous}</span>
          <span className="hashi-transition-line"><i /></span>
          <span className="hashi-transition-endpoint is-target">{values.target}</span>
        </div>
        <h2 id="hashi-transition-title">
          {formatText(
            failed ? ui.connectionSwitchFailed : ui.connectionSwitchTitle,
            values,
          )}
        </h2>
        <p id="hashi-transition-detail" className="hashi-transition-detail" role="status" aria-live="polite">
          {failed
            ? formatText(
              transition.rollbackReady
                ? ui.connectionSwitchFailedDetail
                : ui.connectionSwitchRecoveryFailed,
              values,
            )
            : phaseText(transition, ui)}
        </p>
        {!failed ? (
          <div className="hashi-transition-progress" aria-hidden="true"><i /></div>
        ) : null}
        {!failed && slow ? <p className="hashi-transition-slow">{ui.connectionSwitchSlow}</p> : null}
        {failed ? (
          <div className="hashi-transition-actions">
            <button type="button" data-ui-variant="primary" onClick={onRetry}>
              {ui.connectionSwitchRetry}
            </button>
            <button type="button" data-ui-variant="secondary" onClick={onReturn}>
              {formatText(ui.connectionSwitchReturn, values)}
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
