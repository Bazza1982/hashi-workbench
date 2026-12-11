import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  CanvasStoreError,
  normalizeCanvasDocument,
} from '../canvas_store.js';
import { readJsonOr, writeAtomicJson } from './agent/sidecar_storage.js';
import {
  requireAuthenticatedCanvasCaller,
} from './agent/errors.js';
import { resetApprovalRuntimeData } from '../../shared/canvas_approval_contract.js';
import { matchesNamespacedContract } from '../../shared/namespaced_contract.js';
import {
  BLUEBOX_PORTABLE_MIME,
  decodePortableBluebox,
  encodePortableBluebox,
  portableBlueboxFilename,
} from './bluebox_portable.js';
import {
  materializeBlueboxCanvas,
  materializeBlueboxInsert,
  previewBlueboxImport,
} from './bluebox_import.js';
import {
  BLUEBOX_PROTECTED_MIME,
  decryptProtectedBluebox,
  encryptPortableBluebox,
  generateRecoveryKey,
  isProtectedBlueboxContainer,
  protectedBlueboxFilename,
} from '../canvas_protected.js';

export const BLUEBOX_SCHEMA = 'hashi_canvas_bluebox/v1';
export const BLUEBOX_CONTRACT = 'HASHI_CANVAS_BLUEBOX_V1';

const BLUEBOX_ID = /^bluebox-[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const OPERATION_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const MAX_VERSIONS = 1000;

function blueboxError(code, message, status = 400, details = {}) {
  return new CanvasStoreError(code, message, status, details);
}

function requiredText(value, maximum, field) {
  const text = String(value ?? '').trim();
  if (!text) throw blueboxError('bluebox_invalid', `${field} is required`);
  if (text.length > maximum) {
    throw blueboxError('bluebox_limit_exceeded', `${field} is too long`, 413);
  }
  return text;
}

function optionalText(value, maximum, field) {
  const text = String(value ?? '').trim();
  if (text.length > maximum) {
    throw blueboxError('bluebox_limit_exceeded', `${field} is too long`, 413);
  }
  return text;
}

function clone(value) {
  return structuredClone(value);
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]),
  );
}

function sha256(value) {
  return crypto.createHash('sha256')
    .update(JSON.stringify(canonicalize(value)), 'utf8')
    .digest('hex');
}

function versionContentHash(version) {
  const copy = clone(version);
  delete copy.content_hash;
  return sha256(copy);
}

function semanticNodeData(node) {
  const data = clone(node.data || {});
  for (const key of [
    'approval_decisions',
    'approval_dispatches',
    'approval_history',
    'approval_request',
    'approval_requester_dispatch',
    'approval_status',
    'bluebox',
    'bluebox_instance',
    'collapsed',
    'layout_height',
    'layout_width',
    'online',
    'preview',
    'preview_text',
    'resource_missing',
    'runtime_status',
    'status',
    'task_status',
  ]) delete data[key];
  return data;
}

function semanticProjection(fragment, semantics) {
  return {
    semantics,
    nodes: fragment.nodes.map((node) => ({
      id: node.id,
      type: node.type,
      ...(node.parentId ? { parent_id: node.parentId } : {}),
      data: semanticNodeData(node),
    })),
    relations: fragment.edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      relation: edge.relation,
    })),
  };
}

function semanticsFrom(values, fallback = {}) {
  return {
    name: requiredText(values?.name ?? fallback.name, 240, 'name'),
    purpose: optionalText(values?.purpose ?? fallback.purpose, 4_000, 'purpose'),
    input_hint: optionalText(values?.input_hint ?? fallback.input_hint, 2_000, 'input_hint'),
    output_hint: optionalText(values?.output_hint ?? fallback.output_hint, 2_000, 'output_hint'),
  };
}

function publicManifest(manifest) {
  return {
    schema: manifest.schema,
    id: manifest.id,
    reference: `bluebox:${manifest.id}@${manifest.current_version}`,
    name: manifest.name,
    purpose: manifest.purpose,
    input_hint: manifest.input_hint,
    output_hint: manifest.output_hint,
    current_version: manifest.current_version,
    snapshot_hash: manifest.snapshot_hash,
    source: clone(manifest.source),
    created_at: manifest.created_at,
    updated_at: manifest.updated_at,
  };
}

function publicVersion(version, { includeFragment = false, includeContext = false } = {}) {
  return {
    schema: version.schema,
    bluebox_id: version.bluebox_id,
    version: version.version,
    reference: version.reference,
    name: version.name,
    purpose: version.purpose,
    input_hint: version.input_hint,
    output_hint: version.output_hint,
    semantic_hash: version.semantic_hash,
    content_hash: version.content_hash,
    semantic_changed: version.semantic_changed,
    source: clone(version.source),
    node_count: version.fragment.nodes.length,
    edge_count: version.fragment.edges.length,
    note: version.note,
    saved_at: version.saved_at,
    ...(includeFragment ? { fragment: clone(version.fragment) } : {}),
    ...(includeContext ? { agent_context: serializeBlueboxAgentContext(version) } : {}),
  };
}

