import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';

import CanvasIcon from '../CanvasIcon.jsx';
import {
  issueCanvasAgentGrant,
  listCanvasAgentGrants,
  revokeCanvasAgentGrant,
} from '../canvasApi.js';

const OPERATION_OPTIONS = Object.freeze([
  ['discover', 'grantOperationDiscover'],
  ['read', 'grantOperationRead'],
  ['propose', 'grantOperationPropose'],
  ['handoff', 'grantOperationHandoff'],
  ['approval', 'grantOperationApproval'],
  ['source', 'grantOperationSource'],
]);

function grantScopeLabel(text, kind) {
  if (kind === 'selection') return text.grantScopeSelection || text.grantScopeWhole || '';
  return text.grantScopeWhole || '';
}

function grantOperationLabel(text, value) {
  const option = OPERATION_OPTIONS.find(([item]) => item === value);
  return option ? (text[option[1]] || value) : value;
}

function grantState(grant) {
  if (grant.revoked_at) return 'revoked';
  if (Date.parse(grant.expires_at) <= Date.now()) return 'expired';
  return 'active';
}

function dateTime(value, locale) {
  try {
    return new Intl.DateTimeFormat(locale || 'en', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(value));
  } catch {
    return String(value || '');
  }
}

export default function CanvasAccessGrantDialog({
  agents,
  canvasId,
  locale,
  onClose,
  returnFocusRef,
  selectedNodeIds,
  text,
}) {
  const titleId = useId();
  const dialogRef = useRef(null);
  const [agentId, setAgentId] = useState('');
  const [scopeKind, setScopeKind] = useState('summary');
  const [operations, setOperations] = useState(['discover', 'read']);
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [grants, setGrants] = useState([]);
  const [state, setState] = useState('loading');
  const [error, setError] = useState(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const availableAgents = useMemo(
    () => agents.filter((agent) => agent.isActive !== false),
    [agents],
  );

  const refresh = async () => {
    setState('loading');
    try {
      const result = await listCanvasAgentGrants(canvasId);
      setGrants(result.grants || []);
      setError(null);
      setState('ready');
    } catch (nextError) {
      setError(nextError);
      setState('error');
    }
  };

  useEffect(() => {
    setAgentId((current) => current || availableAgents[0]?.id || '');
  }, [availableAgents]);

  useEffect(() => {
    void refresh();
  }, [canvasId]);

  useEffect(() => {
    const previousFocus = globalThis.document?.activeElement;
    const dialog = dialogRef.current;
    const selector = [
      'button:not([disabled])',
      'select:not([disabled])',
      'input:not([disabled])',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',');
    const focusable = () => [...(dialog?.querySelectorAll(selector) || [])];
    (focusable()[0] || dialog)?.focus?.();
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && stateRef.current !== 'saving') {
        event.preventDefault();
        onClose?.();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (!items.length) return;
      const first = items[0];
      const last = items.at(-1);
      if (event.shiftKey && globalThis.document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && globalThis.document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    dialog?.addEventListener('keydown', onKeyDown);
    return () => {
      dialog?.removeEventListener('keydown', onKeyDown);
      (returnFocusRef?.current || previousFocus)?.focus?.();
    };
  }, [onClose, returnFocusRef]);

  const toggleOperation = (operation) => {
    setOperations((current) => (
      current.includes(operation)
        ? current.filter((item) => item !== operation)
        : [...current, operation]
    ));
  };

  const issue = async () => {
    setState('saving');
    try {
      await issueCanvasAgentGrant({
        canvasId,
        principalId: agentId,
        scope: scopeKind === 'selection'
          ? { kind: 'selection', node_ids: selectedNodeIds }
          : { kind: scopeKind },
        operations,
        expiresAt: new Date(Date.now() + durationMinutes * 60_000).toISOString(),
      });
      await refresh();
    } catch (nextError) {
      setError(nextError);
      setState('error');
    }
  };

  const revoke = async (grantId) => {
    setState('saving');
    try {
      await revokeCanvasAgentGrant(grantId);
      await refresh();
    } catch (nextError) {
      setError(nextError);
      setState('error');
    }
  };

  return (
    <div className="canvas-dialog-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="canvas-dialog canvas-grant-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header>
          <strong id={titleId}>{text.grantTitle}</strong>
          <button
            type="button"
            data-ui-variant="quiet"
            aria-label={text.close}
            disabled={state === 'saving'}
            onClick={onClose}
          >
            <CanvasIcon name="close" />
          </button>
        </header>
        <p className="canvas-grant-intro">{text.grantIntro}</p>
        <div className="canvas-grant-form">
          <label>
            <span>{text.grantAgent}</span>
            <select
              value={agentId}
              disabled={state === 'saving'}
              onChange={(event) => setAgentId(event.target.value)}
            >
              {availableAgents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.displayName || agent.name || agent.id}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>{text.grantScope}</span>
            <select
              value={scopeKind}
              disabled={state === 'saving'}
              onChange={(event) => setScopeKind(event.target.value)}
            >
              <option value="summary">{text.grantScopeSummary}</option>
              <option value="selection" disabled={!selectedNodeIds.length}>
                {text.grantScopeSelection}
              </option>
              <option value="whole">{text.grantScopeWhole}</option>
            </select>
            {!selectedNodeIds.length ? <small>{text.grantSelectionHint}</small> : null}
            <small className="canvas-grant-scope-safety">{text.grantScopeSafety}</small>
          </label>
          <fieldset className="canvas-grant-operations">
            <legend>{text.grantOperations}</legend>
            {OPERATION_OPTIONS.map(([operation, labelKey]) => (
              <label key={operation}>
                <input
                  type="checkbox"
                  checked={operations.includes(operation)}
                  disabled={state === 'saving'}
                  onChange={() => toggleOperation(operation)}
                />
                <span>{text[labelKey]}</span>
              </label>
            ))}
          </fieldset>
          <label>
            <span>{text.grantDuration}</span>
            <select
              value={durationMinutes}
              disabled={state === 'saving'}
              onChange={(event) => setDurationMinutes(Number(event.target.value))}
            >
              <option value={30}>{text.grantDuration30}</option>
              <option value={120}>{text.grantDuration120}</option>
              <option value={1440}>{text.grantDuration1440}</option>
            </select>
          </label>
          <button
            type="button"
            data-ui-variant="primary"
            disabled={
              state === 'saving'
              || !agentId
              || !operations.length
              || (scopeKind === 'selection' && !selectedNodeIds.length)
            }
            onClick={() => void issue()}
          >
            <CanvasIcon name="lock" />
            {state === 'saving' ? text.grantSaving : text.grantIssue}
          </button>
        </div>
        {error ? (
          <p className="canvas-inspector-status is-failed" role="alert">
            {text.grantActionFailed}
          </p>
        ) : null}
        <section className="canvas-grant-existing" aria-label={text.grantExisting}>
          <h3>{text.grantExisting}</h3>
          {state === 'loading' ? <p role="status">{text.grantLoading}</p> : null}
          {state !== 'loading' && !grants.length ? <p>{text.grantEmpty}</p> : null}
          <ul>
            {grants.map((grant) => {
              const status = grantState(grant);
              return (
                <li key={grant.grant_id}>
                  <div>
                    <strong>{grant.principal_id}</strong>
                    <span>{text[`grantStatus_${status}`]}</span>
                  </div>
                  <small>
                    {grantScopeLabel(text, grant.scope.kind)}
                    {' · '}
                    {grant.operations.map((operation) => grantOperationLabel(text, operation)).join('、')}
                    {' · '}
                    {dateTime(grant.expires_at, locale)}
                  </small>
                  {status === 'active' ? (
                    <button
                      type="button"
                      disabled={state === 'saving'}
                      onClick={() => void revoke(grant.grant_id)}
                    >
                      {text.grantRevoke}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
        <footer>
          <button
            type="button"
            data-ui-variant="quiet"
            disabled={state === 'saving'}
            onClick={onClose}
          >
            {text.close}
          </button>
        </footer>
      </section>
    </div>
  );
}
