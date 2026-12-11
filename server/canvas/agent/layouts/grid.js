import {
  layoutGridRoots,
  layoutGroupedNodes,
} from './layout_geometry.js';

export const gridLayoutAdapter = Object.freeze({
  id: 'grid/v1',
  version: '1.1.0',
  layout({ nodes, direction = 'left_to_right' }) {
    const grouped = layoutGroupedNodes(nodes);
    return {
      positions: [
        ...layoutGridRoots(nodes, grouped.sizeById, { direction }),
        ...grouped.positions,
      ],
      sizes: grouped.sizes,
      warnings: [],
    };
  },
});
