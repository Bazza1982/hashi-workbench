import { useMemo, useState } from 'react';

import CanvasIcon, { canvasNodeIconName } from './CanvasIcon.jsx';
import CanvasApprovalInspector from './CanvasApprovalInspector.jsx';
import CanvasSidePanel from './CanvasSidePanel.jsx';
import { artefactPreviewAssetUrl } from './artefactPreviewPolicy.js';
import {
  collectCanvasHygiene,
  formatHygieneHint,
  partitionHygiene,
} from './canvasHygiene.js';
import HalPanel from './HalPanel.jsx';
import { formatCanvasText } from './canvasText.js';

const PREVIEW_KIND_LABEL = Object.freeze({
  resource: 'previewResource',
  document: 'previewDocument',
  spreadsheet: 'previewSpreadsheet',
  transcript: 'previewTranscript',
  translation: 'previewTranslation',
  notes: 'previewNotes',
  image: 'previewImage',
  video: 'previewVideo',
  audio: 'previewAudio',
});

const PREVIEW_QUALITY_LABEL = Object.freeze({
  draft: 'previewDraft',
  formal: 'previewFormal',
  reviewed: 'previewReviewed',
});

const NODE_TYPE_LABEL = Object.freeze({
  note: 'nodeTypeNote',
  group: 'nodeTypeGroup',
  agent: 'nodeTypeAgent',
  message: 'nodeTypeMessage',
  result: 'nodeTypeResult',
  task: 'nodeTypeTask',
  artefact: 'nodeTypeArtefact',
  approval: 'nodeTypeApproval',
  hal: 'nodeTypeHal',
});

