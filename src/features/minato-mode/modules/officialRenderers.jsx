import { useEffect, useRef, useState } from 'react';

import { loadMinatoWorkflowArtifacts, loadMinatoWorkflowRun } from '../minatoApi.js';
import {
  MinatoItemList,
  MinatoModuleActions,
  MinatoModuleItem,
} from './MinatoModulePrimitives.jsx';

function ListRenderer(props) {
  return <MinatoItemList {...props} />;
}

function SummaryRenderer(props) {
  const items = props.module.payload?.items || [];
  if (!items.length) return <p className="minato-empty">{props.text.empty}</p>;
  const [primary, ...rest] = items;
  return (
    <div className="minato-summary-renderer">
      <div className="minato-summary-primary">
        <strong>{primary.title}</strong>
        {primary.summary ? <p>{primary.summary}</p> : null}
        <MinatoModuleActions
          actions={primary.actions}
          displayTitle={primary.title}
          host={props.host}
          operations={props.operations}
          text={props.text}
        />
      </div>
      {rest.length ? <MinatoItemList {...props} module={{ ...props.module, payload: { items: rest } }} /> : null}
    </div>
  );
}

function WorkflowRunDetails({ artifacts, artifactsPending, artifactsUnavailable, details, text }) {
  const steps = Object.entries(details.steps || {});
  const approvals = Array.isArray(details.approvals) ? details.approvals : [];
  const runnerResult = details.result || details.error;
  return (
    <section className="minato-workflow-run-details" aria-label={text.workflowRunDetails}>
      <dl className="minato-detail-list minato-workflow-run-identity">
        <div><dt>{text.workflowRunId}</dt><dd><code>{details.run_id}</code></dd></div>
        <div><dt>{text.workflowPackage}</dt><dd><code>{details.package_sha256}</code></dd></div>
        <div><dt>{text.workflowSubmission}</dt><dd><code>{details.submission_id || '—'}</code></dd></div>
        <div><dt>{text.workflowCanvasRevision}</dt><dd>{details.canvas_revision ?? '—'}</dd></div>
        <div><dt>{text.workflowMode}</dt><dd>{details.mode || '—'}</dd></div>
        <div><dt>{text.workflowStatus}</dt><dd>{details.status || '—'}</dd></div>
      </dl>
      <div className="minato-workflow-run-section">
        <h3>{text.workflowSteps}</h3>
        {steps.length ? (
          <ul className="minato-workflow-run-records">
            {steps.map(([stepId, step]) => (
              <li key={stepId}><code>{stepId}</code><span>{step?.status || 'unknown'}</span></li>
            ))}
          </ul>
        ) : <p className="minato-empty">{text.workflowNoSteps}</p>}
      </div>
      <div className="minato-workflow-run-section">
        <h3>{text.workflowApprovals}</h3>
        {approvals.length ? (
          <ul className="minato-workflow-run-records">
            {approvals.map((approval) => (
              <li key={approval.approval_id}>
                <code>{approval.approval_id}</code><span>{approval.status || 'unknown'}</span>
              </li>
            ))}
          </ul>
        ) : <p className="minato-empty">{text.workflowNoApprovals}</p>}
      </div>
      <div className="minato-workflow-run-section">
        <h3>{text.workflowArtifacts}</h3>
        {artifactsUnavailable ? (
          <p className="minato-notice is-warning" role="alert">{text.workflowArtifactsUnavailable}</p>
        ) : null}
        {artifactsPending ? (
          <p className="minato-empty" role="status">{text.workflowArtifactsLoading}</p>
        ) : null}
        {artifacts.length ? (
          <ul className="minato-workflow-run-artifacts">
            {artifacts.map((artifact) => (
              <li key={artifact.key}>
                <strong>{artifact.key}</strong>
                <code>{artifact.relative_path}</code>
                <span>{artifact.size_bytes} B · SHA-256 {artifact.sha256}</span>
                {artifact.preview_text ? (
                  <details>
                    <summary>{text.workflowPreview}</summary>
                    <pre>{artifact.preview_text}</pre>
                  </details>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (artifactsUnavailable || artifactsPending ? null
          : <p className="minato-empty">{text.workflowNoArtifacts}</p>)}
      </div>
      {runnerResult ? (
        <details className="minato-workflow-run-result">
          <summary>{text.workflowResult}</summary>
          <pre>{JSON.stringify(runnerResult, null, 2)}</pre>
        </details>
      ) : null}
    </section>
  );
}

function WorkflowRenderer(props) {
  const items = Array.isArray(props.module.payload?.items) ? props.module.payload.items : [];
  const activeRequest = useRef(null);
  const [inspection, setInspection] = useState({
    runId: '', loading: false, details: null, artifacts: [], artifactsPending: false,
    artifactsUnavailable: false, error: false,
  });

  useEffect(() => () => activeRequest.current?.abort(), []);

  async function inspect(item) {
    const runId = item.metadata?.run_id || item.ref?.id || '';
    activeRequest.current?.abort();
    if (inspection.runId === runId) {
      setInspection({
        runId: '', loading: false, details: null, artifacts: [], artifactsPending: false,
        artifactsUnavailable: false, error: false,
      });
      return;
    }
    const controller = new AbortController();
    activeRequest.current = controller;
    const release = () => { if (activeRequest.current === controller) activeRequest.current = null; };
    setInspection({
      runId, loading: true, details: null, artifacts: [], artifactsPending: true,
      artifactsUnavailable: false, error: false,
    });
    // The artefact list is an optional side channel, so it is read alongside the
    // run detail but published on its own: a slow or hanging artefact read never
    // holds the run status, steps, approvals and error back.
    const artefacts = loadMinatoWorkflowArtifacts(runId, { signal: controller.signal })
      .then((list) => ({ list, failed: false }), () => ({ list: [], failed: true }));
    let details;
    try {
      details = await loadMinatoWorkflowRun(runId, { signal: controller.signal });
    } catch (reason) {
      if (activeRequest.current !== controller) return;
      if (reason?.name === 'AbortError') return;
      // The detail is the only thing the panel can fail on, so a failed detail
      // takes its companion artefact read with it: without this the read stays
      // in flight, and it can no longer be cancelled once the request is
      // released below.
      controller.abort();
      setInspection({
        runId, loading: false, details: null, artifacts: [], artifactsPending: false,
        artifactsUnavailable: false, error: true,
      });
      release();
      return;
    }
    if (activeRequest.current !== controller) return;
    setInspection((current) => (current.runId === runId
      ? { ...current, loading: false, details, error: false }
      : current));
    const artefactsResult = await artefacts;
    if (activeRequest.current !== controller) return;
    setInspection((current) => (current.runId === runId
      ? {
        ...current,
        artifacts: artefactsResult.list,
        artifactsPending: false,
        artifactsUnavailable: artefactsResult.failed,
      }
      : current));
    release();
  }

  if (!items.length) return <p className="minato-empty">{props.text.empty}</p>;
  return (
    <ol className="minato-item-list">
      {items.map((item, index) => {
        const runId = item.metadata?.run_id || item.ref?.id || '';
        const selected = inspection.runId === runId;
        return (
          <MinatoModuleItem key={item?.id || `item-${index}`} item={item} {...props}>
            <div className="minato-workflow-run-inspect">
              <button
                type="button"
                data-ui-variant="quiet"
                aria-expanded={selected}
                onClick={() => void inspect(item)}
              >
                {selected ? props.text.workflowHideDetails : props.text.workflowInspect}
              </button>
            </div>
            {selected && inspection.loading ? (
              <p className="minato-empty" role="status">{props.text.workflowLoadingDetails}</p>
            ) : null}
            {selected && inspection.error ? (
              <p className="minato-notice is-warning" role="alert">{props.text.workflowDetailsError}</p>
            ) : null}
            {selected && inspection.details ? (
              <WorkflowRunDetails
                artifacts={inspection.artifacts}
                artifactsPending={inspection.artifactsPending}
                artifactsUnavailable={inspection.artifactsUnavailable}
                details={inspection.details}
                text={props.text}
              />
            ) : null}
          </MinatoModuleItem>
        );
      })}
    </ol>
  );
}

function InsightRenderer({ module, text }) {
  const metrics = Array.isArray(module.payload?.metrics) ? module.payload.metrics : [];
  if (!metrics.length) return <p className="minato-empty">{text.empty}</p>;
  return (
    <dl className="minato-metric-grid">
      {metrics.map((metric, index) => {
        const value = Number(metric?.value);
        const maximum = Math.max(1, Number(metric?.maximum) || 100);
        const ratio = Number.isFinite(value) ? Math.max(0, Math.min(value / maximum, 1)) : 0;
        return (
          <div key={metric?.id || `metric-${index}`} className="minato-metric">
            <dt>{metric?.label || text.unknownView}</dt>
            <dd>{Number.isFinite(value) ? value : '—'}</dd>
            <div
              className="minato-progress"
              role="progressbar"
              aria-label={metric?.label || text.unknownView}
              aria-valuemin="0"
              aria-valuemax={maximum}
              aria-valuenow={Number.isFinite(value) ? value : undefined}
            >
              <span style={{ '--minato-progress': `${ratio * 100}%` }} />
            </div>
          </div>
        );
      })}
    </dl>
  );
}

function DetailRenderer({ module, text, ...props }) {
  const fields = Array.isArray(module.payload?.fields) ? module.payload.fields : [];
  if (!fields.length) return <MinatoItemList module={module} text={text} {...props} />;
  return (
    <dl className="minato-detail-list">
      {fields.map((field, index) => (
        <div key={field?.id || `field-${index}`}>
          <dt>{field?.label}</dt>
          <dd>{String(field?.value ?? '')}</dd>
        </div>
      ))}
    </dl>
  );
}

function CollaborationRenderer(props) {
  return <MinatoItemList {...props} />;
}

function TimelineRenderer(props) {
  return <MinatoItemList {...props} ordered />;
}

export const OFFICIAL_MINATO_RENDERERS = Object.freeze([
  { renderer_kind: 'hashi.summary', renderer: SummaryRenderer },
  { renderer_kind: 'hashi.collection', renderer: ListRenderer },
  { renderer_kind: 'hashi.navigator', renderer: ListRenderer },
  { renderer_kind: 'hashi.detail', renderer: DetailRenderer },
  { renderer_kind: 'hashi.editor', renderer: DetailRenderer },
  { renderer_kind: 'hashi.workflow', renderer: WorkflowRenderer },
  { renderer_kind: 'hashi.insight', renderer: InsightRenderer },
  { renderer_kind: 'hashi.decision', renderer: ListRenderer },
  { renderer_kind: 'hashi.collaboration', renderer: CollaborationRenderer },
  { renderer_kind: 'hashi.timeline', renderer: TimelineRenderer },
  { renderer_kind: 'hashi.spatial', renderer: ListRenderer },
  { renderer_kind: 'hashi.output', renderer: ListRenderer },
].map((record) => Object.freeze({
  ...record,
  version: '1.0.0',
  contract_range: '^1.0.0',
  trust: 'built_in',
})));

export const OFFICIAL_MINATO_RENDERER_PACK = Object.freeze({
  id: 'hashi.core',
  version: '1.0.0',
  optional: false,
  renderers: OFFICIAL_MINATO_RENDERERS,
});
