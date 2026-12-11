import path from 'node:path';

import { validateCanvasId } from '../../canvas_store.js';
import { matchesNamespacedContract } from '../../../shared/namespaced_contract.js';
import { readJsonOr, writeAtomicJson } from './sidecar_storage.js';

const BINDING_SCHEMA = 'hashi_canvas_binding/v1';

export function canvasSourceSummary(source) {
  if (!source) return null;
  return {
    system: source.system,
    kind: source.kind,
    id: source.id,
    revision: source.revision,
  };
}

export function canvasBindingSummary(binding, { includeProject = false } = {}) {
  if (!binding) return null;
  return {
    binding_id: binding.binding_id,
    canvas_id: binding.canvas_id,
    ...(includeProject ? { project_ref: binding.project_ref } : {}),
    source: canvasSourceSummary(binding.source),
    adapter: binding.adapter
      ? {
        id: binding.adapter.id,
        version: binding.adapter.version,
      }
      : null,
    last_canvas_revision: binding.last_canvas_revision,
    sync_state: binding.sync_state,
    checked_at: binding.checked_at,
  };
}

export class CanvasBindingStore {
  constructor({ root, now, writeFile = writeAtomicJson } = {}) {
    if (!root) throw new TypeError('CanvasBindingStore requires a sidecar root');
    this.root = path.join(root, 'bindings');
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this.writeFile = writeFile;
  }

  path(canvasId) {
    return path.join(this.root, `${validateCanvasId(canvasId)}.json`);
  }

  get(canvasId) {
    const value = readJsonOr(this.path(canvasId), null);
    return matchesNamespacedContract(value?.schema, BINDING_SCHEMA)
      ? { ...value, schema: BINDING_SCHEMA }
      : null;
  }

  set(canvasIdValue, value) {
    const canvasId = validateCanvasId(canvasIdValue);
    const current = this.get(canvasId);
    const record = {
      schema: BINDING_SCHEMA,
      binding_id: String(value.binding_id || current?.binding_id || `binding-${canvasId}`).slice(0, 160),
      canvas_id: canvasId,
      project_ref: String(value.project_ref || current?.project_ref || '').slice(0, 240),
      source: Object.hasOwn(value, 'source')
        ? structuredClone(value.source)
        : current?.source || null,
      adapter: value.adapter ? structuredClone(value.adapter) : current?.adapter || {
        id: 'generic/v1',
        version: '1.0.0',
      },
      semantic_key_map: structuredClone(value.semantic_key_map || current?.semantic_key_map || {}),
      relation_key_map: structuredClone(value.relation_key_map || current?.relation_key_map || {}),
      source_document_fingerprint: structuredClone(
        Object.hasOwn(value, 'source_document_fingerprint')
          ? value.source_document_fingerprint
          : (current?.source_document_fingerprint || null),
      ),
      source_node_fingerprints: structuredClone(
        Object.hasOwn(value, 'source_node_fingerprints')
          ? value.source_node_fingerprints
          : (current?.source_node_fingerprints || {}),
      ),
      source_edge_fingerprints: structuredClone(
        Object.hasOwn(value, 'source_edge_fingerprints')
          ? value.source_edge_fingerprints
          : (current?.source_edge_fingerprints || {}),
      ),
      last_canvas_revision: Number(value.last_canvas_revision ?? current?.last_canvas_revision ?? 0),
      sync_state: String(value.sync_state || current?.sync_state || 'snapshot').slice(0, 40),
      checked_at: value.checked_at || this.now(),
      created_at: current?.created_at || this.now(),
      created_by: String(value.created_by || current?.created_by || '').slice(0, 160),
    };
    this.writeFile(this.path(canvasId), record);
    return record;
  }

  detach(canvasId) {
    const current = this.get(canvasId);
    if (!current) return null;
    return this.set(canvasId, {
      ...current,
      source: null,
      source_document_fingerprint: null,
      source_node_fingerprints: {},
      source_edge_fingerprints: {},
      sync_state: 'detached',
      checked_at: this.now(),
    });
  }
}
