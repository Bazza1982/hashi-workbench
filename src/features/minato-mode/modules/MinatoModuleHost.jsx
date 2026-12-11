import { Component, useMemo, useState } from 'react';

import { emitDebugUiEvent } from '../../../uiObservability.js';
import { subscribeWorkbenchEvent } from '../../workbench-runtime/workbenchEvents.js';
import { createMinatoModuleHostSdk } from './minatoHostSdk.js';
import { MinatoModuleActions } from './MinatoModulePrimitives.jsx';

const ROLE_TITLES = Object.freeze({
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

function safeDomId(value) {
  return String(value || '').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 180);
}

class MinatoModuleErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    emitDebugUiEvent('minato.module.render_failed', {
      module_type: this.props.moduleType,
      renderer_kind: this.props.rendererKind || 'unknown',
      exception_type: String(error?.constructor?.name || 'Error').slice(0, 80),
    });
  }

  componentDidUpdate(previousProps) {
    if (this.state.failed && previousProps.revision !== this.props.revision) {
      this.setState({ failed: false });
    }
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function ModuleState({ module, text }) {
  if (module.state === 'loading') return <p className="minato-empty" role="status">{text.moduleLoading}</p>;
  if (module.state === 'empty') return <p className="minato-empty">{text.empty}</p>;
  if (module.state === 'error') return <p className="minato-empty" role="alert">{text.moduleError}</p>;
  if (module.state === 'permission_required') {
    return <p className="minato-empty" role="status">{text.modulePermissionRequired}</p>;
  }
  return null;
}

export default function MinatoModuleHost({
  definitions,
  language,
  module,
  onAction,
  operations,
  registry,
  revision,
  text,
}) {
  const [collapsed, setCollapsed] = useState(module.layout.initially_collapsed);
  const [announcement, setAnnouncement] = useState('');
  const resolution = useMemo(
    () => registry.resolve(module, definitions),
    [definitions, module, registry],
  );
  const headingId = `minato-module-${safeDomId(module.id)}`;
  const localizedTitle = text[ROLE_TITLES[module.semantic_role]] || module.title || text.unknownView;
  const operationMap = useMemo(
    () => new Map((operations || []).map((operation) => [operation.id, operation])),
    [operations],
  );
  const host = useMemo(() => createMinatoModuleHostSdk({
    module,
    onAnnounce: setAnnouncement,
    onInvoke: onAction,
    subscribe: subscribeWorkbenchEvent,
  }), [module, onAction]);
  const stateOnly = ['loading', 'empty', 'error', 'permission_required'].includes(module.state);
  const Renderer = resolution.renderer;
  return (
    <section
      className="minato-module"
      data-minato-module={module.type}
      data-minato-role={module.semantic_role}
      data-minato-span={module.emphasized ? 'wide' : module.layout.span}
      data-minato-region={module.layout.region}
      data-minato-presentation={module.layout.presentation}
      data-minato-module-state={module.state}
      data-emphasis={module.emphasized ? 'true' : undefined}
      aria-labelledby={headingId}
    >
      <span className="minato-module-announcement" aria-live="polite">{announcement}</span>
      <div className="minato-module-heading">
        <div>
          <h2 id={headingId}>{localizedTitle}</h2>
          {module.summary ? <p>{module.summary}</p> : null}
        </div>
        <div className="minato-module-heading-actions">
          {module.state === 'approval_pending' || module.state === 'degraded' ? (
            <span className="minato-module-state-label">
              {module.state === 'approval_pending'
                ? text.moduleApprovalPending
                : text.moduleDegraded}
            </span>
          ) : null}
          <span className="minato-scope">
            {module.scope === 'workspace' ? text.scopeWorkspace : text.scopeProject}
          </span>
          {module.layout.collapsible ? (
            <button
              type="button"
              data-ui-variant="quiet"
              aria-expanded={!collapsed}
              aria-controls={`${headingId}-body`}
              onClick={() => setCollapsed((value) => !value)}
            >
              {collapsed ? text.moduleExpand : text.moduleCollapse}
            </button>
          ) : null}
        </div>
      </div>
      {!collapsed ? (
        <div id={`${headingId}-body`} className="minato-module-body">
          {resolution.fallback ? (
            <p className="minato-module-compatibility" role="status">{text.moduleCompatibilityFallback}</p>
          ) : null}
          {stateOnly ? <ModuleState module={module} text={text} /> : null}
          {!stateOnly && Renderer ? (
            <MinatoModuleErrorBoundary
              fallback={<p className="minato-empty" role="alert">{text.moduleError}</p>}
              moduleType={module.type}
              rendererKind={resolution.renderer_kind}
              revision={revision}
            >
              <Renderer
                language={language}
                host={host}
                module={module}
                operations={operationMap}
                text={text}
              />
            </MinatoModuleErrorBoundary>
          ) : null}
          {!stateOnly && !Renderer ? (
            <p className="minato-empty" role="status">{text.moduleUnavailable}</p>
          ) : null}
          <MinatoModuleActions
            actions={module.actions}
            displayTitle={localizedTitle}
            host={host}
            operations={operationMap}
            text={text}
          />
        </div>
      ) : null}
    </section>
  );
}