function validateScope(scope, groupId) {
  const normalized = String(scope || (groupId ? 'group' : 'whole'));
  if (!['group', 'whole'].includes(normalized)) {
    throw blueboxError('bluebox_invalid', 'scope must be group or whole');
  }
  return normalized;
}

export function captureBlueboxFragment(documentValue, {
  scope: scopeValue,
  group_id: groupIdValue,
} = {}) {
  const document = normalizeCanvasDocument(documentValue);
  const groupId = String(groupIdValue || '');
  const scope = validateScope(scopeValue, groupId);
  let nodeIds;
  if (scope === 'group') {
    const group = document.nodes.find((node) => node.id === groupId);
    if (!group) throw blueboxError('bluebox_source_missing', 'Bluebox group was not found', 404);
    if (group.type !== 'group') {
      throw blueboxError('bluebox_invalid', 'Bluebox group_id must identify a group');
    }
    nodeIds = new Set([
      group.id,
      ...document.nodes.filter((node) => node.parentId === group.id).map((node) => node.id),
    ]);
  } else {
    nodeIds = new Set(document.nodes.map((node) => node.id));
  }
  if (!nodeIds.size) {
    throw blueboxError('bluebox_invalid', 'A Bluebox cannot be empty');
  }
  const nodes = document.nodes
    .filter((node) => nodeIds.has(node.id))
    .map((node) => {
      const next = clone(node);
      if (next.data) {
        delete next.data.bluebox;
        delete next.data.bluebox_instance;
        delete next.data.online;
        delete next.data.resource_missing;
        delete next.data.runtime_status;
        delete next.data.status;
        if (next.type === 'task') next.data.task_status = 'todo';
        if (next.type === 'approval') next.data = resetApprovalRuntimeData(next.data);
      }
      return next;
    });
  const edges = document.edges
    .filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target))
    .map(clone);
  return {
    scope,
    canvas_title: document.title,
    ...(scope === 'group' ? { group_id: groupId } : {}),
    nodes,
    edges,
  };
}

export function blueboxSemanticHash(fragment, semantics) {
  return sha256(semanticProjection(fragment, semantics));
}

export function serializeBlueboxAgentContext(version) {
  const lines = [
    '[HASHI BLUEBOX v1]',
    `Reference: ${version.reference}`,
    `Identity: ${version.bluebox_id}`,
    `Version: ${version.version}`,
    `Name: ${version.name}`,
    `Purpose: ${version.purpose || 'Not specified'}`,
    `Input: ${version.input_hint || 'Not specified'}`,
    `Output: ${version.output_hint || 'Not specified'}`,
    'Meaning: a reusable, versioned package of Canvas intent. The Bluebox envelope does not itself execute a Nagare or workflow.',
    `Contains: ${version.fragment.nodes.length} nodes, ${version.fragment.edges.length} relations`,
    '',
    'Items:',
  ];
  for (const node of version.fragment.nodes) {
    const title = String(node.data?.title || node.data?.display_name || node.type);
    const body = String(
      node.data?.text
      || node.data?.custom_instructions
      || node.data?.approval_question
      || '',
    ).replace(/\s+/g, ' ').trim().slice(0, 600);
    const references = [
      node.data?.agent_id ? `agent:${node.data.agent_id}` : '',
      node.data?.artefact_id ? `artefact:${node.data.artefact_id}` : '',
    ].filter(Boolean).join(', ');
    lines.push(`- ${node.id} [${node.type}] ${title}${references ? ` (${references})` : ''}${body ? ` — ${body}` : ''}`);
  }
  if (version.fragment.edges.length) {
    lines.push('', 'Relationships:');
    for (const edge of version.fragment.edges) {
      lines.push(`- ${edge.source} --${edge.relation}--> ${edge.target}`);
    }
  }
  lines.push('', '[/HASHI BLUEBOX]');
  return lines.join('\n');
}

export class CanvasBlueboxStore {
  constructor({ root, now, writeFile = writeAtomicJson } = {}) {
    if (!root) throw new TypeError('CanvasBlueboxStore requires root');
    this.root = path.resolve(root);
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this.writeFile = writeFile;
  }

  paths(id) {
    if (!BLUEBOX_ID.test(String(id || ''))) {
      throw blueboxError('bluebox_invalid', 'Bluebox identity is invalid');
    }
    const directory = path.join(this.root, id);
    return {
      directory,
      manifest: path.join(directory, 'manifest.json'),
      version: (number) => path.join(directory, 'versions', `${String(number).padStart(6, '0')}.json`),
    };
  }

  readManifest(id) {
    const paths = this.paths(id);
    const manifest = readJsonOr(paths.manifest, null);
    if (!manifest) throw blueboxError('bluebox_not_found', 'Bluebox was not found', 404);
    if (!matchesNamespacedContract(manifest.schema, BLUEBOX_SCHEMA) || manifest.id !== id) {
      throw blueboxError('bluebox_corrupt', 'Bluebox manifest is invalid', 500);
    }
    return manifest;
  }