function durationLabel(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const rounded = Math.round(seconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const remainder = rounded % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
    : `${minutes}:${String(remainder).padStart(2, '0')}`;
}

function nodeDisplayTitle(node, text) {
  if (!node) return '';
  return node.data?.title
    || node.data?.display_name
    || node.data?.artefact_id
    || node.data?.agent_id
    || text[NODE_TYPE_LABEL[node.type]]
    || node.type
    || node.id;
}

function nodeTypeLabel(type, text) {
  return text[NODE_TYPE_LABEL[type]] || type || text.nodeTypeUnknown;
}

function DetailRows({ rows }) {
  const visible = rows.filter((row) => row && row.value !== undefined && row.value !== null && row.value !== '');
  if (!visible.length) return null;
  return (
    <dl className="canvas-inspector-details">
      {visible.map((row) => (
        <div key={row.label}>
          <dt>{row.label}</dt>
          <dd
            className={row.mono ? 'is-mono' : undefined}
            dir={row.dir || 'auto'}
            title={row.title || (typeof row.value === 'string' ? row.value : undefined)}
          >
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function InspectorSection({ children, defaultOpen = true, title }) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  return (
    <details
      className="canvas-inspector-section"
      open={isOpen}
      onToggle={(event) => setIsOpen(event.currentTarget.open)}
    >
      <summary>
        <span className="canvas-inspector-section-chevron" aria-hidden="true" />
        <span>{title}</span>
      </summary>
      <div className="canvas-inspector-section-body">
        {children}
      </div>
    </details>
  );
}

function CanvasDraftField({
  multiline = false,
  onCommit,
  onDraft,
  value,
  ...props
}) {
  const Field = multiline ? 'textarea' : 'input';
  return (
    <Field
      {...props}
      value={String(value ?? '')}
      onChange={(event) => onDraft?.(event.target.value)}
      onBlur={(event) => onCommit?.(event.target.value)}
    />
  );
}

function RelationList({ edges, nodes, text }) {
  if (!edges.length) {
    return (
      <p className="canvas-inspector-empty">{text.inspectorNoRelations}</p>
    );
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return (
    <ul className="canvas-inspector-list">
      {edges.map((edge) => {
        const otherId = edge._otherId;
        const other = byId.get(otherId);
        const relationKey = `relation_${edge.relation || 'related'}`;
        return (
          <li key={edge.id}>
            <span className="canvas-inspector-list-title" dir="auto">
              {other ? nodeDisplayTitle(other, text) : otherId}
            </span>
            <span className="canvas-inspector-list-meta">
              {text[relationKey] || edge.relation}
              {' · '}
              {edge._direction === 'out' ? text.inspectorRelationOut : text.inspectorRelationIn}
              {other ? ` · ${nodeTypeLabel(other.type, text)}` : ''}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function MemberList({ members, onSelectNode, text }) {
  if (!members.length) {
    return <p className="canvas-inspector-empty">{text.inspectorNoMembers}</p>;
  }
  return (
    <ul className="canvas-inspector-list">
      {members.map((member) => (
        <li key={member.id}>
          <button
            type="button"
            className="canvas-inspector-list-button nodrag nopan"
            onClick={() => onSelectNode?.(member.id)}
          >
            <CanvasIcon name={canvasNodeIconName(member.type, member.data)} />
            <span className="canvas-inspector-list-title" dir="auto">
              {nodeDisplayTitle(member, text)}
            </span>
            <span className="canvas-inspector-list-meta">
              {nodeTypeLabel(member.type, text)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function PreviewStatusBanner({ preview, text }) {
  if (!preview) return null;
  if (preview.status === 'pending') {
    return <p className="canvas-inspector-status is-pending" role="status">{text.previewPending}</p>;
  }
  if (preview.status === 'failed') {
    return (
      <p className="canvas-inspector-status is-failed" role="status">
        {text.previewFailed}
        {preview.error_code ? ` · ${preview.error_code}` : ''}
      </p>
    );
  }
  if (preview.status === 'unavailable') {
    return <p className="canvas-inspector-status is-unavailable" role="status">{text.previewUnavailable}</p>;
  }
  return null;
}

function ArtefactPreviewPanel({ data, text }) {
  const preview = data.preview;
  const assetUrl = artefactPreviewAssetUrl(preview);
  const [assetFailed, setAssetFailed] = useState(false);
  if (!preview) {
    return (
      <p className="canvas-inspector-empty" dir="auto">
        {data.preview_text || data.artefact_id || text.previewEmpty}
      </p>
    );
  }

  const kindLabel = text[PREVIEW_KIND_LABEL[preview.kind]] || text.previewResource;
  const qualityLabel = text[PREVIEW_QUALITY_LABEL[preview.quality]] || '';
  const duration = durationLabel(preview.duration_seconds);
  const dimensions = Number.isSafeInteger(preview.width) && Number.isSafeInteger(preview.height)
    ? `${preview.width} × ${preview.height}`
    : '';
  const visualKind = ['image', 'video', 'audio'].includes(preview.kind);
  const summary = preview.summary || '';
  const excerpt = preview.excerpt && preview.excerpt !== preview.summary ? preview.excerpt : '';
  const structure = [
    Number.isSafeInteger(preview.page_count) ? formatCanvasText(text.inspectorPageCount, { count: preview.page_count }) : '',
    Number.isSafeInteger(preview.section_count) ? formatCanvasText(text.inspectorSectionCount, { count: preview.section_count }) : '',
    Number.isSafeInteger(preview.row_count) && Number.isSafeInteger(preview.column_count)
      ? formatCanvasText(text.inspectorGridCount, { rows: preview.row_count, columns: preview.column_count })
      : Number.isSafeInteger(preview.row_count)
        ? formatCanvasText(text.inspectorRowCount, { count: preview.row_count })
        : Number.isSafeInteger(preview.column_count)
          ? formatCanvasText(text.inspectorColumnCount, { count: preview.column_count })
          : '',
  ].filter(Boolean).join(' · ');

  return (
    <section className={`canvas-inspector-preview is-${preview.status || 'ready'}`}>
      <PreviewStatusBanner preview={preview} text={text} />
      {visualKind ? (
        assetUrl && !assetFailed ? (
          <div className="canvas-inspector-media">
            <img
              alt={`${kindLabel}: ${preview.title || data.title || ''}`}
              decoding="async"
              draggable="false"
              loading="lazy"
              onError={() => setAssetFailed(true)}
              src={assetUrl}
            />
          </div>
        ) : (
          <div className="canvas-inspector-media-placeholder" aria-hidden="true">
            <CanvasIcon name={preview.kind} />
            <span>{kindLabel}</span>
          </div>
        )
      ) : null}
      {summary ? <p className="canvas-inspector-summary nowheel" dir="auto">{summary}</p> : null}
      {excerpt ? <p className="canvas-inspector-excerpt nowheel" dir="auto">{excerpt}</p> : null}
      {!summary && !excerpt && preview.status === 'ready' ? (
        <p className="canvas-inspector-empty">{data.preview_text || text.previewEmpty}</p>
      ) : null}
      <DetailRows
        rows={[
          { label: text.inspectorPreviewKind, value: kindLabel },
          { label: text.inspectorPreviewStatus, value: text[`previewStatus_${preview.status}`] || preview.status },
          { label: text.inspectorQuality, value: qualityLabel },
          { label: text.inspectorLanguage, value: preview.language },
          { label: text.inspectorDuration, value: duration },
          { label: text.inspectorDimensions, value: dimensions },
          { label: text.inspectorMediaType, value: preview.media_type },
          { label: text.inspectorStructure, value: structure },
        ]}
      />
    </section>
  );
}

function CopyButton({ copiedLabel, label, text, value }) {
  const [copied, setCopied] = useState(false);
  if (!value) return null;
  return (
    <button
      type="button"
      className="nodrag nopan"
      data-ui-variant="quiet"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(String(value));
          setCopied(true);
          globalThis.setTimeout(() => setCopied(false), 1500);
        } catch {
          setCopied(false);
        }
      }}
    >
      <CanvasIcon name="copy" />
      {copied ? (copiedLabel || text.inspectorCopied) : (label || text.inspectorCopy)}
    </button>
  );
}

function characterCountLabel(value, text) {
  const count = String(value || '').length;
  return formatCanvasText(text.charCount, { count });
}

function HygienePanel({
  hints,
  hygieneStrict = false,
  text,
  title,
}) {
  const list = Array.isArray(hints) ? hints : [];
  if (!list.length) return null;
  const { soft, blocking } = partitionHygiene(list);
  return (
    <InspectorSection title={title || text.hygieneHeading} defaultOpen>
      {list.length ? (
        <ul className="canvas-inspector-hygiene-list">
          {blocking.map((hint) => (
            <li key={`b-${hint.code}-${hint.nodeId || 'canvas'}`} className="is-blocking">
              {formatHygieneHint(text, hint)}
            </li>
          ))}
          {soft.map((hint) => (
            <li key={`s-${hint.code}-${hint.nodeId || 'canvas'}`} className="is-soft">
              {formatHygieneHint(text, hint)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="canvas-inspector-note">{text.hygieneAllClear}</p>
      )}
      <small className="canvas-inspector-note">
        {hygieneStrict ? text.hygieneStrictOnNote : text.hygieneSoftNote}
      </small>
    </InspectorSection>
  );
}

export default function CanvasInspector({
  agentMap = null,
  canvasEdges = [],
  canvasId = null,
  canvasNodes = [],
  connectionId,
  edgeRelations,
  halWorkflowRevision = 0,
  hygieneStrict = false,
  onApprovalAction,
  onClose,
  onCommitEdgeRelation,
  onCommitNodeData,
  onRefreshWorkflow = null,
  onPackageBluebox,
  onSaveBlueboxVersion,
  onSelectNode,
  onUpdateNodeDraft,
  resize,
  selectedEdge,
  selectedNode,
  text,
}) {
  const nodeById = useMemo(
    () => new Map(canvasNodes.map((node) => [node.id, node])),
    [canvasNodes],
  );

  const documentSnapshot = useMemo(() => ({
    nodes: canvasNodes,
    edges: canvasEdges,
  }), [canvasEdges, canvasNodes]);

  const nodeHygiene = useMemo(() => {
    if (!selectedNode) return [];
    return collectCanvasHygiene(documentSnapshot, { nodeIds: [selectedNode.id] })
      .filter((hint) => hint.code !== 'empty_selection');
  }, [documentSnapshot, selectedNode]);

  const relatedEdges = useMemo(() => {
    if (!selectedNode) return [];
    return canvasEdges
      .filter((edge) => edge.source === selectedNode.id || edge.target === selectedNode.id)
      .map((edge) => ({
        ...edge,
        _direction: edge.source === selectedNode.id ? 'out' : 'in',
        _otherId: edge.source === selectedNode.id ? edge.target : edge.source,
      }));
  }, [canvasEdges, selectedNode]);

  const groupMembers = useMemo(() => {
    if (!selectedNode || selectedNode.type !== 'group') return [];
    return canvasNodes.filter((node) => node.parentId === selectedNode.id);
  }, [canvasNodes, selectedNode]);

  const parentGroup = useMemo(() => {
    if (!selectedNode?.parentId) return null;
    return nodeById.get(selectedNode.parentId) || null;
  }, [nodeById, selectedNode]);

  if (selectedNode) {
    const data = selectedNode.data || {};
    const bluebox = data.bluebox || data.bluebox_instance;
    const importedBluebox = Boolean(data.bluebox_instance);
    const typeLabel = nodeTypeLabel(selectedNode.type, text);
    const liveAgent = selectedNode.type === 'agent' && agentMap
      ? agentMap.get(data.agent_id)
      : null;
    const agentOnline = liveAgent
      ? Boolean(liveAgent.online)
      : Boolean(data.online);
    const titleValue = data.title || data.display_name || '';
    const messageBody = selectedNode.type === 'message' ? (data.text || '') : '';
    const contentEditable = ['note', 'group', 'result', 'task', 'hal'].includes(selectedNode.type);
    const showAgentInstructions = selectedNode.type === 'agent';
    const kindLabel = data.preview?.kind
      ? (text[PREVIEW_KIND_LABEL[data.preview.kind]] || data.preview.kind)
      : '';
    const artefactTypeLabel = data.artefact_type === 'kasumi.wordo'
      ? 'WORDO'
      : data.artefact_type === 'kasumi.nexcel'
        ? 'Nexcel'
        : kindLabel || data.artefact_type || typeLabel;
    const displayTypeLabel = selectedNode.type === 'artefact'
      ? (kindLabel || artefactTypeLabel || typeLabel)
      : typeLabel;

    const declaredAgents = canvasNodes
      .filter((node) => node.type === 'agent' && node.data?.agent_id)
      .map((node) => {
        const live = agentMap?.get(node.data.agent_id);
        return {
          id: node.data.agent_id,
          label: live?.displayName || live?.name || node.data.display_name || node.data.title || node.data.agent_id,
        };
      })
      .filter((agent, index, all) => all.findIndex((candidate) => candidate.id === agent.id) === index);
    const sectionKey = selectedNode.id;

    return (
      <CanvasSidePanel
        badge={displayTypeLabel}
        icon={canvasNodeIconName(selectedNode.type, data)}
        onClose={onClose}
        resize={resize}
        text={text}
        title={text.inspector}
      >
        {nodeHygiene.length ? (
          <HygienePanel
            hints={nodeHygiene}
            hygieneStrict={hygieneStrict}
            text={text}
            title={text.hygieneNodeHeading}
          />
        ) : null}

        <InspectorSection key={`${sectionKey}-identity`} title={text.inspectorSectionIdentity} defaultOpen>
          <label>
            <span>{text.nodeTitle}</span>
            <CanvasDraftField
              key={`${selectedNode.id}-title`}
              className="nodrag nopan"
              maxLength={240}
              value={titleValue}
              onDraft={(value) => onUpdateNodeDraft(selectedNode.id, { title: value })}
              onCommit={(value) => onCommitNodeData(selectedNode.id, { title: value })}
            />
          </label>
          <DetailRows
            rows={[
              { label: text.inspectorNodeType, value: displayTypeLabel },
              selectedNode.type === 'agent' ? {
                label: text.inspectorAgentStatus,
                value: agentOnline ? text.online : text.offline,
              } : null,
              parentGroup ? {
                label: text.inspectorParentGroup,
                value: nodeDisplayTitle(parentGroup, text),
              } : null,
              data.source?.agent_id ? {
                label: text.source,
                value: data.source.agent_id,
                mono: true,
              } : null,
            ]}
          />
        </InspectorSection>

        {selectedNode.type === 'group' ? (
          <InspectorSection
            key={`${sectionKey}-bluebox-${bluebox?.id || bluebox?.bluebox_id || 'ordinary'}`}
            title={text.blueboxSection}
            defaultOpen={Boolean(bluebox)}
          >
            {bluebox ? (
              <>
                <div className="canvas-bluebox-summary">
                  <span>{text.blueboxBadge} · v{bluebox.version}</span>
                  <strong dir="auto">{bluebox.name}</strong>
                  {bluebox.purpose ? <p dir="auto">{bluebox.purpose}</p> : null}
                </div>
                <DetailRows
                  rows={[
                    { label: text.blueboxIdentity, value: bluebox.id || bluebox.bluebox_id, mono: true },
                    { label: text.blueboxVersion, value: `v${bluebox.version}` },
                    { label: text.blueboxReference, value: bluebox.reference, mono: true },
                    { label: text.blueboxPurpose, value: bluebox.purpose },
                    { label: text.blueboxInput, value: bluebox.input_hint },
                    { label: text.blueboxOutput, value: bluebox.output_hint },
                    {
                      label: text.blueboxState,
                      value: importedBluebox
                        ? text.blueboxImportedCopy
                        : bluebox.modified
                          ? text.blueboxModified
                          : text.blueboxSaved,
                    },
                  ]}
                />
                {importedBluebox ? (
                  <p className="canvas-inspector-note">{text.blueboxImportDetached}</p>
                ) : null}
                <div className="canvas-inspector-actions">
                  {importedBluebox ? (
                    <button type="button" onClick={() => onPackageBluebox?.(selectedNode.id)}>
                      <CanvasIcon name="group" />
                      {text.blueboxPackageImportedCopy}
                    </button>
                  ) : (
                    <button type="button" onClick={() => onSaveBlueboxVersion?.(selectedNode.id)}>
                      <CanvasIcon name="branch" />
                      {text.blueboxSaveVersion}
                    </button>
                  )}
                  <CopyButton
                    copiedLabel={text.blueboxCopied}
                    label={text.blueboxCopyReference}
                    text={text}
                    value={bluebox.reference}
                  />
                </div>
              </>
            ) : (
              <>
                <p className="canvas-inspector-note">{text.blueboxSemanticBoundary}</p>
                <div className="canvas-inspector-actions">
                  <button type="button" onClick={() => onPackageBluebox?.(selectedNode.id)}>
                    <CanvasIcon name="group" />
                    {text.blueboxTurnInto}
                  </button>
                </div>
              </>
            )}
          </InspectorSection>
        ) : null}

        {selectedNode.type === 'approval' ? (
          <CanvasApprovalInspector
            agents={agentMap ? [...agentMap.values()] : []}
            node={selectedNode}
            onAction={onApprovalAction}
            onCommitNodeData={onCommitNodeData}
            text={text}
          />
        ) : null}

        {selectedNode.type === 'artefact' ? (
          <InspectorSection key={`${sectionKey}-preview`} title={text.inspectorSectionPreview} defaultOpen>
            {data.resource_missing ? (
              <p className="canvas-inspector-status is-failed" role="status">{text.referenceMissing}</p>
            ) : (
              <ArtefactPreviewPanel data={data} text={text} />
            )}
            <label>
              <span>{text.artefactId}</span>
              <CanvasDraftField
                key={`${selectedNode.id}-artefact-id`}
                className="nodrag nopan canvas-inspector-id-field"
                disabled={Boolean(data.artefact_type)}
                maxLength={160}
                title={data.artefact_id || ''}
                value={data.artefact_id || ''}
                onDraft={(value) => onUpdateNodeDraft(selectedNode.id, { artefact_id: value })}
                onCommit={(value) => onCommitNodeData(selectedNode.id, { artefact_id: value })}
              />
              {!data.artefact_id ? <small role="status">{text.referenceMissing}</small> : null}
            </label>
            <DetailRows
              rows={[
                { label: text.artefactType, value: artefactTypeLabel },
                {
                  label: text.artefactRevision,
                  value: String(data.artefact_revision ?? 0),
                  mono: true,
                },
                { label: text.artefactAccess, value: data.access || 'read' },
                Array.isArray(data.capabilities) && data.capabilities.length
                  ? {
                    label: text.inspectorCapabilities,
                    value: data.capabilities.join(' · '),
                    title: data.capabilities.join(', '),
                  }
                  : null,
                Array.isArray(data.source_artefact_ids) && data.source_artefact_ids.length
                  ? {
                    label: text.inspectorSourceArtefacts,
                    value: data.source_artefact_ids.join(', '),
                    mono: true,
                  }
                  : null,
                data.provider_id ? {
                  label: text.inspectorProvider,
                  value: data.provider_id,
                  mono: true,
                } : null,
                data.selection ? {
                  label: text.artefactSelection,
                  value: JSON.stringify(data.selection),
                  mono: true,
                } : null,
              ]}
            />
          </InspectorSection>
        ) : null}

        {contentEditable ? (
          <InspectorSection key={`${sectionKey}-content`} title={text.inspectorSectionContent} defaultOpen>
            <label>
              <span>{selectedNode.type === 'hal' ? text.halScript : text.nodeContent}</span>
              <CanvasDraftField
                key={`${selectedNode.id}-text`}
                className="nodrag nopan nowheel"
                maxLength={200000}
                multiline
                value={data.text || ''}
                data-testid={selectedNode.type === 'hal' ? 'canvas-hal-editor' : 'canvas-content-editor'}
                onDraft={(value) => onUpdateNodeDraft(selectedNode.id, { text: value })}
                onCommit={(value) => onCommitNodeData(selectedNode.id, { text: value })}
              />
              <small>{characterCountLabel(data.text, text)}</small>
            </label>
            {selectedNode.type === 'task' ? (
              <>
                <label>
                  <span>{text.taskAgent}</span>
                  <select
                    value={data.agent_id || ''}
                    onChange={(event) => onCommitNodeData(selectedNode.id, { agent_id: event.target.value })}
                  >
                    <option value="">{text.taskAgentUnassigned}</option>
                    {declaredAgents.map((agent) => (
                      <option key={agent.id} value={agent.id}>{agent.label}</option>
                    ))}
                  </select>
                  {!declaredAgents.length ? <small role="status">{text.taskAgentAddFirst}</small> : null}
                </label>
                <label>
                  <span>{text.taskStatus}</span>
                  <select
                    value={data.task_status || 'todo'}
                    onChange={(event) => onCommitNodeData(selectedNode.id, { task_status: event.target.value })}
                  >
                    <option value="todo">{text.taskTodo}</option>
                    <option value="doing">{text.taskDoing}</option>
                    <option value="done">{text.taskDone}</option>
                  </select>
                </label>
              </>
            ) : null}
            {selectedNode.type === 'group' ? (
              <p className="canvas-inspector-note">
                {formatCanvasText(text.groupMemberCount, { count: groupMembers.length })}
                {data.collapsed ? ` · ${text.groupCollapsed}` : ''}
              </p>
            ) : null}
          </InspectorSection>
        ) : null}

        {selectedNode.type === 'hal' ? (
          <InspectorSection key={`${sectionKey}-hal`} title={text.halPanelTitle} defaultOpen>
            <HalPanel
              key={`${selectedNode.id}:${connectionId || ''}`}
              node={selectedNode}
              onCommitNodeData={onCommitNodeData}
              onRefreshWorkflow={onRefreshWorkflow}
              halWorkflowRevision={halWorkflowRevision}
              text={text}
              canvasId={canvasId}
            />
          </InspectorSection>
        ) : null}

        {selectedNode.type === 'group' ? (
          <InspectorSection key={`${sectionKey}-members`} title={text.inspectorSectionMembers} defaultOpen>
            <MemberList members={groupMembers} onSelectNode={onSelectNode} text={text} />
          </InspectorSection>
        ) : null}

        {selectedNode.type === 'message' ? (
          <InspectorSection key={`${sectionKey}-message`} title={text.inspectorSectionContent} defaultOpen>
            <p className="canvas-inspector-note">{text.immutableMessageBody}</p>
            <div className="canvas-inspector-readonly nowheel" dir="auto">
              {messageBody || text.emptyContent}
            </div>
            <div className="canvas-inspector-actions">
              <CopyButton text={text} value={messageBody} />
            </div>
            <DetailRows
              rows={[
                { label: text.inspectorMessageRole, value: data.source?.role },
                { label: text.inspectorMessageTime, value: data.source?.timestamp, mono: true },
                { label: text.source, value: data.source?.agent_id, mono: true },
                { label: text.inspectorSession, value: data.source?.session_id, mono: true },
              ]}
            />
          </InspectorSection>
        ) : null}

        {showAgentInstructions ? (
          <InspectorSection key={`${sectionKey}-agent`} title={text.inspectorSectionContent} defaultOpen>
            <label>
              <span>{text.agentInstructions}</span>
              <CanvasDraftField
                key={`${selectedNode.id}-instructions`}
                className="nodrag nopan nowheel"
                maxLength={20000}
                multiline
                placeholder={text.agentInstructionsPlaceholder}
                value={data.custom_instructions || ''}
                onDraft={(value) => onUpdateNodeDraft(selectedNode.id, {
                  custom_instructions: value,
                })}
                onCommit={(value) => onCommitNodeData(selectedNode.id, {
                  custom_instructions: value,
                })}
              />
              <small>{characterCountLabel(data.custom_instructions, text)}</small>
            </label>
            <DetailRows
              rows={[
                { label: text.inspectorAgentId, value: data.agent_id, mono: true },
                {
                  label: text.inspectorAgentStatus,
                  value: agentOnline ? text.online : text.offline,
                },
              ]}
            />
          </InspectorSection>
        ) : null}

        {selectedNode.type === 'result' && data.text ? (
          <div className="canvas-inspector-actions">
            <CopyButton text={text} value={data.text} />
          </div>
        ) : null}

        <InspectorSection key={`${sectionKey}-relations`} title={text.inspectorSectionRelations} defaultOpen>
          {parentGroup ? (
            <div className="canvas-inspector-parent-link">
              <span>{text.inspectorParentGroup}</span>
              <button
                type="button"
                className="canvas-inspector-list-button nodrag nopan"
                onClick={() => onSelectNode?.(parentGroup.id)}
              >
                <CanvasIcon name="group" />
                <span className="canvas-inspector-list-title" dir="auto">
                  {nodeDisplayTitle(parentGroup, text)}
                </span>
              </button>
            </div>
          ) : null}
          <RelationList
            edges={relatedEdges}
            nodes={canvasNodes}
            text={text}
          />
        </InspectorSection>

        <InspectorSection key={`${sectionKey}-technical`} title={text.inspectorSectionTechnical} defaultOpen={false}>
          <DetailRows
            rows={[
              { label: text.inspectorNodeId, value: selectedNode.id, mono: true },
              { label: text.inspectorNodeType, value: selectedNode.type, mono: true },
              data.artefact_id ? { label: text.artefactId, value: data.artefact_id, mono: true } : null,
              data.agent_id ? { label: text.inspectorAgentId, value: data.agent_id, mono: true } : null,
              data.source?.message_ref ? {
                label: text.inspectorMessageRef,
                value: data.source.message_ref,
                mono: true,
              } : null,
              data.source?.content_hash ? {
                label: text.inspectorContentHash,
                value: data.source.content_hash,
                mono: true,
              } : null,
              data.preview?.thumbnail_ref ? {
                label: text.inspectorThumbnailRef,
                value: data.preview.thumbnail_ref,
                mono: true,
              } : null,
              data.preview?.poster_ref ? {
                label: text.inspectorPosterRef,
                value: data.preview.poster_ref,
                mono: true,
              } : null,
            ]}
          />
        </InspectorSection>
      </CanvasSidePanel>
    );
  }

  if (!selectedEdge) return null;

  const sourceNode = nodeById.get(selectedEdge.source);
  const targetNode = nodeById.get(selectedEdge.target);
  const relationHelpKey = `relationHelp_${selectedEdge.relation || 'related'}`;
  const edgeKey = selectedEdge.id;

  return (
    <CanvasSidePanel
      badge={text.nodeTypeEdge}
      icon="artefact"
      onClose={onClose}
      resize={resize}
      text={text}
      title={text.inspector}
    >
      <InspectorSection key={`${edgeKey}-identity`} title={text.inspectorSectionIdentity} defaultOpen>
        <label>
          <span>{text.edgeRelation}</span>
          <select
            value={selectedEdge.relation}
            onChange={(event) => onCommitEdgeRelation(selectedEdge.id, event.target.value)}
          >
            {edgeRelations.map((relation) => (
              <option key={relation} value={relation}>{text[`relation_${relation}`]}</option>
            ))}
          </select>
        </label>
        {text[relationHelpKey] ? (
          <p className="canvas-inspector-note">{text[relationHelpKey]}</p>
        ) : null}
      </InspectorSection>

      <InspectorSection key={`${edgeKey}-relations`} title={text.inspectorSectionRelations} defaultOpen>
        <DetailRows
          rows={[
            {
              label: text.edgeSource,
              value: sourceNode
                ? `${nodeDisplayTitle(sourceNode, text)} (${nodeTypeLabel(sourceNode.type, text)})`
                : selectedEdge.source,
            },
            {
              label: text.edgeTarget,
              value: targetNode
                ? `${nodeDisplayTitle(targetNode, text)} (${nodeTypeLabel(targetNode.type, text)})`
                : selectedEdge.target,
            },
          ]}
        />
        <div className="canvas-inspector-endpoint-actions">
          {sourceNode ? (
            <button
              type="button"
              className="nodrag nopan"
              data-ui-variant="quiet"
              onClick={() => onSelectNode?.(sourceNode.id)}
            >
              {text.inspectorSelectSource}
            </button>
          ) : null}
          {targetNode ? (
            <button
              type="button"
              className="nodrag nopan"
              data-ui-variant="quiet"
              onClick={() => onSelectNode?.(targetNode.id)}
            >
              {text.inspectorSelectTarget}
            </button>
          ) : null}
        </div>
      </InspectorSection>

      <InspectorSection key={`${edgeKey}-technical`} title={text.inspectorSectionTechnical} defaultOpen={false}>
        <DetailRows
          rows={[
            { label: text.inspectorNodeId, value: selectedEdge.id, mono: true },
            { label: text.edgeSource, value: selectedEdge.source, mono: true },
            { label: text.edgeTarget, value: selectedEdge.target, mono: true },
          ]}
        />
      </InspectorSection>
    </CanvasSidePanel>
  );
}
