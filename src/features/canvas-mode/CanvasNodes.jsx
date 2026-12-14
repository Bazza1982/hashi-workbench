import { memo, useEffect, useState } from 'react';
import { SharedFileCanvasCard } from '../fileshare/FileShareMode.jsx';
import { Handle, Position, useStore } from '@xyflow/react';

import CanvasIcon, { canvasNodeIconName } from './CanvasIcon.jsx';
import { artefactPreviewAssetUrl } from './artefactPreviewPolicy.js';

const selectZoom = (state) => state.transform[2];

function NodeFrame({ children, data, nodeType, style }) {
  const zoom = useStore(selectZoom);
  const bluebox = data.bluebox || data.bluebox_instance;
  const handleStyle = { '--canvas-handle-hit-scale': Math.max(1, 1 / Math.max(zoom, 0.2)) };
  const targetPosition = data.rtl ? Position.Right : Position.Left;
  const sourcePosition = data.rtl ? Position.Left : Position.Right;
  const stateClasses = [
    data.groupCollapsed ? 'is-collapsed' : '',
    data.groupDropTarget ? 'is-drop-target' : '',
    bluebox ? 'is-bluebox' : '',
    data.bluebox?.modified ? 'is-bluebox-modified' : '',
    data.recentlyAdded ? 'is-recently-added' : '',
    data.approvalStatus ? `is-approval-${data.approvalStatus}` : '',
    data.blockedByApproval ? 'is-blocked-by-approval' : '',
    data.runtimeStatus ? `is-runtime-${data.runtimeStatus}` : '',
  ].filter(Boolean).join(' ');
  const accessibleLabel = [
    data.title || nodeType,
    data.recentlyAdded ? data.recentlyAddedLabel : '',
    data.proposalChangeLabel || '',
    bluebox ? `${data.blueboxBadgeLabel} v${bluebox.version}` : '',
  ].filter(Boolean).join(', ');
  return (
    <article
      className={`canvas-node-card canvas-node-${nodeType}${stateClasses ? ` ${stateClasses}` : ''}`}
      aria-label={accessibleLabel}
      aria-hidden={data.proposalGhost ? true : undefined}
      aria-expanded={nodeType === 'group' ? !data.groupCollapsed : undefined}
      inert={data.proposalGhost ? true : undefined}
      style={style}
    >
      <Handle type="target" position={targetPosition} className="canvas-node-handle" style={handleStyle} />
      <header className="canvas-node-header">
        <CanvasIcon name={canvasNodeIconName(nodeType, data)} />
        <strong dir="auto">{data.title || nodeType}</strong>
        {bluebox || data.recentlyAdded || data.proposalChangeLabel || data.blockedByApproval || data.runtimeStatus ? (
          <span className="canvas-node-statuses">
            {bluebox ? (
              <span className="canvas-node-bluebox-badge">
                {data.blueboxBadgeLabel} · v{bluebox.version}
              </span>
            ) : null}
            {data.recentlyAdded ? (
              <span className="canvas-node-new-badge" aria-hidden="true">
                {data.recentlyAddedLabel}
              </span>
            ) : null}
            {data.proposalChangeLabel ? (
              <span className="canvas-node-proposal-badge">
                {data.proposalChangeLabel}
              </span>
            ) : null}
            {data.blockedByApproval ? (
              <span className="canvas-node-blocked-badge">
                <CanvasIcon name="lock" />
                {data.approvalBlockedLabel}
              </span>
            ) : null}
            {data.runtimeStatus ? (
              <span className="canvas-node-runtime-badge">
                {data.runtimeStatusLabel || data.runtimeStatus}
              </span>
            ) : null}
          </span>
        ) : null}
      </header>
      {children}
      <Handle type="source" position={sourcePosition} className="canvas-node-handle" style={handleStyle} />
    </article>
  );
}

