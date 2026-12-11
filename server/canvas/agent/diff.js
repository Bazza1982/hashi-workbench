import { approvalConfigurationHash } from '../../canvas_approval.js';
import { canonicalJson } from './canonical_json.js';

function withoutPosition(node) {
  const { position: _position, ...rest } = node;
  return rest;
}
function itemSummary(item) {
  return {
    id: item.id,
    type: item.type,
    title: String(item.data?.title || item.type).slice(0, 240),
  };
}

function edgeSummary(edge) {
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    relation: edge.relation,
  };
}

export function diffCanvasDocuments(base, target) {
  const baseNodes = new Map(base.nodes.map((node) => [node.id, node]));
  const targetNodes = new Map(target.nodes.map((node) => [node.id, node]));
  const baseEdges = new Map(base.edges.map((edge) => [edge.id, edge]));
  const targetEdges = new Map(target.edges.map((edge) => [edge.id, edge]));

  const nodesAdded = target.nodes
    .filter((node) => !baseNodes.has(node.id))
    .map(itemSummary);
  const nodesRemoved = base.nodes
    .filter((node) => !targetNodes.has(node.id))
    .map(itemSummary);
  const nodesUpdated = target.nodes
    .filter((node) => {
      const previous = baseNodes.get(node.id);
      return previous && canonicalJson(withoutPosition(previous)) !== canonicalJson(withoutPosition(node));
    })
    .map((node) => ({
      before: itemSummary(baseNodes.get(node.id)),
      after: itemSummary(node),
    }));
  const nodesMoved = target.nodes
    .filter((node) => {
      const previous = baseNodes.get(node.id);
      return previous && (
        previous.position.x !== node.position.x
        || previous.position.y !== node.position.y
        || previous.parentId !== node.parentId
      );
    })
    .map((node) => ({
      id: node.id,
      from: {
        x: baseNodes.get(node.id).position.x,
        y: baseNodes.get(node.id).position.y,
        parent_id: baseNodes.get(node.id).parentId || null,
      },
      to: {
        x: node.position.x,
        y: node.position.y,
        parent_id: node.parentId || null,
      },
    }));
  const edgesAdded = target.edges
    .filter((edge) => !baseEdges.has(edge.id))
    .map(edgeSummary);
  const edgesRemoved = base.edges
    .filter((edge) => !targetEdges.has(edge.id))
    .map(edgeSummary);
  const edgesUpdated = target.edges
    .filter((edge) => {
      const previous = baseEdges.get(edge.id);
      return previous && canonicalJson(previous) !== canonicalJson(edge);
    })
    .map((edge) => ({
      before: edgeSummary(baseEdges.get(edge.id)),
      after: edgeSummary(edge),
    }));
  const approvalConfigurationChanged = target.nodes
    .filter((node) => node.type === 'approval' && baseNodes.get(node.id)?.type === 'approval')
    .filter((node) => (
      approvalConfigurationHash(node) !== approvalConfigurationHash(baseNodes.get(node.id))
    ))
    .map((node) => node.id);
  const changeCounts = {
    nodes_added: nodesAdded.length,
    nodes_updated: nodesUpdated.length,
    nodes_removed: nodesRemoved.length,
    nodes_moved: nodesMoved.length,
    edges_added: edgesAdded.length,
    edges_updated: edgesUpdated.length,
    edges_removed: edgesRemoved.length,
    approval_configuration_changed: approvalConfigurationChanged.length,
  };
  const totalStructural = nodesAdded.length
    + nodesUpdated.length
    + nodesRemoved.length
    + edgesAdded.length
    + edgesUpdated.length
    + edgesRemoved.length;
  const risk = nodesRemoved.length || edgesRemoved.length || approvalConfigurationChanged.length
    ? 'high'
    : totalStructural
      ? 'medium'
      : nodesMoved.length
        ? 'low'
        : 'low';
  return {
    nodes_added: nodesAdded,
    nodes_updated: nodesUpdated,
    nodes_removed: nodesRemoved,
    nodes_moved: nodesMoved,
    edges_added: edgesAdded,
    edges_updated: edgesUpdated,
    edges_removed: edgesRemoved,
    bindings_changed: [],
    approval_configuration_changed: approvalConfigurationChanged,
    warnings: [],
    change_counts: changeCounts,
    risk,
    empty: Object.values(changeCounts).every((count) => count === 0),
  };
}
