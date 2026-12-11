import crypto from 'node:crypto';

import {
  MINATO_PROFILE_CONTRACT,
} from '../../shared/minato_profile_contract.js';
import {
  MINATO_MODULE_CONTRACT_VERSION,
  minatoModuleVersionSatisfies,
} from '../../shared/minato_module_contract.js';
import {
  MINATO_SURFACE_BINDING_CONTRACT,
  MINATO_SURFACE_BINDING_SLOTS,
  MINATO_SURFACE_PACKAGE_CONTRACT,
  normalizeMinatoSurfacePackage,
} from '../../shared/minato_surface_package_contract.js';

const SETUP_SCHEMA = 'hashi_minato_surface_setup/v1';
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;

function portabilityError(code, message, status = 400) {
  const error = new Error(message);
  error.name = 'MinatoSurfacePortabilityError';
  error.code = code;
  error.status = status;
  return error;
}

function boundedProject(value) {
  const project = String(value || '').trim();
  if (project.length > 240) {
    throw portabilityError('MINATO_PROJECT_INVALID', 'Minato project is invalid.');
  }
  return project;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(canonical(value)), 'utf8').digest('hex');
}

function packageCore(value) {
  const { package_sha256: _ignored, ...core } = value;
  return core;
}

function sameDigest(left, right) {
  if (!/^[a-f0-9]{64}$/.test(left) || !/^[a-f0-9]{64}$/.test(right)) return false;
  return crypto.timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

function safeFilename(title, sha256) {
  const base = String(title || '')
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'minato-surface';
  return `${base}-${sha256.slice(0, 12)}.hashisurface`;
}

function portableProfile(profile) {
  return {
    title: profile.title,
    base_profile_id: profile.source === 'built_in' ? profile.id : 'operator',
    density: profile.density,
    device: profile.device,
    view_order: profile.view_order || [],
    hidden_views: profile.hidden_views || [],
    emphasis: profile.emphasis || [],
    module_order: profile.module_order || [],
    hidden_modules: profile.hidden_modules || [],
    module_emphasis: profile.module_emphasis || [],
    accessibility: profile.accessibility || {},
  };
}

function candidateRecord(canvas, getCanvasBinding) {
  const id = String(canvas?.id || '').trim();
  if (!IDENTIFIER.test(id)) return null;
  let source = null;
  let sourceState = 'available';
  try {
    const binding = getCanvasBinding?.(id);
    if (binding?.source?.system && binding?.source?.kind && binding?.source?.id) {
      source = {
        system: String(binding.source.system).slice(0, 160),
        kind: String(binding.source.kind).slice(0, 160),
        id: String(binding.source.id).slice(0, 160),
        ...(binding.source.revision
          ? { revision: String(binding.source.revision).slice(0, 160) }
          : {}),
      };
    }
  } catch {
    sourceState = 'degraded';
  }
  return Object.freeze({
    target_ref: Object.freeze({
      system: 'canvas', kind: 'canvas', id,
      revision: String(Number(canvas.revision) || 0),
    }),
    title: String(canvas.title || id).trim().slice(0, 240) || id,
    revision: Number(canvas.revision) || 0,
    node_count: Number(canvas.node_count) || 0,
    recovered: canvas.recovered === true,
    source_state: sourceState,
    ...(source ? { source_ref: Object.freeze(source) } : {}),
  });
}

export class MinatoSurfacePortabilityService {
  constructor({
    instanceStore,
    profileStore,
    moduleRegistry,
    listCanvases,
    getCanvasBinding = null,
    getSurface,
    now,
    debugLog = null,
  } = {}) {
    if (!instanceStore || !profileStore || !moduleRegistry
      || typeof listCanvases !== 'function' || typeof getSurface !== 'function') {
      throw new TypeError('MinatoSurfacePortabilityService dependencies are incomplete');
    }
    this.instanceStore = instanceStore;
    this.profileStore = profileStore;
    this.moduleRegistry = moduleRegistry;
    this.listCanvases = listCanvases;
    this.getCanvasBinding = getCanvasBinding;
    this.getSurface = getSurface;
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this.debugLog = debugLog;
  }

  candidates() {
    return (this.listCanvases() || [])
      .map((canvas) => candidateRecord(canvas, this.getCanvasBinding))
      .filter(Boolean);
  }

  // The setup payload and every target check read the whole Canvas library, so
  // a Canvas's position in the library never decides whether it can be bound,
  // offered for selection or reported as missing.
  hasCanvasTarget(value) {
    const target = String(value || '').trim();
    if (!IDENTIFIER.test(target)) return false;
    return (this.listCanvases() || [])
      .some((canvas) => String(canvas?.id || '').trim() === target);
  }

  canvasTargetIds() {
    return new Set((this.listCanvases() || [])
      .map((canvas) => String(canvas?.id || '').trim())
      .filter((id) => IDENTIFIER.test(id)));
  }

  setup(projectValue = '', { correlationId } = {}) {
    const project = boundedProject(projectValue);
    const instance = this.instanceStore.get(project);
    const candidates = this.candidates();
    this.debugLog?.record?.('minato.surface.setup.read', {
      instance_id: instance.instance_id,
      binding_revision: instance.revision,
      binding_count: instance.bindings.length,
      candidate_count: candidates.length,
      has_project: Boolean(project),
    }, { correlationId });
    return Object.freeze({
      schema: SETUP_SCHEMA,
      instance,
      binding_slots: MINATO_SURFACE_BINDING_SLOTS,
      candidates: Object.freeze(candidates),
    });
  }

  updateBinding({
    project: projectValue = '',
    slot_id: slotId,
    canvas_id: canvasIdValue = '',
    expected_revision: expectedRevision,
  } = {}, context = {}) {
    const project = boundedProject(projectValue);
    const canvasId = String(canvasIdValue || '').trim();
    if (canvasId && !this.hasCanvasTarget(canvasId)) {
      throw portabilityError('MINATO_BINDING_TARGET_NOT_FOUND', 'Canvas Binding target was not found.', 404);
    }
    return this.instanceStore.setBinding(
      slotId,
      canvasId ? { system: 'canvas', kind: 'canvas', id: canvasId } : null,
      {
        project,
        expected_revision: expectedRevision,
        principalType: context?.caller?.principal_type,
      },
    );
  }

  async exportSurface({
    project: projectValue = '',
    include_binding_hints: includeBindingHints = false,
    caller,
    correlationId,
  } = {}) {
    const project = boundedProject(projectValue);
    const manifest = await this.getSurface({ project, caller, correlationId });
    const canonicalProject = manifest.context?.project?.title || project;
    const instance = this.instanceStore.get(canonicalProject);
    const requirements = [];
    const seen = new Set();
    for (const module of manifest.modules || []) {
      if (seen.has(module.type)) continue;
      seen.add(module.type);
      requirements.push({ type: module.type, version: module.module_version });
    }
    requirements.sort((left, right) => left.type.localeCompare(right.type));
    const core = normalizeMinatoSurfacePackage({
      schema: MINATO_SURFACE_PACKAGE_CONTRACT,
      created_at: this.now(),
      profile: portableProfile(manifest.profile),
      binding_slots: MINATO_SURFACE_BINDING_SLOTS,
      module_requirements: requirements,
      binding_hints: includeBindingHints
        ? instance.bindings.map((binding) => ({
          slot_id: binding.slot_id,
          target_ref: binding.target_ref,
        }))
        : [],
      source_contracts: {
        surface: manifest.schema,
        profile: MINATO_PROFILE_CONTRACT,
        module: MINATO_MODULE_CONTRACT_VERSION,
        binding: MINATO_SURFACE_BINDING_CONTRACT,
      },
    }, { requireIntegrity: false });
    const packageSha256 = digest(core);
    const portablePackage = Object.freeze({ ...core, package_sha256: packageSha256 });
    this.debugLog?.record?.('minato.surface.export.completed', {
      package_sha256: packageSha256,
      profile_source: manifest.profile.source,
      module_requirement_count: requirements.length,
      binding_hint_count: portablePackage.binding_hints.length,
      has_project: Boolean(canonicalProject),
    }, { correlationId });
    return Object.freeze({
      filename: safeFilename(manifest.profile.title, packageSha256),
      package: portablePackage,
    });
  }

  importSurface(rawPackage, {
    project: projectValue = '',
    caller,
    correlationId,
  } = {}) {
    const project = boundedProject(projectValue);
    let portablePackage;
    try {
      portablePackage = normalizeMinatoSurfacePackage(rawPackage);
    } catch (error) {
      this.debugLog?.record?.('minato.surface.import.rejected', {
        error_code: String(error?.code || 'MINATO_SURFACE_PACKAGE_INVALID').slice(0, 120),
        exception_type: String(error?.constructor?.name || 'Error').slice(0, 80),
      }, { severity: 'warning', correlationId });
      throw error;
    }
    // Verify the bytes the user supplied before the normalizer rewrites an
    // earlier product namespace to the current Workbench contracts.
    const calculated = digest(packageCore(rawPackage));
    if (!sameDigest(calculated, portablePackage.package_sha256)) {
      this.debugLog?.record?.('minato.surface.import.rejected', {
        error_code: 'MINATO_SURFACE_PACKAGE_TAMPERED',
        exception_type: 'MinatoSurfacePortabilityError',
      }, { severity: 'warning', correlationId });
      throw portabilityError('MINATO_SURFACE_PACKAGE_TAMPERED', 'Minato Surface package integrity failed.', 409);
    }
    const missingModules = [];
    const incompatibleModules = [];
    for (const requirement of portablePackage.module_requirements) {
      const installed = this.moduleRegistry.descriptor(requirement.type);
      if (!installed) missingModules.push(requirement.type);
      else if (!minatoModuleVersionSatisfies(installed.version, `^${requirement.version}`)) {
        incompatibleModules.push(requirement.type);
      }
    }
    const supportedSlots = new Set(MINATO_SURFACE_BINDING_SLOTS.map((slot) => slot.id));
    const unsupportedSlots = portablePackage.binding_slots
      .map((slot) => slot.id)
      .filter((slot) => !supportedSlots.has(slot));
    const availableCanvasIds = this.canvasTargetIds();
    const bindingHints = portablePackage.binding_hints.map((hint) => ({
      slot_id: hint.slot_id,
      target_available: hint.target_ref.system === 'canvas'
        && hint.target_ref.kind === 'canvas'
        && availableCanvasIds.has(hint.target_ref.id),
    }));
    let baseProfileId = portablePackage.profile.base_profile_id;
    let baseProfileFallback = false;
    try {
      this.profileStore.getProfile(baseProfileId);
    } catch {
      baseProfileId = 'operator';
      baseProfileFallback = true;
    }
    const proposal = this.profileStore.propose({
      ...portablePackage.profile,
      base_profile_id: baseProfileId,
      project,
      source_refs: portablePackage.binding_hints.map((hint) => hint.target_ref),
    }, { caller });
    const preview = Object.freeze({
      package_sha256: portablePackage.package_sha256,
      module_requirement_count: portablePackage.module_requirements.length,
      missing_modules: Object.freeze(missingModules),
      incompatible_modules: Object.freeze(incompatibleModules),
      unsupported_binding_slots: Object.freeze(unsupportedSlots),
      binding_hints: Object.freeze(bindingHints),
      base_profile_fallback: baseProfileFallback,
    });
    this.debugLog?.record?.('minato.surface.import.proposed', {
      package_sha256: portablePackage.package_sha256,
      proposal_id: proposal.proposal_id,
      module_requirement_count: preview.module_requirement_count,
      missing_module_count: missingModules.length,
      incompatible_module_count: incompatibleModules.length,
      unsupported_binding_slot_count: unsupportedSlots.length,
      binding_hint_count: bindingHints.length,
      has_project: Boolean(project),
    }, { correlationId });
    return Object.freeze({ proposal, preview });
  }
}