function NoteNodeComponent({ id, data }) {
  const [value, setValue] = useState(data.text || '');
  useEffect(() => setValue(data.text || ''), [data.text]);
  if (data.shared_file_id) return <NodeFrame data={data} nodeType="note">
    <SharedFileCanvasCard fileId={data.shared_file_id} title={data.title} language={data.fileShareLanguage} />
  </NodeFrame>;

  return (
    <NodeFrame data={data} nodeType="note">
      <textarea
        className="canvas-node-text nodrag nopan nowheel"
        aria-label={data.textLabel}
        maxLength={200000}
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          data.onDraft?.(id, { text: event.target.value });
        }}
        onBlur={() => data.onCommit?.(id, { text: value })}
      />
    </NodeFrame>
  );
}

function AgentNodeComponent({ id, data }) {
  const [instructions, setInstructions] = useState(data.custom_instructions || '');
  useEffect(
    () => setInstructions(data.custom_instructions || ''),
    [data.custom_instructions],
  );

  return (
    <NodeFrame data={data} nodeType="agent">
      <div className="canvas-agent-status">
        <span className={`status-dot ${data.statusTone || (data.online ? 'green' : 'red')}`} aria-hidden="true" />
        <span>{data.online ? data.onlineLabel : data.offlineLabel}</span>
      </div>
      <label className="canvas-agent-instruction">
        <span>{data.agentInstructionLabel}</span>
        <textarea
          className="nodrag nopan nowheel"
          aria-label={data.agentInstructionLabel}
          maxLength={20000}
          placeholder={data.agentInstructionPlaceholder}
          value={instructions}
          onChange={(event) => {
            setInstructions(event.target.value);
            data.onDraft?.(id, { custom_instructions: event.target.value });
          }}
          onBlur={() => data.onCommit?.(id, { custom_instructions: instructions })}
        />
      </label>
    </NodeFrame>
  );
}

function GroupNodeComponent({ data }) {
  const bluebox = data.bluebox || data.bluebox_instance;
  const layoutWidth = Number(data.layout_width);
  const layoutHeight = Number(data.layout_height);
  const style = {
    ...(Number.isFinite(layoutWidth) && layoutWidth > 0
      ? { '--canvas-group-layout-width': `${layoutWidth}px` }
      : {}),
    ...(Number.isFinite(layoutHeight) && layoutHeight > 0
      ? { '--canvas-group-layout-height': `${layoutHeight}px` }
      : {}),
  };
  return (
    <NodeFrame data={data} nodeType="group" style={style}>
      <p className="canvas-node-caption" dir="auto">
        {bluebox?.purpose || data.text || data.groupHint}
      </p>
      <footer className="canvas-group-meta">
        <span>{data.groupMemberCountLabel}</span>
        {bluebox ? (
          <span className={data.bluebox.modified ? 'is-modified' : undefined}>
            {data.bluebox_instance
              ? data.blueboxImportedLabel
              : data.bluebox.modified
                ? data.blueboxModifiedLabel
                : data.blueboxSavedLabel}
          </span>
        ) : null}
        {data.groupCollapsed ? <span>{data.groupCollapsedLabel}</span> : null}
      </footer>
    </NodeFrame>
  );
}

function ApprovalNodeComponent({ data }) {
  return (
    <NodeFrame data={data} nodeType="approval">
      <p className="canvas-approval-question" dir="auto">
        {data.approval_question || data.approvalQuestionMissingLabel}
      </p>
      <div className={`canvas-approval-node-status is-${data.approvalStatus || 'ready'}`}>
        <span>{data.approvalStatusLabel}</span>
        <small>{data.approvalProgressLabel}</small>
      </div>
      <small className="canvas-node-source">
        {data.approvalPolicyLabel}: {data.approvalPolicyName}
      </small>
    </NodeFrame>
  );
}

const PREVIEW_KIND_LABEL = Object.freeze({
  resource: 'previewResourceLabel',
  document: 'previewDocumentLabel',
  spreadsheet: 'previewSpreadsheetLabel',
  transcript: 'previewTranscriptLabel',
  translation: 'previewTranslationLabel',
  notes: 'previewNotesLabel',
  image: 'previewImageLabel',
  video: 'previewVideoLabel',
  audio: 'previewAudioLabel',
});

