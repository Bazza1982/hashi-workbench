import {
  MINATO_MODULE_CONTRACT_VERSION,
  MINATO_MODULE_DEFINITION_LIMIT,
  MINATO_MODULE_INSTANCE_LIMIT,
  collectMinatoModuleActions,
  minatoModuleVersionSatisfies,
  normalizeMinatoModuleDefinition,
  normalizeMinatoModuleInstance,
  normalizeMinatoModuleType,
  validateMinatoModulePayload,
} from './minato_module_contract.js';
import {
  MINATO_SURFACE_MANIFEST_V2,
  normalizeMinatoSurfaceManifestV2,
} from './minato_surface_v2_contract.js';
import { matchesNamespacedContract } from './namespaced_contract.js';

export const MINATO_SURFACE_MANIFEST_V3 = 'hashi_minato_surface_manifest/v3';
export const MINATO_SURFACE_WARNING_LIMIT = 64;
export const MINATO_MODULE_HOST_CAPABILITIES = Object.freeze([
  'minato.accessibility.announce',
  'minato.event.subscribe',
  'minato.operation.invoke',
]);

function invalid(field) {
  const error = new Error(`${field} is invalid.`);
  error.name = 'MinatoSurfaceContractError';
  error.code = 'MINATO_SURFACE_INVALID';
  error.field = field;
  error.status = 400;
  throw error;
}

function normalizeCapabilities(value, field) {
  if (!Array.isArray(value) || value.length > 64) invalid(field);
  const output = value.map((item, index) => normalizeMinatoModuleType(item, `${field}[${index}]`));
  if (new Set(output).size !== output.length) invalid(field);
  return Object.freeze(output.sort());
}

function normalizeWarnings(value, field) {
  if (!Array.isArray(value) || value.length > MINATO_SURFACE_WARNING_LIMIT) invalid(field);
  return Object.freeze(value.map((warning, index) => {
    const code = String(warning?.code || '').trim();
    if (!/^[A-Z][A-Z0-9_]{0,119}$/.test(code)) invalid(`${field}[${index}].code`);
    return Object.freeze({ code });
  }));
}

export function normalizeMinatoSurfaceManifestV3(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('manifest');
  if (!matchesNamespacedContract(value.schema, MINATO_SURFACE_MANIFEST_V3)) invalid('manifest.schema');
  const base = normalizeMinatoSurfaceManifestV2({
    ...value,
    schema: MINATO_SURFACE_MANIFEST_V2,
  });
  if (value.module_contract !== MINATO_MODULE_CONTRACT_VERSION) {
    invalid('manifest.module_contract');
  }
  if (!Array.isArray(value.module_definitions)
    || value.module_definitions.length > MINATO_MODULE_DEFINITION_LIMIT) {
    invalid('manifest.module_definitions');
  }
  if (!Array.isArray(value.modules) || value.modules.length > MINATO_MODULE_INSTANCE_LIMIT) {
    invalid('manifest.modules');
  }
  const hostCapabilities = normalizeCapabilities(
    value.host_capabilities || [],
    'manifest.host_capabilities',
  );
  const hostCapabilitySet = new Set(hostCapabilities);
  const definitions = Object.freeze(value.module_definitions.map((definition, index) => (
    normalizeMinatoModuleDefinition(definition, `manifest.module_definitions[${index}]`)
  )));
  const definitionsByType = new Map();
  for (const definition of definitions) {
    if (definitionsByType.has(definition.type)) invalid('manifest.module_definitions');
    if (!minatoModuleVersionSatisfies(MINATO_MODULE_CONTRACT_VERSION, definition.contract_range)) {
      invalid('manifest.module_definitions.contract_range');
    }
    definitionsByType.set(definition.type, definition);
  }
  for (const definition of definitions) {
    if (!definitionsByType.has(definition.fallback_type)) {
      invalid('manifest.module_definitions.fallback_type');
    }
    for (const capability of definition.required_capabilities) {
      if (!hostCapabilitySet.has(capability)) {
        invalid('manifest.module_definitions.required_capabilities');
      }
    }
  }
  const modules = Object.freeze(value.modules.map((module, index) => {
    const normalized = normalizeMinatoModuleInstance(module, `manifest.modules[${index}]`);
    const definition = definitionsByType.get(normalized.type);
    if (!definition) invalid(`manifest.modules[${index}].type`);
    if (normalized.module_version !== definition.version) {
      invalid(`manifest.modules[${index}].module_version`);
    }
    if (!definition.supported_states.includes(normalized.state)) {
      invalid(`manifest.modules[${index}].state`);
    }
    if (!definition.presentations.includes(normalized.layout.presentation)) {
      invalid(`manifest.modules[${index}].layout.presentation`);
    }
    validateMinatoModulePayload(
      normalized.payload,
      definition.payload_schema,
      `manifest.modules[${index}].payload`,
    );
    return normalized;
  }));
  if (new Set(modules.map((module) => module.id)).size !== modules.length) {
    invalid('manifest.modules');
  }
  const operationIds = new Set(base.operations.map((operation) => operation.id));
  for (const module of modules) {
    for (const action of collectMinatoModuleActions(module)) {
      if (!operationIds.has(action.operation_id)) invalid('manifest.modules.actions.operation_id');
    }
  }
  return Object.freeze({
    ...base,
    schema: MINATO_SURFACE_MANIFEST_V3,
    module_contract: MINATO_MODULE_CONTRACT_VERSION,
    host_capabilities: hostCapabilities,
    module_definitions: definitions,
    modules,
    compatibility_warnings: normalizeWarnings(
      value.compatibility_warnings || [],
      'manifest.compatibility_warnings',
    ),
  });
}
