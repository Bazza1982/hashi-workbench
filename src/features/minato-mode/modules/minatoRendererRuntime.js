import { emitDebugUiEvent } from '../../../uiObservability.js';
import { createMinatoRendererRegistry } from './minatoModuleRegistry.js';
import { OFFICIAL_MINATO_RENDERER_PACK } from './officialRenderers.jsx';

export const minatoRendererRegistry = createMinatoRendererRegistry({
  packs: [OFFICIAL_MINATO_RENDERER_PACK],
  onEvent: (event, details) => emitDebugUiEvent(event, details),
});

/**
 * Composition-time seam for reviewed local renderer packs. Surface manifests
 * can select a registered renderer kind, but can never import executable code.
 */
export function registerTrustedMinatoRendererPack(pack) {
  return minatoRendererRegistry.registerPack({ ...pack, optional: pack?.optional === true });
}