  manifests() {
    if (!fs.existsSync(this.root)) return [];
    return fs.readdirSync(this.root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && BLUEBOX_ID.test(entry.name))
      .flatMap((entry) => {
        try { return [this.readManifest(entry.name)]; } catch { return []; }
      });
  }

  list({ canvas_id: canvasId } = {}) {
    return this.manifests()
      .filter((manifest) => !canvasId || manifest.source.canvas_id === canvasId)
      .sort((left, right) => right.updated_at.localeCompare(left.updated_at))
      .map(publicManifest);
  }

  findBySource(canvasId, groupId) {
    return this.manifests().find((manifest) => (
      manifest.source.scope === 'group'
      && manifest.source.canvas_id === canvasId
      && manifest.source.group_id === groupId
    )) || null;
  }

  resolveIdentity(value) {
    const input = String(value || '').trim();
    const reference = input.match(/^bluebox:(bluebox-[A-Za-z0-9][A-Za-z0-9_-]{0,95})(?:@(\d+))?$/);
    if (reference) return { id: reference[1], version: reference[2] ? Number(reference[2]) : null };
    if (BLUEBOX_ID.test(input)) return { id: input, version: null };
    const matches = this.manifests().filter(
      (manifest) => manifest.name.toLocaleLowerCase() === input.toLocaleLowerCase(),
    );
    if (!matches.length) throw blueboxError('bluebox_not_found', 'Bluebox was not found', 404);
    if (matches.length > 1) {
      throw blueboxError('bluebox_ambiguous', 'Bluebox name is ambiguous; use its reference', 409, {
        bluebox_ids: matches.map((manifest) => manifest.id),
      });
    }
    return { id: matches[0].id, version: null };
  }

  read(value, { version, includeFragment = false, includeContext = false } = {}) {
    const resolved = this.resolveIdentity(value);
    const manifest = this.readManifest(resolved.id);
    const selectedVersion = Number(version || resolved.version || manifest.current_version);
    if (!Number.isSafeInteger(selectedVersion) || selectedVersion < 1) {
      throw blueboxError('bluebox_invalid', 'Bluebox version is invalid');
    }
    const record = readJsonOr(this.paths(manifest.id).version(selectedVersion), null);
    if (!record) throw blueboxError('bluebox_version_not_found', 'Bluebox version was not found', 404);
    if (
      !matchesNamespacedContract(record.schema, BLUEBOX_SCHEMA)
      || record.bluebox_id !== manifest.id
      || record.version !== selectedVersion
    ) {
      throw blueboxError('bluebox_corrupt', 'Bluebox version is invalid', 500);
    }
    if (!record.content_hash || versionContentHash(record) !== record.content_hash) {
      throw blueboxError('bluebox_corrupt', 'Bluebox version integrity check failed', 500);
    }
    return {
      bluebox: publicManifest(manifest),
      version: publicVersion(record, { includeFragment, includeContext }),
    };
  }

  history(value) {
    const { id } = this.resolveIdentity(value);
    const manifest = this.readManifest(id);
    const versions = [];
    const versionDirectory = path.dirname(this.paths(id).version(1));
    const numbers = fs.existsSync(versionDirectory)
      ? fs.readdirSync(versionDirectory)
        .map((name) => name.match(/^(\d{6})\.json$/)?.[1])
        .filter(Boolean)
        .map(Number)
        .filter((number) => Number.isSafeInteger(number) && number >= 1)
        .sort((left, right) => right - left)
      : [];
    for (const number of numbers) versions.push(this.read(id, { version: number }).version);
    return { bluebox: publicManifest(manifest), versions };
  }

  preparePortable(input) {
    const prepared = decodePortableBluebox(input);
    const version = prepared.bluebox;
    const semanticHash = blueboxSemanticHash(version.fragment, {
      name: version.name,
      purpose: version.purpose,
      input_hint: version.input_hint,
      output_hint: version.output_hint,
    });
    if (semanticHash !== version.semantic_hash) {
      throw blueboxError(
        'bluebox_portable_semantic_mismatch',
        'Bluebox semantic identity does not match its contents',
        409,
      );
    }
    return prepared;
  }

  exportPortable(value, { version, exported_at: exportedAt, locale_hint: localeHint } = {}) {
    const result = this.read(value, {
      version,
      includeFragment: true,
    });
    const portable = encodePortableBluebox(result.version, {
      exportedAt: exportedAt || this.now(),
      localeHint,
    });
    return {
      bluebox: result.bluebox,
      version: result.version,
      portable,
      filename: portableBlueboxFilename(result.version.name, result.version.bluebox_id),
      content_type: BLUEBOX_PORTABLE_MIME,
    };
  }

