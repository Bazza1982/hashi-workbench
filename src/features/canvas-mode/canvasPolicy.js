import {
  CANVAS_EDGE_RELATIONS,
  canvasEdgeFlowEndpoints,
  normalizeCanvasEdgeRelation,
} from '../../../shared/canvas_edge_semantics.js';
import {
  readNamespacedStorageValue,
  removeNamespacedStorageValues,
  writeNamespacedStorageValue,
} from '../workbench-runtime/namespacedStorage.js';

export { CANVAS_EDGE_RELATIONS, canvasEdgeFlowEndpoints };

export const CANVAS_DEFAULT_ID = 'default';

/** localStorage key for last-opened Intent Canvas (L0 navigation only). */
export const ACTIVE_CANVAS_STORAGE_KEY = 'hashi.workbench.activeCanvasId';

export function readStoredActiveCanvasId(storage = globalThis.localStorage) {
  try {
    const value = readNamespacedStorageValue(storage, ACTIVE_CANVAS_STORAGE_KEY);
    if (!value || typeof value !== 'string') return null;
    const id = value.trim();
    return id || null;
  } catch {
    return null;
  }
}

export function writeStoredActiveCanvasId(canvasId, storage = globalThis.localStorage) {
  try {
    const id = String(canvasId || '').trim();
    if (!id) {
      removeNamespacedStorageValues(storage, ACTIVE_CANVAS_STORAGE_KEY);
      return;
    }
    writeNamespacedStorageValue(storage, ACTIVE_CANVAS_STORAGE_KEY, id);
  } catch {
    // private mode / quota — navigation still works without persistence
  }
}

let requestedCanvasId = null;

export function requestCanvasNavigation(canvasId) {
  requestedCanvasId = canvasId;
  writeStoredActiveCanvasId(canvasId);
}

export function takeCanvasNavigationRequest() {
  const canvasId = requestedCanvasId;
  requestedCanvasId = null;
  return canvasId;
}

export function formatCanvasListMeta(entry, text) {
  const nodes = Number.isFinite(Number(entry?.node_count)) ? Number(entry.node_count) : 0;
  const updated = entry?.updated_at ? String(entry.updated_at) : '';
  const nodeLabel = text?.canvasSwitcherNodes
    ? text.canvasSwitcherNodes.replaceAll('{count}', String(nodes))
    : `${nodes} nodes`;
  if (!updated) return nodeLabel;
  const day = updated.slice(0, 10);
  return day ? `${nodeLabel} · ${day}` : nodeLabel;
}

const EDGE_PRESENTATIONS = Object.freeze({
  related: Object.freeze({
    className: 'canvas-edge--related',
    color: 'var(--canvas-edge-related)',
    directed: false,
  }),
  derived_from: Object.freeze({
    className: 'canvas-edge--derived-from',
    color: 'var(--canvas-edge-derived-from)',
    directed: true,
  }),
  sent_to: Object.freeze({
    className: 'canvas-edge--sent-to',
    color: 'var(--canvas-edge-sent-to)',
    directed: true,
  }),
  depends_on: Object.freeze({
    className: 'canvas-edge--depends-on',
    color: 'var(--canvas-edge-depends-on)',
    directed: true,
  }),
});

export const CANVAS_PLACEMENT = Object.freeze({
  columns: 4,
  originX: 64,
  originY: 64,
  stepX: 304,
  stepY: 224,
});

export function nextCanvasPosition(nodeCount = 0) {
  const safeCount = Math.max(0, Math.floor(Number(nodeCount) || 0));
  return {
    x: CANVAS_PLACEMENT.originX + (safeCount % CANVAS_PLACEMENT.columns) * CANVAS_PLACEMENT.stepX,
    y: CANVAS_PLACEMENT.originY + Math.floor(safeCount / CANVAS_PLACEMENT.columns) * CANVAS_PLACEMENT.stepY,
  };
}

export function canvasMessageReference(agentId, message) {
  if (message?.messageRef) return message.messageRef;
  if (message?.optimisticId) return message.optimisticId;
  return [agentId, message?.role || 'message', message?.timestamp || 'unknown']
    .map((part) => encodeURIComponent(String(part)))
    .join(':');
}

export function contentNodes(nodes = []) {
  return nodes.filter(Boolean);
}

export function canvasEdgePresentation(relationValue) {
  const relation = normalizeCanvasEdgeRelation(relationValue);
  return {
    relation,
    ...EDGE_PRESENTATIONS[relation],
  };
}

export function isEditableTarget(target) {
  return Boolean(target?.closest?.('input, textarea, select, [contenteditable="true"]'));
}

export function canvasNodeSummary(node) {
  const title = node?.data?.title || node?.data?.display_name || node?.type || 'Node';
  const text = node?.data?.text
    || node?.data?.approval_question
    || node?.data?.custom_instructions
    || node?.data?.artefact_id
    || node?.data?.agent_id
    || '';
  return { title, text, type: node?.type || 'note' };
}

/** Keep free-floating content nodes above large group frames for hit-testing. */
export function canvasNodeStackLayer(node) {
  if (!node) return 1;
  if (node.type === 'group') return 1;
  if (node.type === 'message') return 8;
  if (node.type === 'approval') return 7;
  if (node.type === 'note' || node.type === 'result' || node.type === 'task') return 6;
  if (node.type === 'artefact' || node.type === 'agent') return 5;
  return 3;
}
