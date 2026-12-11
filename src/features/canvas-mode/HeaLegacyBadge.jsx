import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Minimal legacy-HEA discovery entry for a Canvas that has NO HAL node.
 *
 * This is intentionally not a panel: it is a small badge that surfaces the
 * count of still-enabled legacy rules and offers only a pause action. Full
 * migration lives in the HAL node's inspector panel.
 */
export default function HeaLegacyBadge({ canvasId, text }) {
  // rules === null means "unknown / not yet loaded"; a failed GET must never be
  // painted as an empty list (which would falsely read as "zero rules").
  const [rules, setRules] = useState(null);
  const [state, setState] = useState('idle'); // idle | loading | ok | error
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState(null);
  const mountedRef = useRef(true);
  const requestSeq = useRef(0);
  const canvasIdRef = useRef(canvasId);
  const refreshRef = useRef(async () => {});

  canvasIdRef.current = canvasId;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const refresh = useCallback(async () => {
    // Invalidate any in-flight request up front (including a switch to an empty
    // Canvas) so a late-arriving response can never repaint the previous
    // Canvas's data.
    const seq = ++requestSeq.current;
    if (!canvasId) {
      setRules(null);
      setState('idle');
      setError(null);
      return;
    }
    setState('loading');
    setError(null);
    setRules(null);
    try {
      const response = await fetch(
        `/api/event-automations?canvas_id=${encodeURIComponent(canvasId)}`,
        { headers: { Accept: 'application/json' } },
      );
      const body = await response.json().catch(() => null);
      if (!mountedRef.current || seq !== requestSeq.current) return;
      if (!response.ok || !body?.ok) {
        setState('error');
        setRules(null);
        setError(body?.error_code || body?.detail || text.halHeaUnknown);
        return;
      }
      setState('ok');
      setRules(Array.isArray(body?.rules) ? body.rules : []);
    } catch {
      if (!mountedRef.current || seq !== requestSeq.current) return;
      setState('error');
      setRules(null);
      setError(text.halNetworkFailed);
    }
  }, [canvasId, text.halHeaUnknown, text.halNetworkFailed]);

  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  useEffect(() => {
    // Reset transient state on every Canvas switch; a late-arriving response
    // from a previous Canvas is discarded via requestSeq.
    setOpen(false);
    setBusyId(null);
    setError(null);
    void refresh();
  }, [refresh]);

  const enabledRules = (rules || []).filter((rule) => rule.enabled);

  const pause = async (ruleId) => {
    const canvasAtStart = canvasIdRef.current;
    setBusyId(ruleId);
    setError(null);
    try {
      const response = await fetch(`/api/event-automations/${encodeURIComponent(ruleId)}/enabled`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      const body = await response.json().catch(() => null);
      // Only the Canvas the pause was started from may observe its outcome. A
      // late failure (or busy reset) after switching Canvas must never repaint
      // the current Canvas's error or busy state.
      const stillOnCanvas = mountedRef.current && canvasIdRef.current === canvasAtStart;
      if (!response.ok || !body?.ok) {
        if (stillOnCanvas) {
          setError(body?.error_code || body?.detail || text.halToggleFailed);
        }
        return;
      }
      // Refresh only when still on the same Canvas: a pause that completes after
      // the user switched Canvas must never repaint the old Canvas's rules over
      // the current Canvas. refreshRef always points at the LATEST refresh.
      if (stillOnCanvas) {
        await refreshRef.current();
      }
    } catch {
      if (mountedRef.current && canvasIdRef.current === canvasAtStart) {
        setError(text.halNetworkFailed);
      }
    } finally {
      if (mountedRef.current && canvasIdRef.current === canvasAtStart) {
        setBusyId(null);
      }
    }
  };

  if (state === 'idle' || state === 'loading') return null;
  if (state === 'error') {
    return (
      <div className="canvas-hea-badge" data-testid="canvas-hea-badge">
        <p className="canvas-hal-notice canvas-hal-notice-error" data-testid="canvas-hea-badge-error">
          {error}
        </p>
      </div>
    );
  }
  if (!enabledRules.length) return null;

  return (
    <div className="canvas-hea-badge" data-testid="canvas-hea-badge">
      <button
        type="button"
        className="canvas-inspector-list-button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        {text.halLegacyEnabled}: {enabledRules.length}
      </button>
      {error ? (
        <p className="canvas-hal-notice canvas-hal-notice-error" data-testid="canvas-hea-badge-error">
          {error}
        </p>
      ) : null}
      {open ? (
        <div className="canvas-hea-popover" data-testid="canvas-hea-popover">
          <ul className="canvas-hal-legacy">
            {enabledRules.map((rule) => (
              <li key={rule.rule_id} className="canvas-hal-legacy-rule">
                <span className="canvas-hal-legacy-meta">
                  {String(rule.prompt || rule.name || rule.rule_id || '').slice(0, 80)}
                </span>
                <button
                  type="button"
                  className="canvas-inspector-list-button"
                  onClick={() => void pause(rule.rule_id)}
                  disabled={busyId === rule.rule_id}
                >
                  {busyId === rule.rule_id ? text.halBusy : text.halDisableAction}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