  registerPortable(input, {
    source = {},
    operation_id: operationIdValue,
  } = {}) {
    const prepared = this.preparePortable(input);
    const imported = prepared.bluebox;
    const operationId = operationIdValue
      ? requiredText(operationIdValue, 160, 'operation_id')
      : '';
    if (operationId && !OPERATION_ID.test(operationId)) {
      throw blueboxError('bluebox_invalid', 'operation_id is invalid');
    }
    let manifest = null;
    try {
      manifest = this.readManifest(imported.bluebox_id);
    } catch (error) {
      if (error?.code !== 'bluebox_not_found') throw error;
    }

    if (manifest) {
      const existingRecord = readJsonOr(this.paths(imported.bluebox_id).version(imported.version), null);
      if (existingRecord) {
        const existingPortable = encodePortableBluebox(
          publicVersion(existingRecord, { includeFragment: true }),
          { exportedAt: prepared.envelope.exported_at },
        );
        const existingContentHash = decodePortableBluebox(existingPortable).content_hash;
        if (existingContentHash !== prepared.content_hash) {
          throw blueboxError(
            'bluebox_identity_collision',
            'This Bluebox identity and version already exist with different contents',
            409,
            { reference: imported.reference },
          );
        }
        return {
          ...this.read(imported.bluebox_id, { version: imported.version }),
          package_hash: prepared.package_hash,
          registered: false,
          idempotent: true,
        };
      }
    }

    const now = this.now();
    const importedSource = {
      canvas_id: String(source.canvas_id || ''),
      canvas_revision: Math.max(0, Number(source.canvas_revision) || 0),
      scope: imported.fragment.scope,
      ...(source.group_id ? { group_id: String(source.group_id) } : {}),
      imported: true,
      portable_reference: imported.reference,
    };
    const record = {
      ...clone(imported),
      source: importedSource,
      portable_hash: prepared.content_hash,
    };
    record.content_hash = versionContentHash(record);
    const nextManifest = manifest ? {
      ...manifest,
      schema: BLUEBOX_SCHEMA,
      ...(imported.version > manifest.current_version ? {
        name: imported.name,
        purpose: imported.purpose,
        input_hint: imported.input_hint,
        output_hint: imported.output_hint,
        current_version: imported.version,
        snapshot_hash: imported.semantic_hash,
      } : {}),
      operations: [
        ...(manifest.operations || []),
        ...(operationId ? [{
          operation_id: operationId,
          request_hash: prepared.content_hash,
          version: imported.version,
        }] : []),
      ].slice(-64),
      updated_at: now,
    } : {
      schema: BLUEBOX_SCHEMA,
      id: imported.bluebox_id,
      name: imported.name,
      purpose: imported.purpose,
      input_hint: imported.input_hint,
      output_hint: imported.output_hint,
      current_version: imported.version,
      snapshot_hash: imported.semantic_hash,
      source: importedSource,
      operations: operationId ? [{
        operation_id: operationId,
        request_hash: prepared.content_hash,
        version: imported.version,
      }] : [],
      created_at: now,
      updated_at: now,
    };
    const paths = this.paths(imported.bluebox_id);
    this.writeFile(paths.version(imported.version), record);
    this.writeFile(paths.manifest, nextManifest);
    return {
      bluebox: publicManifest(nextManifest),
      version: publicVersion(record),
      package_hash: prepared.package_hash,
      registered: true,
      idempotent: false,
    };
  }

  package(document, values = {}) {
    const operationId = values.operation_id ? requiredText(values.operation_id, 160, 'operation_id') : '';
    if (operationId && !OPERATION_ID.test(operationId)) {
      throw blueboxError('bluebox_invalid', 'operation_id is invalid');
    }
    const fragment = captureBlueboxFragment(document, values);
    const semantics = semanticsFrom(values, {
      name: fragment.scope === 'group'
        ? fragment.nodes.find((node) => node.id === fragment.group_id)?.data?.title
        : document.title,
    });
    const requestHash = sha256({
      kind: 'package',
      canvas_id: document.id,
      scope: fragment.scope,
      group_id: fragment.group_id || '',
      ...semantics,
      note: optionalText(values.note, 2_000, 'note'),
    });
    if (operationId) {
      for (const existing of this.manifests()) {
        const receipt = (existing.operations || []).find(
          (item) => item.operation_id === operationId,
        );
        if (!receipt) continue;
        if (receipt.request_hash && receipt.request_hash !== requestHash) {
          throw blueboxError(
            'bluebox_idempotency_conflict',
            'operation_id was already used for a different Bluebox request',
            409,
          );
        }
        return {
          ...this.read(existing.id, { version: receipt.version }),
          idempotent: true,
        };
      }
    }
    if (fragment.scope === 'group' && this.findBySource(document.id, fragment.group_id)) {
      throw blueboxError(
        'bluebox_already_packaged',
        'This group is already a Bluebox; save a new version instead',
        409,
      );
    }
    const id = `bluebox-${crypto.randomUUID()}`;
    const now = this.now();
    const semanticHash = blueboxSemanticHash(fragment, semantics);
    const source = {
      canvas_id: document.id,
      canvas_revision: document.revision,
      scope: fragment.scope,
      ...(fragment.group_id ? { group_id: fragment.group_id } : {}),
    };
    const version = {
      schema: BLUEBOX_SCHEMA,
      bluebox_id: id,
      version: 1,
      reference: `bluebox:${id}@1`,
      ...semantics,
      semantic_hash: semanticHash,
      semantic_changed: true,
      source,
      fragment,
      note: optionalText(values.note, 2_000, 'note'),
      saved_at: now,
    };
    version.content_hash = versionContentHash(version);
    const manifest = {
      schema: BLUEBOX_SCHEMA,
      id,
      ...semantics,
      current_version: 1,
      snapshot_hash: semanticHash,
      source,
      operations: operationId ? [{ operation_id: operationId, request_hash: requestHash, version: 1 }] : [],
      created_at: now,
      updated_at: now,
    };
    const paths = this.paths(id);
    this.writeFile(paths.version(1), version);
    this.writeFile(paths.manifest, manifest);
    return {
      bluebox: publicManifest(manifest),
      version: publicVersion(version),
      idempotent: false,
    };
  }

