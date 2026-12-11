import { normalizeCanvasDocument } from '../../canvas_store.js';
import { sha256Json } from './canonical_json.js';

function fieldHash(present, value) {
  return sha256Json(present ? { present: true, value } : { present: false });
}

function nodeFingerprint(node) {
  const data = Object.fromEntries(Object.keys(node?.data || {}).sort().map((key) => [
    key,
    fieldHash(true, node.data[key]),
  ]));
  return {
    full_hash: sha256Json({
      type: node.type,
      data: node.data || {},
      position: node.position,
      parentId: node.parentId,
    }),
    type_hash: fieldHash(true, node.type),
    position_hash: fieldHash(true, node.position),
    parent_hash: fieldHash(Object.hasOwn(node, 'parentId'), node.parentId),
    data,
  };
}

function edgeFingerprint(edge) {
  return sha256Json({
    source: edge.source,
    target: edge.target,
    relation: edge.relation,
  });
}

export function sourceProjectionFingerprints(document, semanticKeyMap = {}, relationKeyMap = {}) {
  const nodes = new Map(document.nodes.map((node) => [node.id, node]));
  const edges = new Map(document.edges.map((edge) => [edge.id, edge]));
  return {
    source_document_fingerprint: {
      title_hash: fieldHash(true, document.title),
    },
    source_node_fingerprints: Object.fromEntries(Object.entries(semanticKeyMap)
      .flatMap(([key, nodeId]) => {
        const node = nodes.get(nodeId);
        return node ? [[key, nodeFingerprint(node)]] : [];
      })),
    source_edge_fingerprints: Object.fromEntries(Object.entries(relationKeyMap)
      .flatMap(([key, edgeId]) => {
        const edge = edges.get(edgeId);
        return edge ? [[key, edgeFingerprint(edge)]] : [];
      })),
  };
}

function mergeNodeData(current, desired, baseline, warn, semanticKey) {
  if (!baseline) return structuredClone(desired.data || {});
  const currentData = current.data || {};
  const desiredData = desired.data || {};
  const output = {};
  const keys = new Set([
    ...Object.keys(currentData),
    ...Object.keys(desiredData),
    ...Object.keys(baseline.data || {}),
  ]);
  for (const key of keys) {
    const currentHas = Object.hasOwn(currentData, key);
    const desiredHas = Object.hasOwn(desiredData, key);
    const baselineHash = baseline.data?.[key];
    const userChanged = baselineHash === undefined
      ? currentHas
      : fieldHash(currentHas, currentData[key]) !== baselineHash;
    if (userChanged) {
      if (currentHas) output[key] = structuredClone(currentData[key]);
      warn('CANVAS_SOURCE_USER_FIELD_PRESERVED', semanticKey);
    } else if (desiredHas) {
      output[key] = structuredClone(desiredData[key]);
    }
  }
  return output;
}

function nodeContentChanged(node, baseline) {
  return Boolean(baseline) && nodeFingerprint(node).full_hash !== baseline.full_hash;
}

