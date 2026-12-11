import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  MINATO_SURFACE_BINDING_CONTRACT,
  MINATO_SURFACE_BINDING_SLOTS,
  MINATO_SURFACE_INSTANCE_CONTRACT,
  minatoBindingTargetAccepted,
  normalizeMinatoBindingTarget,
  normalizeMinatoSurfaceInstance,
} from '../../shared/minato_surface_package_contract.js';
import { matchesNamespacedContract } from '../../shared/namespaced_contract.js';
import { writeAtomicJson } from '../canvas/agent/sidecar_storage.js';

const STORE_SCHEMA = 'hashi_minato_surface_instance_store/v1';
const MAX_INSTANCES = 500;

function instanceError(code, message, status = 400) {
  const error = new Error(message);
  error.name = 'MinatoSurfaceInstanceStoreError';
  error.code = code;
  error.status = status;
  error.rpcMessage = status === 404 ? 'NOT_FOUND' : status === 409 ? 'CONFLICT' : 'INVALID_PARAMS';
  error.rpcData = { code };
  return error;
}

function normalizedProject(value) {
  const project = String(value || '').trim();
  if (project.length > 240) {
    throw instanceError('MINATO_PROJECT_INVALID', 'Minato project is invalid.');
  }
  return project;
}

function instanceId(project) {
  if (!project) return 'minato:workspace';
  const digest = crypto.createHash('sha256').update(project.toLowerCase(), 'utf8')
    .digest('hex').slice(0, 24);
  return `minato:project:${digest}`;
}

function emptyInstance(project) {
  return normalizeMinatoSurfaceInstance({
    schema: MINATO_SURFACE_INSTANCE_CONTRACT,
    instance_id: instanceId(project),
    project,
    revision: 0,
    bindings: [],
  });
}

function initialState() {
  return { schema: STORE_SCHEMA, revision: 0, instances: [] };
}

function sameTarget(left, right) {
  return JSON.stringify(left || null) === JSON.stringify(right || null);
}

export class MinatoSurfaceInstanceStore {
  constructor({ root, now, events = null, debugLog = null } = {}) {
    const value = String(root || '').trim();
    if (!value) throw new TypeError('MinatoSurfaceInstanceStore requires root');
    this.file = path.join(path.resolve(value), 'surface_instances.json');
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this.events = events;
    this.debugLog = debugLog;
  }

  #read() {
    if (!fs.existsSync(this.file)) return initialState();
    let state;
    try {
      state = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      throw instanceError(
        'MINATO_SURFACE_INSTANCE_STORE_INVALID',
        'Minato Surface Instance state is invalid.',
        500,
      );
    }
    if (!matchesNamespacedContract(state?.schema, STORE_SCHEMA) || !Array.isArray(state.instances)
      || state.instances.length > MAX_INSTANCES
      || !Number.isSafeInteger(Number(state.revision)) || Number(state.revision) < 0) {
      throw instanceError(
        'MINATO_SURFACE_INSTANCE_STORE_INVALID',
        'Minato Surface Instance state is invalid.',
        500,
      );
    }
    try {
      return {
        schema: STORE_SCHEMA,
        revision: Number(state.revision),
        instances: state.instances.map((record) => normalizeMinatoSurfaceInstance(record)),
      };
    } catch {
      throw instanceError(
        'MINATO_SURFACE_INSTANCE_STORE_INVALID',
        'Minato Surface Instance state is invalid.',
        500,
      );
    }
  }

  #write(state) {
    writeAtomicJson(this.file, state);
  }

  get(projectValue = '') {
    const project = normalizedProject(projectValue);
    const id = instanceId(project);
    return this.#read().instances.find((record) => record.instance_id === id)
      || emptyInstance(project);
  }

  binding(project = '', slot = 'primary_workflow') {
    return this.get(project).bindings.find((record) => record.slot_id === slot) || null;
  }

  primaryCanvasId(project = '') {
    const target = this.binding(project, 'primary_workflow')?.target_ref;
    return target?.system === 'canvas' && target?.kind === 'canvas' ? target.id : '';
  }

  setBinding(slotValue, targetValue, {
    project: projectValue = '',
    expected_revision: expectedRevision,
    principalType = 'unknown',
  } = {}) {
    const project = normalizedProject(projectValue);
    const slotId = String(slotValue || '').trim();
    const slot = MINATO_SURFACE_BINDING_SLOTS.find((candidate) => candidate.id === slotId);
    if (!slot) {
      throw instanceError('MINATO_BINDING_SLOT_UNSUPPORTED', 'Minato Binding slot is unsupported.');
    }
    const target = targetValue === null ? null : normalizeMinatoBindingTarget(targetValue);
    if (target && !minatoBindingTargetAccepted(slot, target)) {
      throw instanceError('MINATO_BINDING_TARGET_INCOMPATIBLE', 'Minato Binding target is incompatible.');
    }
    const state = this.#read();
    const id = instanceId(project);
    const index = state.instances.findIndex((record) => record.instance_id === id);
    const current = index >= 0 ? state.instances[index] : emptyInstance(project);
    if (expectedRevision !== undefined && Number(expectedRevision) !== current.revision) {
      throw instanceError(
        'MINATO_BINDING_REVISION_CONFLICT',
        'Minato Binding changed before this update.',
        409,
      );
    }
    const existing = current.bindings.find((record) => record.slot_id === slot.id)?.target_ref || null;
    if (sameTarget(existing, target)) return { instance: current, changed: false };
    if (index < 0 && state.instances.length >= MAX_INSTANCES) {
      throw instanceError('MINATO_SURFACE_INSTANCE_LIMIT', 'Minato Surface Instance limit reached.', 409);
    }
    const now = this.now();
    const bindings = current.bindings.filter((record) => record.slot_id !== slot.id);
    if (target) {
      bindings.push({
        schema: MINATO_SURFACE_BINDING_CONTRACT,
        slot_id: slot.id,
        target_ref: target,
        updated_at: now,
      });
    }
    const next = normalizeMinatoSurfaceInstance({
      ...current,
      project,
      revision: current.revision + 1,
      bindings,
      created_at: current.created_at || now,
      updated_at: now,
    });
    if (index >= 0) state.instances[index] = next;
    else state.instances.push(next);
    state.revision += 1;
    this.#write(state);
    this.events?.publish?.({
      type: 'minato.surface.invalidated',
      surface_id: next.instance_id,
      revision: next.revision,
      reason: target ? 'binding_updated' : 'binding_cleared',
    });
    this.debugLog?.record?.('minato.surface.binding.updated', {
      instance_id: next.instance_id,
      binding_slot: slot.id,
      binding_revision: next.revision,
      bound: Boolean(target),
      target_system: target?.system || '',
      target_kind: target?.kind || '',
      principal_type: String(principalType || 'unknown').slice(0, 40),
    });
    return { instance: next, changed: true };
  }
}
