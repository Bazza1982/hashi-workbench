const NODE_HEIGHT_BY_TYPE = Object.freeze({
  agent: 240,
  approval: 264,
  artefact: 520,
  group: 360,
  message: 240,
  note: 264,
  result: 240,
  task: 240,
});

export const CANVAS_LAYOUT_GEOMETRY = Object.freeze({
  cardWidth: 288,
  childGapX: 40,
  childGapY: 40,
  groupBottomInset: 48,
  groupHeaderInset: 72,
  groupMinimumHeight: 360,
  groupMinimumWidth: 576,
  groupPaddingX: 32,
  maximumChildColumns: 2,
  originX: 80,
  originY: 80,
  rootGapX: 96,
  rootGapY: 96,
});

function positiveDimension(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

export function canvasNodeFootprint(node, groupSizes = new Map()) {
  if (node?.type === 'group') {
    const generated = groupSizes.get(node.id);
    return {
      width: positiveDimension(
        generated?.width ?? node.data?.layout_width,
        CANVAS_LAYOUT_GEOMETRY.groupMinimumWidth,
      ),
      height: positiveDimension(
        generated?.height ?? node.data?.layout_height,
        CANVAS_LAYOUT_GEOMETRY.groupMinimumHeight,
      ),
    };
  }
  return {
    width: CANVAS_LAYOUT_GEOMETRY.cardWidth,
    height: NODE_HEIGHT_BY_TYPE[node?.type] || NODE_HEIGHT_BY_TYPE.task,
  };
}

/**
 * Places children relative to their parent and returns the parent dimensions
 * required by those positions. Input order is intentional: an Agent spec's
 * item order is its most direct expression of workflow order.
 */
export function layoutGroupedNodes(nodes = []) {
  const childGroups = new Map();
  for (const node of nodes) {
    if (!node.parentId) continue;
    if (!childGroups.has(node.parentId)) childGroups.set(node.parentId, []);
    childGroups.get(node.parentId).push(node);
  }

  const positions = [];
  const sizes = [];
  const sizeById = new Map();
  for (const [parentId, children] of childGroups) {
    const columnCount = Math.min(
      CANVAS_LAYOUT_GEOMETRY.maximumChildColumns,
      Math.max(1, children.length),
    );
    const rowHeights = [];
    for (let index = 0; index < children.length; index += 1) {
      const row = Math.floor(index / columnCount);
      const footprint = canvasNodeFootprint(children[index]);
      rowHeights[row] = Math.max(rowHeights[row] || 0, footprint.height);
    }

    const rowOffsets = [];
    let nextY = CANVAS_LAYOUT_GEOMETRY.groupHeaderInset;
    for (const height of rowHeights) {
      rowOffsets.push(nextY);
      nextY += height + CANVAS_LAYOUT_GEOMETRY.childGapY;
    }
    children.forEach((node, index) => {
      const column = index % columnCount;
      const row = Math.floor(index / columnCount);
      positions.push({
        id: node.id,
        position: {
          x: CANVAS_LAYOUT_GEOMETRY.groupPaddingX
            + column * (
              CANVAS_LAYOUT_GEOMETRY.cardWidth + CANVAS_LAYOUT_GEOMETRY.childGapX
            ),
          y: rowOffsets[row],
        },
      });
    });

    const contentWidth = (columnCount * CANVAS_LAYOUT_GEOMETRY.cardWidth)
      + ((columnCount - 1) * CANVAS_LAYOUT_GEOMETRY.childGapX)
      + (CANVAS_LAYOUT_GEOMETRY.groupPaddingX * 2);
    const contentHeight = CANVAS_LAYOUT_GEOMETRY.groupHeaderInset
      + rowHeights.reduce((total, height) => total + height, 0)
      + (Math.max(0, rowHeights.length - 1) * CANVAS_LAYOUT_GEOMETRY.childGapY)
      + CANVAS_LAYOUT_GEOMETRY.groupBottomInset;
    const size = {
      width: Math.max(CANVAS_LAYOUT_GEOMETRY.groupMinimumWidth, contentWidth),
      height: Math.max(CANVAS_LAYOUT_GEOMETRY.groupMinimumHeight, contentHeight),
    };
    sizes.push({ id: parentId, ...size });
    sizeById.set(parentId, size);
  }
  return { positions, sizes, sizeById };
}

function rootLevels(roots, edges) {
  const ids = new Set(roots.map((node) => node.id));
  const incoming = new Map([...ids].map((id) => [id, 0]));
  const outgoing = new Map([...ids].map((id) => [id, []]));
  for (const edge of edges) {
    if (!ids.has(edge.source) || !ids.has(edge.target) || edge.source === edge.target) continue;
    incoming.set(edge.target, incoming.get(edge.target) + 1);
    outgoing.get(edge.source).push(edge.target);
  }

  const level = new Map();
  const queue = roots.filter((node) => incoming.get(node.id) === 0).map((node) => node.id);
  for (const id of queue) level.set(id, 0);
  const remainingIncoming = new Map(incoming);
  let head = 0;
  while (head < queue.length) {
    const id = queue[head++];
    const nextLevel = (level.get(id) || 0) + 1;
    for (const target of outgoing.get(id)) {
      level.set(target, Math.max(level.get(target) || 0, nextLevel));
      const remaining = remainingIncoming.get(target) - 1;
      remainingIncoming.set(target, remaining);
      if (remaining === 0) queue.push(target);
    }
  }
  for (const node of roots) {
    if (!level.has(node.id)) level.set(node.id, 0);
  }
  return level;
}

/** Collision-safe layered packing for roots with variable footprints. */
export function layoutLayeredRoots(nodes = [], edges = [], groupSizes = new Map(), {
  direction = 'left_to_right',
} = {}) {
  const roots = nodes.filter((node) => !node.parentId);
  const levels = rootLevels(roots, edges);
  const layers = new Map();
  for (const node of roots) {
    const level = levels.get(node.id) || 0;
    if (!layers.has(level)) layers.set(level, []);
    layers.get(level).push(node);
  }

  const positions = [];
  let primary = direction === 'top_to_bottom'
    ? CANVAS_LAYOUT_GEOMETRY.originY
    : CANVAS_LAYOUT_GEOMETRY.originX;
  for (const level of [...layers.keys()].sort((left, right) => left - right)) {
    const layer = layers.get(level);
    let secondary = direction === 'top_to_bottom'
      ? CANVAS_LAYOUT_GEOMETRY.originX
      : CANVAS_LAYOUT_GEOMETRY.originY;
    let primaryExtent = 0;
    for (const node of layer) {
      const footprint = canvasNodeFootprint(node, groupSizes);
      positions.push({
        id: node.id,
        position: direction === 'top_to_bottom'
          ? { x: secondary, y: primary }
          : { x: primary, y: secondary },
      });
      secondary += (direction === 'top_to_bottom' ? footprint.width : footprint.height)
        + (direction === 'top_to_bottom'
          ? CANVAS_LAYOUT_GEOMETRY.rootGapX
          : CANVAS_LAYOUT_GEOMETRY.rootGapY);
      primaryExtent = Math.max(
        primaryExtent,
        direction === 'top_to_bottom' ? footprint.height : footprint.width,
      );
    }
    primary += primaryExtent + (direction === 'top_to_bottom'
      ? CANVAS_LAYOUT_GEOMETRY.rootGapY
      : CANVAS_LAYOUT_GEOMETRY.rootGapX);
  }
  return positions;
}

/** Collision-safe grid packing for roots with variable footprints. */
export function layoutGridRoots(nodes = [], groupSizes = new Map(), {
  direction = 'left_to_right',
  itemsPerTrack = 4,
} = {}) {
  const roots = nodes.filter((node) => !node.parentId);
  const positions = [];
  let primary = direction === 'top_to_bottom'
    ? CANVAS_LAYOUT_GEOMETRY.originY
    : CANVAS_LAYOUT_GEOMETRY.originX;
  for (let start = 0; start < roots.length; start += itemsPerTrack) {
    const track = roots.slice(start, start + itemsPerTrack);
    let secondary = direction === 'top_to_bottom'
      ? CANVAS_LAYOUT_GEOMETRY.originX
      : CANVAS_LAYOUT_GEOMETRY.originY;
    let primaryExtent = 0;
    for (const node of track) {
      const footprint = canvasNodeFootprint(node, groupSizes);
      positions.push({
        id: node.id,
        position: direction === 'top_to_bottom'
          ? { x: secondary, y: primary }
          : { x: primary, y: secondary },
      });
      secondary += (direction === 'top_to_bottom' ? footprint.width : footprint.height)
        + (direction === 'top_to_bottom'
          ? CANVAS_LAYOUT_GEOMETRY.rootGapX
          : CANVAS_LAYOUT_GEOMETRY.rootGapY);
      primaryExtent = Math.max(
        primaryExtent,
        direction === 'top_to_bottom' ? footprint.height : footprint.width,
      );
    }
    primary += primaryExtent + (direction === 'top_to_bottom'
      ? CANVAS_LAYOUT_GEOMETRY.rootGapY
      : CANVAS_LAYOUT_GEOMETRY.rootGapX);
  }
  return positions;
}
