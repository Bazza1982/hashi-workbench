export const GROUP_FALLBACK_SIZE = Object.freeze({ width: 560, height: 360 });
const NODE_FALLBACK_SIZE = Object.freeze({ width: 288, height: 144 });

function nodeSize(node) {
  const fallback = node?.type === 'group' ? GROUP_FALLBACK_SIZE : NODE_FALLBACK_SIZE;
  return {
    width: Number(node?.measured?.width || node?.width) || fallback.width,
    height: Number(node?.measured?.height || node?.height) || fallback.height,
  };
}

export function absoluteCanvasPosition(nodeOrId, nodes = []) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const start = typeof nodeOrId === 'string' ? byId.get(nodeOrId) : nodeOrId;
  if (!start) return null;
  const position = {
    x: Number(start.position?.x) || 0,
    y: Number(start.position?.y) || 0,
  };
  const visited = new Set([start.id]);
  let parentId = start.parentId;
  while (parentId) {
    if (visited.has(parentId)) return null;
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) return null;
    position.x += Number(parent.position?.x) || 0;
    position.y += Number(parent.position?.y) || 0;
    parentId = parent.parentId;
  }
  return position;
}

export function canvasNodeBounds(node, nodes = []) {
  const position = absoluteCanvasPosition(node, nodes);
  if (!position) return null;
  return { ...position, ...nodeSize(node) };
}

function containsPoint(bounds, point) {
  return Boolean(
    bounds
    && point.x >= bounds.x
    && point.x <= bounds.x + bounds.width
    && point.y >= bounds.y
    && point.y <= bounds.y + bounds.height
  );
}

export function findGroupDropTarget(nodes = [], draggedNodeId, excludedIds = []) {
  const dragged = nodes.find((node) => node.id === draggedNodeId);
  if (!dragged || dragged.type === 'group') return null;
  const draggedBounds = canvasNodeBounds(dragged, nodes);
  if (!draggedBounds) return null;
  const centre = {
    x: draggedBounds.x + draggedBounds.width / 2,
    y: draggedBounds.y + draggedBounds.height / 2,
  };
  const excluded = new Set([draggedNodeId, ...excludedIds]);
  return nodes
    .filter((node) => (
      node.type === 'group'
      && !node.data?.collapsed
      && !excluded.has(node.id)
    ))
    .map((node) => ({ node, bounds: canvasNodeBounds(node, nodes) }))
    .filter(({ bounds }) => containsPoint(bounds, centre))
    .sort((left, right) => (
      left.bounds.width * left.bounds.height - right.bounds.width * right.bounds.height
    ))[0]?.node || null;
}

export function buildReparentItems(nodes = [], nodeIds = [], parentId = null) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parent = parentId ? byId.get(parentId) : null;
  if (parentId && parent?.type !== 'group') return [];
  const parentPosition = parent ? absoluteCanvasPosition(parent, nodes) : { x: 0, y: 0 };
  if (!parentPosition) return [];
  const seen = new Set();
  return nodeIds.flatMap((nodeId) => {
    if (seen.has(nodeId)) return [];
    seen.add(nodeId);
    const node = byId.get(nodeId);
    if (!node || node.type === 'group' || node.id === parentId) return [];
    const absolute = absoluteCanvasPosition(node, nodes);
    if (!absolute) return [];
    return [{
      node_id: node.id,
      parent_id: parentId,
      position: {
        x: absolute.x - parentPosition.x,
        y: absolute.y - parentPosition.y,
      },
    }];
  });
}

export function orderedVisibleCanvasNodes(nodes = []) {
  const childrenByParent = new Map();
  for (const node of nodes) {
    if (!node.parentId) continue;
    const children = childrenByParent.get(node.parentId) || [];
    children.push(node);
    childrenByParent.set(node.parentId, children);
  }
  const output = [];
  const added = new Set();
  for (const node of nodes) {
    if (node.parentId) continue;
    output.push(node);
    added.add(node.id);
    if (node.type === 'group' && !node.data?.collapsed) {
      for (const child of childrenByParent.get(node.id) || []) {
        output.push(child);
        added.add(child.id);
      }
    }
  }
  for (const node of nodes) {
    if (!added.has(node.id) && !node.parentId) output.push(node);
  }
  return output;
}
