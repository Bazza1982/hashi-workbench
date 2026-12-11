import {
  layoutGroupedNodes,
  layoutLayeredRoots,
} from './layout_geometry.js';

function rootId(node, nodesById) {
  return node.parentId && nodesById.has(node.parentId) ? node.parentId : node.id;
}

function cycleWarning(nodes, edges) {
  const ids = new Set(nodes.map((node) => node.id));
  const incoming = new Map([...ids].map((id) => [id, 0]));
  const outgoing = new Map([...ids].map((id) => [id, []]));
  for (const edge of edges) {
    if (!ids.has(edge.source) || !ids.has(edge.target) || edge.source === edge.target) continue;
    incoming.set(edge.target, incoming.get(edge.target) + 1);
    outgoing.get(edge.source).push(edge.target);
  }
  const queue = [...ids].filter((id) => incoming.get(id) === 0);
  let visited = 0;
  while (queue.length) {
    const id = queue.shift();
    visited += 1;
    for (const target of outgoing.get(id)) {
      incoming.set(target, incoming.get(target) - 1);
      if (incoming.get(target) === 0) queue.push(target);
    }
  }
  return visited < ids.size
    ? [{
      code: 'CANVAS_LAYOUT_CYCLE',
      message_key: 'canvas.agent.warning.layout_cycle',
    }]
    : [];
}

export const layeredLayoutAdapter = Object.freeze({
  id: 'layered/v1',
  version: '1.1.0',
  layout({ nodes, edges, direction = 'left_to_right' }) {
    const nodesById = new Map(nodes.map((node) => [node.id, node]));
    const rootEdges = [];
    const seen = new Set();
    for (const edge of edges) {
      const sourceNode = nodesById.get(edge.source);
      const targetNode = nodesById.get(edge.target);
      if (!sourceNode || !targetNode) continue;
      const source = rootId(sourceNode, nodesById);
      const target = rootId(targetNode, nodesById);
      if (source === target) continue;
      const relation = edge.relation || 'related';
      const key = `${source}\0${target}\0${relation}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rootEdges.push({ source, target, relation });
    }
    const grouped = layoutGroupedNodes(nodes);
    const positions = [
      ...layoutLayeredRoots(nodes, rootEdges, grouped.sizeById, { direction }),
      ...grouped.positions,
    ];
    return {
      positions,
      sizes: grouped.sizes,
      warnings: cycleWarning(nodes, edges),
    };
  },
});