  saveVersion(value, document, values = {}) {
    const { id } = this.resolveIdentity(value);
    const manifest = this.readManifest(id);
    if (manifest.source?.imported) {
      throw blueboxError(
        'bluebox_imported_copy_read_only',
        'An imported Bluebox version is immutable; package the edited copy as a new Bluebox instead',
        409,
      );
    }
    const operationId = values.operation_id ? requiredText(values.operation_id, 160, 'operation_id') : '';
    if (operationId && !OPERATION_ID.test(operationId)) {
      throw blueboxError('bluebox_invalid', 'operation_id is invalid');
    }
    const requestHash = sha256({
      kind: 'save_version',
      bluebox_id: id,
      name: values.name ?? null,
      purpose: values.purpose ?? null,
      input_hint: values.input_hint ?? null,
      output_hint: values.output_hint ?? null,
      note: values.note ?? null,
    });
    const receipt = operationId
      ? (manifest.operations || []).find((item) => item.operation_id === operationId)
      : null;
    if (receipt) {
      if (receipt.request_hash && receipt.request_hash !== requestHash) {
        throw blueboxError(
          'bluebox_idempotency_conflict',
          'operation_id was already used for a different Bluebox request',
          409,
        );
      }
      return { ...this.read(id, { version: receipt.version }), idempotent: true };
    }
    if (manifest.current_version >= MAX_VERSIONS) {
      // F72 (interim): the documented cap stays, but the refusal now tells the
      // operator how to continue. Rotation vs a higher cap is a product
      // decision tracked on the PR, not decided here.
      throw blueboxError(
        'bluebox_limit_exceeded',
        `Bluebox version limit reached (${MAX_VERSIONS}). Export this Bluebox and create a new one to continue saving versions.`,
        413,
      );
    }
    if (manifest.source.canvas_id !== document.id) {
      throw blueboxError('bluebox_source_mismatch', 'Bluebox source Canvas does not match', 409);
    }
    const fragment = captureBlueboxFragment(document, {
      scope: manifest.source.scope,
      group_id: manifest.source.group_id,
    });
    const semantics = semanticsFrom(values, manifest);
    const semanticHash = blueboxSemanticHash(fragment, semantics);
    const number = manifest.current_version + 1;
    const now = this.now();
    const source = {
      ...manifest.source,
      canvas_revision: document.revision,
    };
    const version = {
      schema: BLUEBOX_SCHEMA,
      bluebox_id: id,
      version: number,
      reference: `bluebox:${id}@${number}`,
      ...semantics,
      semantic_hash: semanticHash,
      semantic_changed: semanticHash !== manifest.snapshot_hash,
      source,
      fragment,
      note: optionalText(values.note, 2_000, 'note'),
      saved_at: now,
    };
    version.content_hash = versionContentHash(version);
    const nextManifest = {
      ...manifest,
      schema: BLUEBOX_SCHEMA,
      ...semantics,
      current_version: number,
      snapshot_hash: semanticHash,
      source,
      operations: [
        ...(manifest.operations || []),
        ...(operationId ? [{ operation_id: operationId, request_hash: requestHash, version: number }] : []),
      ].slice(-64),
      updated_at: now,
    };
    const paths = this.paths(id);
    this.writeFile(paths.version(number), version);
    this.writeFile(paths.manifest, nextManifest);
    return {
      bluebox: publicManifest(nextManifest),
      version: publicVersion(version),
      idempotent: false,
    };
  }

  decorateDocument(documentValue) {
    const document = clone(documentValue);
    const manifests = this.manifests().filter((manifest) => (
      !manifest.source.imported
      && manifest.source.scope === 'group'
      && manifest.source.canvas_id === document.id
    ));
    if (!manifests.length) return document;
    const byGroup = new Map(manifests.map((manifest) => [manifest.source.group_id, manifest]));
    document.nodes = document.nodes.map((node) => {
      const manifest = byGroup.get(node.id);
      if (!manifest || node.type !== 'group') return node;
      let modified = false;
      try {
        const fragment = captureBlueboxFragment(documentValue, {
          scope: 'group',
          group_id: node.id,
        });
        modified = blueboxSemanticHash(fragment, {
          name: manifest.name,
          purpose: manifest.purpose,
          input_hint: manifest.input_hint,
          output_hint: manifest.output_hint,
        }) !== manifest.snapshot_hash;
      } catch {
        modified = true;
      }
      return {
        ...node,
        data: {
          ...node.data,
          bluebox: {
            schema: BLUEBOX_SCHEMA,
            id: manifest.id,
            version: manifest.current_version,
            reference: `bluebox:${manifest.id}@${manifest.current_version}`,
            name: manifest.name,
            purpose: manifest.purpose,
            input_hint: manifest.input_hint,
            output_hint: manifest.output_hint,
            snapshot_hash: manifest.snapshot_hash,
            saved_at: manifest.updated_at,
            modified,
          },
        },
      };
    });
    return document;
  }
}

