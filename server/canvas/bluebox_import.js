import crypto from 'node:crypto';

import {
  CanvasStoreError,
  normalizeCanvasDocument,
} from '../canvas_store.js';
import { annotatePortableReferences } from '../canvas_portable.js';

export const BLUEBOX_INSTANCE_SCHEMA = 'hashi_canvas_bluebox_instance/v1';
export const BLUEBOX_ORIGIN_SCHEMA = 'hashi_canvas_bluebox_origin/v1';

const OPERATION_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;

function importError(code, message, status = 400, details = {}) {
  return new CanvasStoreError(code, message, status, details);
}

function clone(value) {
  return structuredClone(value);
}

function shortHash(value, length = 20) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex').slice(0, length);
}

function operationId(value) {
  const id = String(value || '').trim();
  if (!OPERATION_ID.test(id)) {
    throw importError('bluebox_import_invalid', 'operation_id is invalid');
  }
  return id;
}

function provenance(version, importId, now, schema) {
  return {
    schema,
    import_id: importId,
    bluebox_id: version.bluebox_id,
    version: version.version,
    reference: version.reference,
    name: version.name,
    purpose: version.purpose,
    input_hint: version.input_hint,
    output_hint: version.output_hint,
    semantic_hash: version.semantic_hash,
    imported_at: now,
  };
}

function defaultInsertPosition(document) {
  const roots = document.nodes.filter((node) => !node.parentId);
  if (!roots.length) return { x: 80, y: 80 };
  return {
    x: Math.max(...roots.map((node) => Number(node.position?.x) || 0)) + 520,
    y: Math.min(...roots.map((node) => Number(node.position?.y) || 0)),
  };
}

function insertPosition(value, document) {
  if (!value || typeof value !== 'object') return defaultInsertPosition(document);
  const x = Number(value.x);
  const y = Number(value.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw importError('bluebox_import_invalid', 'insert_position is invalid');
  }
  return {
    x: Math.max(-1_000_000, Math.min(1_000_000, x)),
    y: Math.max(-1_000_000, Math.min(1_000_000, y)),
  };
}

function annotatedFragment(version, referenceResolvers = {}) {
  const fragment = version.fragment;
  const now = String(version.saved_at || new Date().toISOString()).slice(0, 80);
  const document = normalizeCanvasDocument({
    schema_version: 3,
    id: 'bluebox-import-preview',
    title: fragment.canvas_title || version.name,
    revision: 0,
    created_at: now,
    updated_at: now,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: fragment.nodes,
    edges: fragment.edges,
  });
  return annotatePortableReferences(document, referenceResolvers);
}

export function previewBlueboxImport(version, referenceResolvers = {}) {
  const annotated = annotatedFragment(version, referenceResolvers);
  const scope = version.fragment.scope;
  return {
    compatible: true,
    summary: {
      id: version.bluebox_id,
      reference: version.reference,
      version: version.version,
      name: version.name,
      purpose: version.purpose,
      scope,
      node_count: annotated.document.nodes.length,
      edge_count: annotated.document.edges.length,
    },
    allowed_modes: scope === 'group' ? ['insert', 'create'] : ['create'],
    default_mode: scope === 'group' ? 'insert' : 'create',
    warnings: annotated.warnings,
  };
}

export function materializeBlueboxInsert(version, targetValue, {
  operation_id: operationIdValue,
  insert_position: insertPositionValue,
  now = new Date().toISOString(),
  ...referenceResolvers
} = {}) {
  if (version.fragment.scope !== 'group') {
    throw importError(
      'bluebox_import_mode_incompatible',
      'A whole-Canvas Bluebox must be imported as a new Canvas.',
      409,
    );
  }
  const importId = operationId(operationIdValue);
  const target = normalizeCanvasDocument(targetValue);
  const annotated = annotatedFragment(version, referenceResolvers);
  const rootSourceId = version.fragment.group_id;
  const root = annotated.document.nodes.find((node) => node.id === rootSourceId);
  if (!root || root.type !== 'group') {
    throw importError('bluebox_import_incompatible', 'Bluebox root Group is missing', 409);
  }

  const seed = shortHash(`${target.id}\u0000${importId}\u0000${version.reference}`, 24);
  const nodeIds = new Map();
  annotated.document.nodes.forEach((node, index) => {
    nodeIds.set(node.id, `bbimp-${seed}-n${index + 1}`);
  });
  const edgeIds = new Map();
  annotated.document.edges.forEach((edge, index) => {
    edgeIds.set(edge.id, `bbimp-${seed}-e${index + 1}`);
  });
  const position = insertPosition(insertPositionValue, target);
  const importedNodes = annotated.document.nodes.map((node) => {
    const isRoot = node.id === rootSourceId;
    return {
      ...clone(node),
      id: nodeIds.get(node.id),
      ...(node.parentId ? { parentId: nodeIds.get(node.parentId) } : {}),
      ...(isRoot ? {
        position,
        data: {
          ...node.data,
          bluebox_instance: provenance(
            version,
            importId,
            now,
            BLUEBOX_INSTANCE_SCHEMA,
          ),
        },
      } : {}),
    };
  });
  const importedEdges = annotated.document.edges.map((edge) => ({
    ...clone(edge),
    id: edgeIds.get(edge.id),
    source: nodeIds.get(edge.source),
    target: nodeIds.get(edge.target),
  }));
  const rootGroupId = nodeIds.get(rootSourceId);
  const existing = target.nodes.some((node) => (
    node.id === rootGroupId
    && node.data?.bluebox_instance?.import_id === importId
    && node.data.bluebox_instance.reference === version.reference
  ));
  const candidate = existing ? target : normalizeCanvasDocument({
    ...target,
    nodes: [...target.nodes, ...importedNodes],
    edges: [...target.edges, ...importedEdges],
  });
  return {
    candidate,
    command: {
      type: 'restore_items',
      payload: { nodes: importedNodes, edges: importedEdges },
    },
    imported_node_ids: importedNodes.map((node) => node.id),
    imported_edge_ids: importedEdges.map((edge) => edge.id),
    root_group_id: rootGroupId,
    existing,
    warnings: annotated.warnings,
    import_id: importId,
  };
}

export function materializeBlueboxCanvas(version, {
  operation_id: operationIdValue,
  title,
  now = new Date().toISOString(),
  ...referenceResolvers
} = {}) {
  const importId = operationId(operationIdValue);
  const annotated = annotatedFragment(version, referenceResolvers);
  const id = `canvas-bluebox-${shortHash(`${importId}\u0000${version.reference}`, 32)}`;
  const document = normalizeCanvasDocument({
    ...annotated.document,
    id,
    title: String(title || version.name || annotated.document.title).trim() || version.name,
    revision: 1,
    created_at: now,
    updated_at: now,
    bluebox_origin: provenance(version, importId, now, BLUEBOX_ORIGIN_SCHEMA),
  });
  return {
    document,
    warnings: annotated.warnings,
    import_id: importId,
  };
}