export function mergeSourceProjection(base, desired, binding, {
  desiredRelationKeyMap = {},
  desiredSemanticKeyMap = {},
  preservePositions = true,
} = {}) {
  const warnings = [];
  const warningKeys = new Set();
  const warn = (code, itemKey = '') => {
    const key = `${code}\0${itemKey}`;
    if (warningKeys.has(key) || warnings.length >= 64) return;
    warningKeys.add(key);
    warnings.push({
      code,
      message_key: `canvas.agent.warning.${code.toLowerCase()}`,
      ...(itemKey ? { item_key: itemKey } : {}),
    });
  };

  const oldSemanticMap = binding?.semantic_key_map || {};
  const oldRelationMap = binding?.relation_key_map || {};
  const oldDocumentFingerprint = binding?.source_document_fingerprint || null;
  const oldNodeFingerprints = binding?.source_node_fingerprints || {};
  const oldEdgeFingerprints = binding?.source_edge_fingerprints || {};
  const desiredSemanticById = new Map(
    Object.entries(desiredSemanticKeyMap).map(([key, id]) => [id, key]),
  );
  const baseNodes = new Map(base.nodes.map((node) => [node.id, node]));
  const desiredNodes = new Map(desired.nodes.map((node) => [node.id, node]));
  const oldSemanticById = new Map(Object.entries(oldSemanticMap).map(([key, id]) => [id, key]));

  if (
    Object.keys(oldSemanticMap).length
    && (!oldDocumentFingerprint || !Object.keys(oldNodeFingerprints).length)
  ) {
    warn('CANVAS_SOURCE_BASELINE_UNAVAILABLE');
  }

  const nodes = [];
  for (const desiredNode of desired.nodes) {
    const current = baseNodes.get(desiredNode.id);
    const semanticKey = desiredSemanticById.get(desiredNode.id)
      || oldSemanticById.get(desiredNode.id)
      || desiredNode.id;
    if (!current) {
      if (oldNodeFingerprints[semanticKey]) {
        warn('CANVAS_SOURCE_USER_NODE_DELETION_PRESERVED', semanticKey);
        continue;
      }
      nodes.push(structuredClone(desiredNode));
      continue;
    }
    const baseline = oldNodeFingerprints[semanticKey];
    const typeChanged = baseline
      ? fieldHash(true, current.type) !== baseline.type_hash
      : false;
    const next = {
      ...structuredClone(desiredNode),
      type: typeChanged ? current.type : desiredNode.type,
      data: mergeNodeData(current, desiredNode, baseline, warn, semanticKey),
    };
    if (preservePositions) {
      next.position = structuredClone(current.position);
      if (current.parentId) next.parentId = current.parentId;
      else delete next.parentId;
    }
    if (typeChanged) warn('CANVAS_SOURCE_USER_FIELD_PRESERVED', semanticKey);
    nodes.push(next);
  }

  for (const current of base.nodes) {
    if (desiredNodes.has(current.id)) continue;
    const semanticKey = oldSemanticById.get(current.id);
    if (!semanticKey) {
      nodes.push(structuredClone(current));
      continue;
    }
    if (nodeContentChanged(current, oldNodeFingerprints[semanticKey])) {
      nodes.push(structuredClone(current));
      warn('CANVAS_SOURCE_USER_NODE_PRESERVED', semanticKey);
    }
  }

  const nodeIds = new Set(nodes.map((node) => node.id));
  let parentAdded = true;
  while (parentAdded) {
    parentAdded = false;
    for (const node of [...nodes]) {
      if (!node.parentId || nodeIds.has(node.parentId)) continue;
      const parent = baseNodes.get(node.parentId);
      if (!parent) {
        delete node.parentId;
        continue;
      }
      nodes.push(structuredClone(parent));
      nodeIds.add(parent.id);
      parentAdded = true;
      warn('CANVAS_SOURCE_USER_NODE_PRESERVED', oldSemanticById.get(parent.id) || parent.id);
    }
  }

  const oldSourceEdgeIds = new Set(Object.values(oldRelationMap));
  const oldRelationById = new Map(Object.entries(oldRelationMap).map(([key, id]) => [id, key]));
  const desiredRelationById = new Map(
    Object.entries(desiredRelationKeyMap).map(([key, id]) => [id, key]),
  );
  const baseEdges = new Map(base.edges.map((edge) => [edge.id, edge]));
  const desiredEdges = new Map(desired.edges.map((edge) => [edge.id, edge]));
  const edges = [];

  for (const desiredEdge of desired.edges) {
    const relationKey = desiredRelationById.get(desiredEdge.id)
      || oldRelationById.get(desiredEdge.id)
      || desiredEdge.id;
    const current = baseEdges.get(desiredEdge.id);
    const baseline = oldEdgeFingerprints[relationKey];
    if (!current) {
      if (baseline) {
        warn('CANVAS_SOURCE_USER_EDGE_DELETION_PRESERVED', relationKey);
        continue;
      }
      edges.push(structuredClone(desiredEdge));
      continue;
    }
    if (baseline && edgeFingerprint(current) !== baseline) {
      edges.push(structuredClone(current));
      warn('CANVAS_SOURCE_USER_EDGE_PRESERVED', relationKey);
    } else {
      edges.push(structuredClone(desiredEdge));
    }
  }

  for (const current of base.edges) {
    if (desiredEdges.has(current.id)) continue;
    const relationKey = oldRelationById.get(current.id);
    if (!oldSourceEdgeIds.has(current.id)) {
      edges.push(structuredClone(current));
      continue;
    }
    if (relationKey && oldEdgeFingerprints[relationKey]
      && edgeFingerprint(current) !== oldEdgeFingerprints[relationKey]) {
      edges.push(structuredClone(current));
      warn('CANVAS_SOURCE_USER_EDGE_PRESERVED', relationKey);
    }
  }

  for (const edge of edges) {
    for (const endpoint of [edge.source, edge.target]) {
      if (nodeIds.has(endpoint)) continue;
      const baseNode = baseNodes.get(endpoint);
      if (!baseNode) continue;
      nodes.push(structuredClone(baseNode));
      nodeIds.add(endpoint);
      warn('CANVAS_SOURCE_USER_NODE_PRESERVED', oldSemanticById.get(endpoint) || endpoint);
    }
  }
  parentAdded = true;
  while (parentAdded) {
    parentAdded = false;
    for (const node of [...nodes]) {
      if (!node.parentId || nodeIds.has(node.parentId)) continue;
      const parent = baseNodes.get(node.parentId);
      if (!parent) {
        delete node.parentId;
        continue;
      }
      nodes.push(structuredClone(parent));
      nodeIds.add(parent.id);
      parentAdded = true;
      warn('CANVAS_SOURCE_USER_NODE_PRESERVED', oldSemanticById.get(parent.id) || parent.id);
    }
  }
  const validEdges = edges.filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target));
  const currentTitleChanged = oldDocumentFingerprint
    ? fieldHash(true, base.title) !== oldDocumentFingerprint.title_hash
    : true;
  if (currentTitleChanged && base.title !== desired.title) {
    warn('CANVAS_SOURCE_USER_FIELD_PRESERVED', 'canvas.title');
  }
  const document = normalizeCanvasDocument({
    ...desired,
    id: base.id,
    title: currentTitleChanged ? base.title : (desired.title || base.title),
    revision: base.revision,
    created_at: base.created_at,
    updated_at: base.updated_at,
    viewport: structuredClone(base.viewport),
    nodes,
    edges: validEdges,
  });
  return { document, warnings };
}