export class CanvasBlueboxService {
  constructor({
    store,
    canvasService,
    grants = null,
    debugLog = null,
    events = null,
    artefactExists = null,
    agentExists = null,
    deviceKeyStore = undefined,
    enterpriseKeyStore = undefined,
  } = {}) {
    if (!store || !canvasService) {
      throw new TypeError('CanvasBlueboxService requires store and canvasService');
    }
    this.store = store;
    this.canvasService = canvasService;
    this.grants = grants;
    this.debugLog = debugLog;
    this.events = events;
    this.referenceResolvers = { artefactExists, agentExists };
    this.deviceKeyStore = deviceKeyStore;
    this.enterpriseKeyStore = enterpriseKeyStore;
  }

  decorateDocument(document) {
    return this.store.decorateDocument(document);
  }

  #requireCanvas(context, canvasId, operation) {
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    if (!this.grants) throw blueboxError('bluebox_unavailable', 'Bluebox grants are unavailable', 503);
    this.grants.require({ caller, canvas_id: canvasId, operation, grant_id: context?.grant_id });
    return caller;
  }

  list(context = null) {
    const records = this.store.list();
    if (!context?.caller) return { contract_version: BLUEBOX_CONTRACT, blueboxes: records };
    const caller = requireAuthenticatedCanvasCaller(context.caller);
    const visible = new Set(
      this.grants.listForCaller(caller, { operation: 'read' }).map((grant) => grant.canvas_id),
    );
    return {
      contract_version: BLUEBOX_CONTRACT,
      blueboxes: records.filter((record) => visible.has(record.source.canvas_id)),
    };
  }

  read(args, context = null) {
    const result = this.store.read(args?.bluebox_ref || args?.bluebox_id || args?.name, {
      version: args?.version,
      includeFragment: true,
      includeContext: true,
    });
    if (context?.caller) {
      this.#requireCanvas(
        { ...context, grant_id: args?.grant_id },
        result.bluebox.source.canvas_id,
        'read',
      );
    }
    return { contract_version: BLUEBOX_CONTRACT, ...result };
  }

  history(args, context = null) {
    const result = this.store.history(args?.bluebox_ref || args?.bluebox_id || args?.name);
    if (context?.caller) {
      this.#requireCanvas(
        { ...context, grant_id: args?.grant_id },
        result.bluebox.source.canvas_id,
        'read',
      );
    }
    return { contract_version: BLUEBOX_CONTRACT, ...result };
  }

  exportPortable(args, context = null) {
    const result = this.store.exportPortable(
      args?.bluebox_ref || args?.bluebox_id || args?.name,
      args || {},
    );
    if (context?.caller && result.bluebox.source?.canvas_id) {
      this.#requireCanvas(
        { ...context, grant_id: args?.grant_id },
        result.bluebox.source.canvas_id,
        'read',
      );
    }
    const format = String(args?.format || 'public_json');
    if (!['public_json', 'protected', 'hashibluebox'].includes(format)) {
      throw blueboxError('bluebox_export_invalid', 'Bluebox export format is invalid');
    }
    let output = result;
    if (format === 'protected' || format === 'hashibluebox') {
      const recoveryKey = args?.recovery_key || generateRecoveryKey();
      const enterprise = this.enterpriseKeyStore?.status?.() || { enrolled: false };
      const container = encryptPortableBluebox(result.portable, {
        recoveryKey,
        recoveryHint: args?.recovery_hint,
        includeEnterpriseWrap: Boolean(enterprise.enrolled),
        ...(this.deviceKeyStore ? { deviceKeyStore: this.deviceKeyStore } : {}),
        ...(this.enterpriseKeyStore ? { enterpriseKeyStore: this.enterpriseKeyStore } : {}),
      });
      output = {
        bluebox: result.bluebox,
        version: result.version,
        format: 'protected',
        protected: container,
        filename: protectedBlueboxFilename(result.version.name, result.version.bluebox_id),
        content_type: BLUEBOX_PROTECTED_MIME,
        recovery_key: recoveryKey,
        has_enterprise_wrap: container.crypto.wraps.some((wrap) => wrap.kind === 'enterprise'),
      };
    }
    this.debugLog?.record?.('canvas.bluebox.exported', {
      bluebox_id: result.bluebox.id,
      version: result.version.version,
      scope: result.version.fragment.scope,
      node_count: result.version.node_count,
      edge_count: result.version.edge_count,
      protected: Boolean(output.protected),
    });
    return { contract_version: BLUEBOX_CONTRACT, ...output };
  }

  #preparePortableInput(args) {
    const source = args?.portable ?? args?.protected ?? args;
    if (!isProtectedBlueboxContainer(source)) {
      return {
        prepared: this.store.preparePortable(source),
        protected: false,
        unlocked_by: null,
      };
    }
    const decrypted = decryptProtectedBluebox(source, {
      recoveryKey: args?.recovery_key,
      ...(this.deviceKeyStore ? { deviceKeyStore: this.deviceKeyStore } : {}),
      ...(this.enterpriseKeyStore ? { enterpriseKeyStore: this.enterpriseKeyStore } : {}),
    });
    return {
      prepared: this.store.preparePortable(decrypted.portable),
      protected: true,
      unlocked_by: decrypted.unlocked_by,
    };
  }

  previewImport(args) {
    const input = this.#preparePortableInput(args);
    const { prepared } = input;
    return {
      contract_version: BLUEBOX_CONTRACT,
      preview: true,
      protected: input.protected,
      unlocked_by: input.unlocked_by,
      package_hash: prepared.package_hash,
      ...previewBlueboxImport(prepared.bluebox, this.referenceResolvers),
    };
  }

  importPortable(args, context = null) {
    const input = this.#preparePortableInput(args);
    const { prepared } = input;
    const mode = String(args?.mode || (
      prepared.bluebox.fragment.scope === 'group' ? 'insert' : 'create'
    ));
    if (!['insert', 'create'].includes(mode)) {
      throw blueboxError('bluebox_import_invalid', 'Bluebox import mode must be insert or create');
    }
    const operationId = requiredText(args?.operation_id, 160, 'operation_id');
    if (!OPERATION_ID.test(operationId)) {
      throw blueboxError('bluebox_import_invalid', 'operation_id is invalid');
    }

    if (mode === 'insert') {
      const canvasId = requiredText(args?.target_canvas_id, 64, 'target_canvas_id');
      let caller = null;
      if (context?.caller) {
        caller = this.#requireCanvas(
          { ...context, grant_id: args?.grant_id },
          canvasId,
          'propose',
        );
      }
      if (!this.canvasService.list().some((canvas) => canvas.id === canvasId)) {
        throw blueboxError('canvas_not_found', 'target Canvas was not found', 404);
      }
      const currentResult = this.canvasService.get(canvasId);
      const current = currentResult.document;
      const expectedRevision = Number(args?.expected_revision);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw blueboxError('bluebox_import_invalid', 'expected_revision is invalid');
      }
      if (current.revision !== expectedRevision) {
        throw blueboxError('canvas_revision_conflict', 'canvas revision has changed', 409, {
          actual_revision: current.revision,
        });
      }
      const materialized = materializeBlueboxInsert(prepared.bluebox, current, {
        operation_id: operationId,
        insert_position: args?.insert_position,
        now: this.store.now(),
        ...this.referenceResolvers,
      });
      const existingRoot = current.nodes.find((node) => (
        node.id === materialized.root_group_id
        && node.data?.bluebox_instance?.import_id === operationId
        && node.data.bluebox_instance.reference === prepared.bluebox.reference
      ));
      if (existingRoot) {
        return {
          contract_version: BLUEBOX_CONTRACT,
          mode,
          idempotent: true,
          registered: false,
          document: this.decorateDocument(current),
          history: currentResult.history,
          bluebox: this.store.read(prepared.bluebox.bluebox_id, {
            version: prepared.bluebox.version,
          }).bluebox,
          imported_node_ids: materialized.imported_node_ids,
          root_group_id: materialized.root_group_id,
          warnings: materialized.warnings,
          protected: input.protected,
          unlocked_by: input.unlocked_by,
        };
      }
      const registered = this.store.registerPortable(prepared.envelope, {
        operation_id: operationId,
        source: {
          canvas_id: canvasId,
          canvas_revision: expectedRevision + 1,
          group_id: materialized.root_group_id,
        },
      });
      const applied = this.canvasService.applyCommandBatch(canvasId, {
        request_id: `bluebox-import-${operationId}`,
        expected_revision: expectedRevision,
        commands: [materialized.command],
      });
      this.debugLog?.record?.('canvas.bluebox.imported', {
        bluebox_id: prepared.bluebox.bluebox_id,
        version: prepared.bluebox.version,
        canvas_id: canvasId,
        canvas_revision: applied.document.revision,
        mode,
        node_count: materialized.imported_node_ids.length,
        edge_count: materialized.imported_edge_ids.length,
        warning_count: materialized.warnings.length,
        idempotent: applied.idempotent,
        actor_type: caller?.principal_type || 'local',
      });
      return {
        contract_version: BLUEBOX_CONTRACT,
        mode,
        idempotent: applied.idempotent,
        registered: registered.registered,
        document: this.decorateDocument(applied.document),
        history: applied.history,
        bluebox: registered.bluebox,
        version: registered.version,
        imported_node_ids: materialized.imported_node_ids,
        root_group_id: materialized.root_group_id,
        warnings: materialized.warnings,
        protected: input.protected,
        unlocked_by: input.unlocked_by,
      };
    }

    const materialized = materializeBlueboxCanvas(prepared.bluebox, {
      operation_id: operationId,
      title: args?.title,
      now: this.store.now(),
      ...this.referenceResolvers,
    });
    const existing = this.canvasService.list().some((canvas) => (
      canvas.id === materialized.document.id
    ))
      ? this.canvasService.get(materialized.document.id).document
      : null;
    if (existing) {
      if (
        existing.bluebox_origin?.import_id !== operationId
        || existing.bluebox_origin?.reference !== prepared.bluebox.reference
      ) {
        throw blueboxError('bluebox_import_conflict', 'Bluebox import target already exists', 409);
      }
      return {
        contract_version: BLUEBOX_CONTRACT,
        mode,
        idempotent: true,
        registered: false,
        document: this.decorateDocument(existing),
        bluebox: this.store.read(prepared.bluebox.bluebox_id, {
          version: prepared.bluebox.version,
        }).bluebox,
        warnings: materialized.warnings,
        protected: input.protected,
        unlocked_by: input.unlocked_by,
      };
    }
    const rootGroup = materialized.document.nodes.find((node) => (
      node.type === 'group' && !node.parentId
    ));
    const registered = this.store.registerPortable(prepared.envelope, {
      operation_id: operationId,
      source: {
        canvas_id: materialized.document.id,
        canvas_revision: materialized.document.revision,
        ...(prepared.bluebox.fragment.scope === 'group' && rootGroup
          ? { group_id: rootGroup.id }
          : {}),
      },
    });
    const created = this.canvasService.createFromDocument(materialized.document, {
      id: materialized.document.id,
      title: materialized.document.title,
      operation_id: operationId,
      ...(context?.caller ? {
        principal_id: context.caller.principal_id,
        principal_type: context.caller.principal_type,
      } : {}),
    });
    this.debugLog?.record?.('canvas.bluebox.imported', {
      bluebox_id: prepared.bluebox.bluebox_id,
      version: prepared.bluebox.version,
      canvas_id: created.id,
      canvas_revision: created.revision,
      mode,
      node_count: created.nodes.length,
      edge_count: created.edges.length,
      warning_count: materialized.warnings.length,
      idempotent: false,
      actor_type: context?.caller?.principal_type || 'local',
    });
    return {
      contract_version: BLUEBOX_CONTRACT,
      mode,
      idempotent: false,
      registered: registered.registered,
      document: this.decorateDocument(created),
      bluebox: registered.bluebox,
      version: registered.version,
      warnings: materialized.warnings,
      protected: input.protected,
      unlocked_by: input.unlocked_by,
    };
  }

  package(args, context = null) {
    const canvasId = String(args?.canvas_id || '');
    let caller = null;
    if (context?.caller) caller = this.#requireCanvas({ ...context, grant_id: args?.grant_id }, canvasId, 'propose');
    const document = this.canvasService.get(canvasId).document;
    const result = this.store.package(document, args);
    this.debugLog?.record?.('canvas.bluebox.packaged', {
      bluebox_id: result.bluebox.id,
      canvas_id: canvasId,
      canvas_revision: document.revision,
      scope: result.bluebox.source.scope,
      version: result.version.version,
      idempotent: result.idempotent,
      node_count: result.version.node_count,
      edge_count: result.version.edge_count,
      actor_type: caller?.principal_type || 'local',
    });
    if (!result.idempotent) {
      this.events?.publish?.({
        type: 'canvas.bluebox.version_saved',
        canvas_id: canvasId,
        bluebox_id: result.bluebox.id,
        version: result.version.version,
      });
    }
    return { contract_version: BLUEBOX_CONTRACT, ...result };
  }

  saveVersion(args, context = null) {
    const current = this.store.read(args?.bluebox_ref || args?.bluebox_id || args?.name);
    const canvasId = current.bluebox.source.canvas_id;
    let caller = null;
    if (context?.caller) caller = this.#requireCanvas({ ...context, grant_id: args?.grant_id }, canvasId, 'propose');
    const document = this.canvasService.get(canvasId).document;
    const result = this.store.saveVersion(current.bluebox.id, document, args);
    this.debugLog?.record?.('canvas.bluebox.version_saved', {
      bluebox_id: result.bluebox.id,
      canvas_id: canvasId,
      canvas_revision: document.revision,
      version: result.version.version,
      semantic_changed: result.version.semantic_changed,
      idempotent: result.idempotent,
      node_count: result.version.node_count,
      edge_count: result.version.edge_count,
      actor_type: caller?.principal_type || 'local',
    });
    if (!result.idempotent) {
      this.events?.publish?.({
        type: 'canvas.bluebox.version_saved',
        canvas_id: canvasId,
        bluebox_id: result.bluebox.id,
        version: result.version.version,
      });
    }
    return { contract_version: BLUEBOX_CONTRACT, ...result };
  }
}
