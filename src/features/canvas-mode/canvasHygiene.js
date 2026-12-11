/**
 * Intent Canvas Phase I6 — light hygiene (soft by default).
 * Pure helpers; no network, no secrets, content-free codes only.
 */

import {
  readNamespacedStorageValue,
  removeNamespacedStorageValues,
  writeNamespacedStorageValue,
} from '../workbench-runtime/namespacedStorage.js';

export const HYGIENE_STRICT_STORAGE_KEY = 'hashi.workbench.canvasHygieneStrict';

/** Codes that block Give-to-Agent only when strict mode is on. */
export const HYGIENE_BLOCKING_CODES = Object.freeze([
  'missing_artefact_id',
  'missing_approval_question',
  'missing_approval_agent',
  'approval_self_review',
  'resource_missing',
  'empty_selection',
]);

const BLOCKING = new Set(HYGIENE_BLOCKING_CODES);

/**
 * @typedef {{ code: string, nodeId: string|null, title: string|null, severity: 'soft'|'blocking' }} HygieneHint
 */

// Guidance must be non-blocking by default; only an explicit user opt-in
// can enable strict handoff checks. Existing legacy '0' preferences stay soft.
export function readHygieneStrictMode(storage = globalThis.localStorage) {
  try {
    return readNamespacedStorageValue(storage, HYGIENE_STRICT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeHygieneStrictMode(enabled, storage = globalThis.localStorage) {
  try {
    if (enabled) writeNamespacedStorageValue(storage, HYGIENE_STRICT_STORAGE_KEY, '1');
    else removeNamespacedStorageValues(storage, HYGIENE_STRICT_STORAGE_KEY);
  } catch {
    // Storage unavailable: keep the UI usable in-memory.
  }
}

export function hygieneSeverity(code) {
  return BLOCKING.has(code) ? 'blocking' : 'soft';
}

function nodeTitle(node) {
  return node?.data?.title
    || node?.data?.display_name
    || node?.data?.agent_id
    || node?.data?.artefact_id
    || node?.type
    || node?.id
    || '';
}

/**
 * Collect hygiene hints for a set of canvas nodes (and edges between them).
 * @param {{ nodes?: object[], edges?: object[] }} document
 * @param {{ nodeIds?: string[]|null }} [options] — null/undefined = whole document
 * @returns {HygieneHint[]}
 */
export function collectCanvasHygiene(document, { nodeIds = null } = {}) {
  const nodes = Array.isArray(document?.nodes) ? document.nodes : [];
  const edges = Array.isArray(document?.edges) ? document.edges : [];
  const selected = Array.isArray(nodeIds) && nodeIds.length
    ? nodes.filter((node) => nodeIds.includes(node.id))
    : nodes;
  const selectedIds = new Set(selected.map((node) => node.id));
  const hints = [];

  if (!selected.length) {
    hints.push({
      code: 'empty_selection',
      nodeId: null,
      title: null,
      severity: 'blocking',
    });
    return hints;
  }

  for (const node of selected) {
    if (node.type === 'agent' && !String(node.data?.agent_id || '').trim()) {
      hints.push({
        code: 'missing_agent_id',
        nodeId: node.id,
        title: nodeTitle(node),
        severity: 'soft',
      });
    }
    if (node.type === 'artefact' && !String(node.data?.artefact_id || '').trim()) {
      hints.push({
        code: 'missing_artefact_id',
        nodeId: node.id,
        title: nodeTitle(node),
        severity: 'blocking',
      });
    }
    if (node.data?.resource_missing) {
      hints.push({
        code: 'resource_missing',
        nodeId: node.id,
        title: nodeTitle(node),
        severity: 'blocking',
      });
    }
    if (node.type === 'approval') {
      if (!String(node.data?.approval_question || '').trim()) {
        hints.push({
          code: 'missing_approval_question',
          nodeId: node.id,
          title: nodeTitle(node),
          severity: 'blocking',
        });
      }
      const requesterId = String(node.data?.requester_agent_id || '').trim();
      for (const slot of node.data?.approval_policy?.approvers || []) {
        if (slot.principal_type === 'agent' && !String(slot.principal_id || '').trim()) {
          hints.push({
            code: 'missing_approval_agent',
            nodeId: node.id,
            title: nodeTitle(node),
            severity: 'blocking',
          });
        }
        if (
          requesterId
          && slot.principal_type === 'agent'
          && slot.distinct_from_requester !== false
          && slot.principal_id === requesterId
        ) {
          hints.push({
            code: 'approval_self_review',
            nodeId: node.id,
            title: nodeTitle(node),
            severity: 'blocking',
          });
        }
      }
    }
  }

  const internalEdges = edges.filter(
    (edge) => selectedIds.has(edge.source) && selectedIds.has(edge.target),
  );
  if (selected.length >= 2 && !internalEdges.length) {
    hints.push({
      code: 'no_internal_edges',
      nodeId: null,
      title: null,
      severity: 'soft',
    });
  }

  return hints;
}

export function partitionHygiene(hints = []) {
  const list = Array.isArray(hints) ? hints : [];
  return {
    soft: list.filter((hint) => (hint.severity || hygieneSeverity(hint.code)) === 'soft'),
    blocking: list.filter((hint) => (hint.severity || hygieneSeverity(hint.code)) === 'blocking'),
    all: list,
  };
}

/**
 * Whether handoff should be blocked. Blocking severities block by default.
 */
export function isHygieneBlockingHandoff(hints, { strict = true } = {}) {
  if (!strict) return false;
  return partitionHygiene(hints).blocking.length > 0;
}

export function formatHygieneHint(text, hint) {
  if (!hint) return '';
  const title = hint.title || hint.nodeId || '';
  switch (hint.code) {
    case 'missing_agent_id':
      return (text.hygieneMissingAgent || '').replaceAll('{title}', title);
    case 'missing_artefact_id':
      return (text.hygieneMissingArtefact || '').replaceAll('{title}', title);
    case 'resource_missing':
      return (text.hygieneResourceMissing || '').replaceAll('{title}', title);
    case 'missing_approval_question':
      return (text.hygieneMissingApprovalQuestion || '').replaceAll('{title}', title);
    case 'missing_approval_agent':
      return (text.hygieneMissingApprovalAgent || '').replaceAll('{title}', title);
    case 'approval_self_review':
      return (text.hygieneApprovalSelfReview || '').replaceAll('{title}', title);
    case 'no_internal_edges':
      return text.hygieneNoEdges || hint.code;
    case 'empty_selection':
      return text.hygieneEmptySelection || hint.code;
    default:
      return hint.code;
  }
}
