import crypto from 'node:crypto';

import {
  MINATO_MODULE_CONTRACT_VERSION,
} from '../../shared/minato_module_contract.js';
import {
  MINATO_MODULE_HOST_CAPABILITIES,
  MINATO_SURFACE_MANIFEST_V3,
  normalizeMinatoSurfaceManifestV3,
} from '../../shared/minato_surface_v3_contract.js';

// The manifest carries one optional-provider compatibility signal. Emitting one
// warning per recorded failure let historical providers/reconnects accumulate
// past the manifest warning budget, which rejected the whole surface.
export function minatoCompatibilityWarnings(failures) {
  return Array.isArray(failures) && failures.length
    ? Object.freeze([{ code: 'MINATO_OPTIONAL_MODULE_PROVIDER_UNAVAILABLE' }])
    : Object.freeze([]);
}

export class MinatoSurfaceV3Service {
  constructor({ baseService, moduleRegistry, debugLog = null } = {}) {
    if (!baseService || !moduleRegistry) {
      throw new TypeError('MinatoSurfaceV3Service dependencies are incomplete');
    }
    this.baseService = baseService;
    this.moduleRegistry = moduleRegistry;
    this.debugLog = debugLog;
  }

  async getManifest({ project = '', scope = '', caller, correlationId } = {}) {
    const started = process.hrtime.bigint();
    try {
      const base = await this.baseService.getManifest({
        project, scope, caller, correlationId,
      });
      const moduleDefinitions = this.moduleRegistry.listDefinitions();
      const modules = await this.moduleRegistry.createInstances({
        surface: base,
        caller,
        correlation_id: correlationId,
      });
      const compatibilityWarnings = minatoCompatibilityWarnings(
        this.moduleRegistry.listFailures(),
      );
      const revision = `surface-${crypto.createHash('sha256').update(JSON.stringify({
        base_revision: base.revision,
        definitions: moduleDefinitions.map(({ type, version }) => ({ type, version })),
        modules,
      })).digest('hex').slice(0, 24)}`;
      const manifest = normalizeMinatoSurfaceManifestV3({
        ...base,
        schema: MINATO_SURFACE_MANIFEST_V3,
        revision,
        module_contract: MINATO_MODULE_CONTRACT_VERSION,
        host_capabilities: MINATO_MODULE_HOST_CAPABILITIES,
        module_definitions: moduleDefinitions,
        modules,
        compatibility_warnings: compatibilityWarnings,
      });
      this.debugLog?.record?.('minato.surface.v3.completed', {
        has_project: Boolean(manifest.context.project),
        module_count: manifest.modules.length,
        module_definition_count: manifest.module_definitions.length,
        compatibility_warning_count: manifest.compatibility_warnings.length,
        provider_count: this.moduleRegistry.listProviders().length,
        duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
      }, { correlationId });
      return manifest;
    } catch (error) {
      this.debugLog?.record?.('minato.surface.v3.failed', {
        exception_type: String(error?.constructor?.name || 'Error').slice(0, 80),
        error_code: String(error?.code || 'MINATO_SURFACE_UNAVAILABLE').slice(0, 120),
        duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
      }, { severity: 'error', correlationId });
      throw error;
    }
  }
}
