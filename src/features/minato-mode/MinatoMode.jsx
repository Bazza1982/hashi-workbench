import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { emitDebugUiEvent } from '../../uiObservability.js';
import { createBrowserCorrelationId } from '../../browserId.js';
import MinatoConsole from './MinatoConsole.jsx';
import MinatoView from './MinatoView.jsx';
import MinatoModuleHost from './modules/MinatoModuleHost.jsx';
import { minatoRendererRegistry } from './modules/minatoRendererRuntime.js';
import { getMinatoText } from './minatoText.js';
import { invokeMinatoOperation } from './minatoApi.js';
import {
  projectMinatoModules,
  projectMinatoViews,
  resolveMinatoOperationEffect,
} from './minatoPolicy.js';
import { useMinatoSurface } from './useMinatoSurface.js';
import { NoticeDismiss } from '../shared/NoticeDismiss.jsx';

// The console owns these two surfaces; anything else the manifest offers is
// rendered below them by the module host, and only when it has content.
const CONSOLE_VIEW_KINDS = new Set(['approval_queue', 'canvas_library']);
// Boxes the console no longer shows: the objective, chapter, workflow-run,
// workflow-source and agent-party panels were empty in practice and repeated
// what Chats and the Canvas already say.
const RETIRED_VIEW_KINDS = new Set([
  'current_objective',
  'shimanto_chapters',
  'workflow_runs',
  'workflow_library',
  'agent_party',
]);
const isConsoleOwned = (kind) => CONSOLE_VIEW_KINDS.has(kind) || RETIRED_VIEW_KINDS.has(kind);

function warningText(code, text) {
  if (code === 'MINATO_PROJECT_NOT_FOUND') return text.projectNotFound;
  if (code === 'MINATO_PROJECT_SCOPE_DEGRADED') return text.projectScopeDegraded;
  if (code === 'MINATO_CANVAS_BINDING_DEGRADED') return text.canvasBindingDegraded;
  if (code === 'MINATO_CANVAS_READ_DEGRADED') return text.canvasReadDegraded;
  if (code === 'MINATO_AGENT_STATUS_DEGRADED') return text.agentStatusDegraded;
  if (code === 'MINATO_WORKFLOW_BINDING_MISSING') return text.boundWorkflowMissing;
  if (code === 'MINATO_SURFACE_INSTANCE_DEGRADED') return text.surfaceInstanceDegraded;
  if (code === 'MINATO_PROJECTS_DEGRADED' || code === 'MINATO_CANVAS_LIBRARY_DEGRADED'
    || code === 'MINATO_ARTEFACT_INVENTORY_DEGRADED' || code === 'MINATO_WORKFLOW_RUNS_DEGRADED') {
    return text.surfaceDataDegraded;
  }
  return '';
}

/**
 * One entry per Agent session the console may read decisions from.
 *
 * Permission requests and run questions are addressed by Agent + session +
 * context generation; without a session there is nothing to ask about.
 */
function decisionScopesFor(agents, stateMap) {
  const seen = new Set();
  const scopes = [];
  for (const agent of Array.isArray(agents) ? agents : []) {
    const agentId = String(agent?.id || '').trim();
    const state = stateMap?.[agentId];
    const sessionId = String(state?.sessionId || '').trim();
    const contextGeneration = Number(state?.contextGeneration);
    if (!agentId || !sessionId || !Number.isSafeInteger(contextGeneration) || contextGeneration < 1) continue;
    const key = `${agentId}\u0000${sessionId}\u0000${contextGeneration}`;
    if (seen.has(key)) continue;
    seen.add(key);
    scopes.push({ agentId, sessionId, contextGeneration });
  }
  return scopes;
}