const PREVIEW_QUALITY_LABEL = Object.freeze({
  draft: 'previewDraftLabel',
  formal: 'previewFormalLabel',
  reviewed: 'previewReviewedLabel',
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

function ArtefactPreview({ data }) {
  const preview = data.preview;
  const assetUrl = artefactPreviewAssetUrl(preview);
  const [assetFailed, setAssetFailed] = useState(false);
  useEffect(() => setAssetFailed(false), [assetUrl]);
  if (!preview) {
    return (
      <p className="canvas-node-content nowheel" dir="auto">
        {data.preview_text || data.artefact_id || data.referenceMissingLabel}
      </p>
    );
  }

  const statusText = preview.status === 'pending'
    ? data.previewPendingLabel
    : preview.status === 'failed'
      ? data.previewFailedLabel
      : preview.status === 'unavailable'
        ? data.previewUnavailableLabel
        : '';
  const summary = statusText || preview.summary || preview.excerpt
    || data.preview_text || data.previewEmptyLabel;
  const excerpt = !statusText
    && preview.summary
    && preview.excerpt
    && preview.excerpt !== preview.summary
    ? preview.excerpt
    : '';
  const kindLabel = data[PREVIEW_KIND_LABEL[preview.kind]] || data.previewResourceLabel;
  const qualityLabel = data[PREVIEW_QUALITY_LABEL[preview.quality]] || '';
  const duration = durationLabel(preview.duration_seconds);
  const dimensions = Number.isSafeInteger(preview.width) && Number.isSafeInteger(preview.height)
    ? `${preview.width} × ${preview.height}`
    : '';
  const visualKind = ['image', 'video', 'audio'].includes(preview.kind);

  return (
    <section
      className={`canvas-artefact-preview is-${preview.status || 'ready'}`}
      aria-busy={preview.status === 'pending' ? 'true' : undefined}
    >
      {visualKind ? (
        assetUrl && !assetFailed ? (
          <div className="canvas-artefact-media">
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
          <div className="canvas-artefact-media-placeholder" aria-hidden="true">
            <CanvasIcon name={preview.kind} />
            <span>{kindLabel}</span>
          </div>
        )
      ) : null}
      <p className="canvas-artefact-summary nowheel" dir="auto">{summary}</p>
      {excerpt ? (
        <p className="canvas-artefact-excerpt nowheel" dir="auto">{excerpt}</p>
      ) : null}
      <div className="canvas-artefact-preview-meta">
        <span>{kindLabel}</span>
        {qualityLabel ? <span>{qualityLabel}</span> : null}
        {preview.language ? <span>{preview.language}</span> : null}
        {duration ? <span>{duration}</span> : null}
        {dimensions ? <span>{dimensions}</span> : null}
        {preview.media_type ? <span>{preview.media_type}</span> : null}
      </div>
    </section>
  );
}

function ContentNodeComponent({ data, nodeType }) {
  const isArtefact = nodeType === 'artefact';
  const artefactTypeLabel = data.artefact_type === 'kasumi.wordo'
    ? 'WORDO'
    : data.artefact_type === 'kasumi.nexcel'
      ? 'Nexcel'
      : data.artefactLabel;
  return (
    <NodeFrame data={data} nodeType={nodeType}>
      {isArtefact ? (
        data.resource_missing
          ? <p className="canvas-node-content nowheel">{data.referenceMissingLabel}</p>
          : <ArtefactPreview data={data} />
      ) : (
        <p className="canvas-node-content nowheel" dir="auto">
          {nodeType === 'hal' ? String(data.text || '').split(/\r?\n/, 1)[0] || data.emptyContentLabel : data.text || data.emptyContentLabel}
        </p>
      )}
      {nodeType === 'hal' && data.halStateLabel ? (
        // Rendered from a transient field computed by the Canvas, never from
        // saved node data: the board shows HAL's truth without rewriting the
        // document or the user's edits.
        <small
          className={`canvas-hal-node-state is-${data.halState}`}
          data-testid="hal-node-state"
          data-hal-state={data.halState}
          dir="auto"
        >
          {data.halStateLabel}
        </small>
      ) : null}
      {nodeType === 'hal' && data.halScriptDraftLabel ? (
        // The node is showing a Canvas draft that has not been applied to HAL.
        // Without this, an edited board would look like the running automation.
        <small
          className="canvas-hal-script-source is-draft"
          data-testid="hal-script-source"
          data-hal-script-source={data.halScriptSource}
          dir="auto"
        >
          {data.halScriptDraftLabel}
        </small>
      ) : null}
      {isArtefact && data.artefact_id ? (
        <div className="canvas-artefact-meta">
          <small>{artefactTypeLabel}</small>
          <small>{data.revisionLabel}: {data.artefact_revision ?? 0}</small>
        </div>
      ) : null}
      {nodeType === 'task' ? (
        <small className="canvas-node-source">{data.statusLabel}: {data.task_status || 'todo'}</small>
      ) : null}
      {data.source?.agent_id ? (
        <small className="canvas-node-source" dir="auto">
          {data.sourceLabel}: {data.source.agent_id}
        </small>
      ) : null}
    </NodeFrame>
  );
}

function sameNodeProps(left, right) {
  if (left.id !== right.id || left.selected !== right.selected || left.dragging !== right.dragging) return false;
  const leftData = left.data || {};
  const rightData = right.data || {};
  return [
    'agent_id', 'agentInstructionLabel', 'agentInstructionPlaceholder', 'artefact_id',
    'approvalBlockedLabel', 'approvalPolicyLabel', 'approvalPolicyName',
    'approvalProgressLabel', 'approvalQuestionMissingLabel', 'approvalStatus',
    'approvalStatusLabel', 'approval_question', 'blockedByApproval',
    'bluebox', 'bluebox_instance', 'blueboxBadgeLabel', 'blueboxImportedLabel',
    'blueboxModifiedLabel', 'blueboxSavedLabel',
    'custom_instructions', 'display_name', 'emoji', 'groupCollapsed', 'groupCollapsedLabel',
    'groupDropTarget', 'groupHint', 'groupMemberCountLabel', 'emptyContentLabel',
    'halState', 'halStateLabel', 'halScriptSource', 'halScriptDraftLabel',
    'layout_height', 'layout_width', 'shared_file_id', 'fileShareLanguage',
    'access', 'artefactLabel', 'artefact_revision', 'artefact_type', 'capabilities',
    'offlineLabel', 'onlineLabel', 'online',
    'preview', 'preview_text', 'previewAudioLabel', 'previewDocumentLabel',
    'previewDraftLabel', 'previewEmptyLabel', 'previewFailedLabel', 'previewFormalLabel',
    'previewImageLabel', 'previewNotesLabel', 'previewPendingLabel', 'previewResourceLabel',
    'previewReviewedLabel', 'previewSpreadsheetLabel', 'previewTranscriptLabel',
    'previewTranslationLabel', 'previewUnavailableLabel', 'previewVideoLabel',
    'referenceMissingLabel',
    'resource_missing', 'revisionLabel', 'rtl', 'sourceLabel', 'statusLabel',
    'runtimeArtifactSha256', 'runtimeStatus', 'runtimeStatusLabel',
    'task_status', 'text', 'textLabel', 'title',
  ].every((key) => leftData[key] === rightData[key]);
}

export const NoteNode = memo(NoteNodeComponent, sameNodeProps);
export const AgentNode = memo(AgentNodeComponent, sameNodeProps);
export const ApprovalNode = memo(ApprovalNodeComponent, sameNodeProps);
export const GroupNode = memo(GroupNodeComponent, sameNodeProps);
export const MessageNode = memo((props) => <ContentNodeComponent {...props} nodeType="message" />, sameNodeProps);
export const ResultNode = memo((props) => <ContentNodeComponent {...props} nodeType="result" />, sameNodeProps);
export const ArtefactNode = memo((props) => <ContentNodeComponent {...props} nodeType="artefact" />, sameNodeProps);
export const TaskNode = memo((props) => <ContentNodeComponent {...props} nodeType="task" />, sameNodeProps);

export const HalNode = memo((props) => <ContentNodeComponent {...props} nodeType="hal" />, sameNodeProps);
