// Renderer compatibility facade. The implementation lives in shared/ so the
// server-side Agent compiler and the UI cannot drift.
export {
  computeTidyLayout,
  computeTidyLayoutPlan,
  measureCanvasLayoutQuality,
  tidyLayoutChangesPositions,
} from '../../../shared/canvas_layout.js';