export default function MinatoMode({
  agents = [],
  announcements = [],
  connectionId = '',
  connectionScope = '',
  language,
  onDispatchIssue,
  onNavigate,
  operationalWarnings = [],
  stateMap = {},
}) {
  const text = useMemo(() => getMinatoText(language), [language]);
  const decisionScopes = useMemo(
    () => decisionScopesFor(agents, stateMap),
    [agents, stateMap],
  );
  const { dismissError, error, loading, manifest, refresh, refreshing } = useMinatoSurface();
  const [pendingAction, setPendingAction] = useState(null);
  const [operationError, setOperationError] = useState('');
  const [runningActionId, setRunningActionId] = useState('');
  const [dismissedWarnings, setDismissedWarnings] = useState(() => new Set());
  const dismissWarning = useCallback((message) => {
    setDismissedWarnings((previous) => (previous.has(message) ? previous : new Set(previous).add(message)));
  }, []);
  const confirmationRef = useRef(null);
  const projectedViews = useMemo(() => projectMinatoViews(manifest), [manifest]);
  const projectedModules = useMemo(() => projectMinatoModules(manifest), [manifest]);
  const modularSurface = Array.isArray(manifest?.modules);
  const moduleDefinitions = useMemo(
    () => new Map((manifest?.module_definitions || []).map((definition) => [definition.type, definition])),
    [manifest],
  );
  const consoleViews = useMemo(() => {
    const views = Array.isArray(manifest?.views) ? manifest.views : [];
    return {
      approvals: views.find((view) => view.kind === 'approval_queue') || null,
      canvases: views.find((view) => view.kind === 'canvas_library') || null,
    };
  }, [manifest]);
  const secondaryModules = projectedModules.filter(
    (module) => !isConsoleOwned(module.semantic_role) && module.state !== 'empty',
  );
  const secondaryViews = projectedViews.filter(
    (view) => !isConsoleOwned(view.kind) && view.items.length,
  );

  const performAction = async (action, { confirmed = false } = {}) => {
    if (!action?.operation_id || action.kind !== 'invoke_operation') {
      emitDebugUiEvent('minato.navigation.rejected', {
        action_kind: String(action?.kind || 'unknown').slice(0, 80),
      });
      return;
    }
    setRunningActionId(action.id);
    setOperationError('');
    try {
      const response = await invokeMinatoOperation(action, { confirmed });
      const effect = resolveMinatoOperationEffect(response);
      emitDebugUiEvent('minato.operation.completed', {
        operation_id: action.operation_id,
        risk: action.risk,
      });
      if (effect?.kind === 'refresh') await refresh();
      else if (effect) onNavigate?.(effect);
      else await refresh();
      setPendingAction(null);
    } catch (caught) {
      setOperationError(caught?.code || 'MINATO_OPERATION_FAILED');
      emitDebugUiEvent('minato.operation.failed', {
        operation_id: action.operation_id,
        risk: action.risk,
        status: Number(caught?.status) || 0,
      });
    } finally {
      setRunningActionId('');
    }
  };
  const handleAction = (action, displayTitle = '') => {
    const invocationId = createBrowserCorrelationId('ui');
    if (action?.requires_confirmation || action?.risk === 'consequential') {
      setPendingAction({
        ...action,
        invocation_id: invocationId,
        displayTitle: String(displayTitle).slice(0, 240),
      });
      setOperationError('');
      return;
    }
    void performAction({ ...action, invocation_id: invocationId });
  };
  useEffect(() => {
    if (!pendingAction) return;
    const frame = requestAnimationFrame(() => {
      confirmationRef.current?.scrollIntoView?.({ block: 'nearest' });
      confirmationRef.current?.querySelector?.('[data-ui-variant="primary"]')?.focus?.({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingAction]);
  let updated = '';
  if (manifest?.context?.updated_at || manifest?.generated_at) {
    try {
      updated = new Intl.DateTimeFormat(language, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(manifest.context.updated_at || manifest.generated_at));
    } catch {
      updated = '';
    }
  }

  return (
    <main
      className="minato-mode"
      aria-busy={loading || refreshing || Boolean(runningActionId)}
      data-minato-density={manifest?.profile?.density || 'comfortable'}
      data-minato-device={manifest?.profile?.device || 'adaptive'}
      data-minato-keyboard={manifest?.profile?.accessibility?.keyboard_priority ? 'true' : undefined}
    >
      <div className="minato-command-bar">
        <div className="minato-title-block">
          <span className="minato-eyebrow">OPERATE</span>
          <h1>{text.title}</h1>
          <p>{text.subtitle}</p>
        </div>
        <div className="minato-controls">
          <button
            type="button"
            data-ui-variant="secondary"
            aria-busy={refreshing}
            disabled={refreshing}
            onClick={() => refresh()}
          >
            {refreshing ? text.refreshing : text.refresh}
          </button>
        </div>
      </div>

      {updated ? (
        <p className="minato-updated" aria-live="polite">
          {text.lastUpdated.replace('{time}', updated)}
        </p>
      ) : null}

      {error ? (
        <div className="minato-notice is-error" role="alert">
          <div>
            <strong>{text.loadError}</strong>
            {manifest ? <p>{text.staleData}</p> : null}
          </div>
          <button type="button" data-ui-variant="secondary" onClick={() => refresh()}>
            {text.retry}
          </button>
          <NoticeDismiss label={text.close} onDismiss={dismissError} />
        </div>
      ) : null}

      {operationError ? (
        <p className="minato-notice is-error" role="alert">
          <span>{text.operationFailed} ({operationError})</span>
          <NoticeDismiss label={text.close} onDismiss={() => setOperationError('')} />
        </p>
      ) : null}

      {pendingAction ? (
        <section
          ref={confirmationRef}
          className="minato-confirmation"
          role="alertdialog"
          aria-labelledby="minato-confirm-title"
        >
          <div>
            <h2 id="minato-confirm-title">{text.confirmTitle}</h2>
            <p>{text.confirmConsequential}</p>
            {pendingAction.displayTitle ? (
              <p className="minato-confirm-target">
                {text.confirmTarget.replace('{title}', pendingAction.displayTitle)}
              </p>
            ) : null}
          </div>
          <div className="minato-item-actions">
            <button type="button" data-ui-variant="quiet" onClick={() => setPendingAction(null)}>
              {text.cancel}
            </button>
            <button
              type="button"
              data-ui-variant="primary"
              disabled={Boolean(runningActionId)}
              onClick={() => void performAction(pendingAction, { confirmed: true })}
            >
              {runningActionId ? text.running : text.confirm}
            </button>
          </div>
        </section>
      ) : null}

      {manifest?.warnings.map((warning) => warningText(warning.code, text)).filter(Boolean)
        .filter((message) => !dismissedWarnings.has(message))
        .map((message) => (
          <p key={message} className="minato-notice is-warning" role="status">
            <span>{message}</span>
            <NoticeDismiss label={text.close} onDismiss={() => dismissWarning(message)} />
          </p>
        ))}

      {manifest?.compatibility_warnings?.length && !dismissedWarnings.has('compatibility') ? (
        <p className="minato-notice is-warning" role="status">
          <span>{text.optionalModuleUnavailable}</span>
          <NoticeDismiss label={text.close} onDismiss={() => dismissWarning('compatibility')} />
        </p>
      ) : null}

      {loading && !manifest ? (
        <div className="minato-state" role="status">{text.loading}</div>
      ) : null}

      {!loading && error && !manifest ? (
        <div className="minato-state">
          <button type="button" data-ui-variant="primary" onClick={() => refresh()}>{text.retry}</button>
        </div>
      ) : null}

      {manifest ? (
        <>
          <MinatoConsole
            announcements={announcements}
            approvals={consoleViews.approvals}
            canvases={consoleViews.canvases}
            agents={agents}
            connectionId={connectionId}
            connectionScope={connectionScope}
            decisionScopes={decisionScopes}
            language={language}
            issues={operationalWarnings}
            onDispatchIssue={onDispatchIssue}
            onNavigate={onNavigate}
            onRefresh={() => refresh()}
            text={text}
          />
          {secondaryModules.length || secondaryViews.length ? (
            <div className="minato-dashboard" data-minato-modular={modularSurface ? 'true' : undefined}>
              {secondaryModules.length ? secondaryModules.map((module) => (
                <MinatoModuleHost
                  key={module.id}
                  definitions={moduleDefinitions}
                  language={language}
                  module={module}
                  onAction={handleAction}
                  operations={manifest.operations}
                  registry={minatoRendererRegistry}
                  revision={manifest.revision}
                  text={text}
                />
              )) : secondaryViews.map((view) => (
                <MinatoView key={view.id} language={language} onAction={handleAction} text={text} view={view} />
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </main>
  );
}