import crypto from 'node:crypto';

import {
  CANVAS_LIMITS,
  CanvasStoreError,
  normalizeCanvasDocument,
} from '../canvas_store.js';
import {
  encodePortableCanvas,
} from '../canvas_portable.js';
import { matchesNamespacedContract } from '../../shared/namespaced_contract.js';

export const BLUEBOX_PORTABLE_FORMAT = 'hashi-bluebox';
export const BLUEBOX_PORTABLE_FORMAT_VERSION = 1;
export const BLUEBOX_PORTABLE_EXTENSION = '.hashi-bluebox.json';
export const BLUEBOX_PORTABLE_MIME = 'application/vnd.hashi.bluebox+json';
export const BLUEBOX_PORTABLE_PRODUCT = 'hashi-workbench';
export const BLUEBOX_PORTABLE_MIN_READER_VERSION = '0.1.0';

const BLUEBOX_SCHEMA = 'hashi_canvas_bluebox/v1';
const BLUEBOX_CONTRACT = 'HASHI_CANVAS_BLUEBOX_V1';
const BLUEBOX_ID = /^bluebox-[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const SHA256 = /^[a-f0-9]{64}$/;

function portableError(code, message, status = 400, details = {}) {
  return new CanvasStoreError(code, message, status, details);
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

function requiredText(value, maximum, field) {
  const text = String(value ?? '').trim();
  if (!text) throw portableError('bluebox_portable_invalid', `${field} is required`);
  if (text.length > maximum) {
    throw portableError('bluebox_portable_limit_exceeded', `${field} is too long`, 413);
  }
  return text;
}

function optionalText(value, maximum, field) {
  const text = String(value ?? '').trim();
  if (text.length > maximum) {
    throw portableError('bluebox_portable_limit_exceeded', `${field} is too long`, 413);
  }
  return text;
}

function normalizeVersionNumber(value) {
  const version = Number(value);
  if (!Number.isSafeInteger(version) || version < 1 || version > 1000) {
    throw portableError('bluebox_portable_invalid', 'Bluebox version is invalid');
  }
  return version;
}

function normalizeFragment(fragmentValue, savedAt) {
  const fragment = fragmentValue && typeof fragmentValue === 'object'
    ? clone(fragmentValue)
    : {};
  const scope = String(fragment.scope || '');
  if (!['group', 'whole'].includes(scope)) {
    throw portableError('bluebox_portable_invalid', 'Bluebox scope must be group or whole');
  }
  const now = String(savedAt || new Date().toISOString()).slice(0, 80);
  const document = normalizeCanvasDocument({
    schema_version: 3,
    id: 'bluebox-portable-validation',
    title: optionalText(fragment.canvas_title || 'Bluebox', 240, 'canvas_title') || 'Bluebox',
    revision: 0,
    created_at: now,
    updated_at: now,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: (Array.isArray(fragment.nodes) ? fragment.nodes : []).map((node) => ({
      ...node,
      data: {
        ...(node?.data || {}),
        bluebox: undefined,
        bluebox_instance: undefined,
      },
    })),
    edges: Array.isArray(fragment.edges) ? fragment.edges : [],
  });
  if (!document.nodes.length) {
    throw portableError('bluebox_portable_invalid', 'A Bluebox cannot be empty');
  }

  // Reuse the Canvas portability boundary so credentials and absolute local
  // paths are rejected consistently instead of inventing a second policy.
  const sanitized = encodePortableCanvas(document, { exportedAt: now });
  const groupId = scope === 'group' ? String(fragment.group_id || '') : '';
  if (scope === 'group') {
    const group = sanitized.nodes.find((node) => node.id === groupId);
    if (!group || group.type !== 'group') {
      throw portableError(
        'bluebox_portable_incompatible',
        'A Group Bluebox must contain its declared root Group.',
        409,
      );
    }
    if (sanitized.nodes.some((node) => node.id !== groupId && node.parentId !== groupId)) {
      throw portableError(
        'bluebox_portable_incompatible',
        'A Group Bluebox may contain only its root Group and direct children.',
        409,
      );
    }
  }
  return {
    scope,
    canvas_title: sanitized.title,
    ...(groupId ? { group_id: groupId } : {}),
    nodes: sanitized.nodes,
    edges: sanitized.edges,
  };
}

function normalizedBluebox(versionValue) {
  const source = versionValue && typeof versionValue === 'object' ? versionValue : {};
  const id = requiredText(source.bluebox_id || source.id, 104, 'bluebox_id');
  if (!BLUEBOX_ID.test(id)) {
    throw portableError('bluebox_portable_invalid', 'Bluebox identity is invalid');
  }
  const version = normalizeVersionNumber(source.version);
  const reference = `bluebox:${id}@${version}`;
  if (source.reference && String(source.reference) !== reference) {
    throw portableError('bluebox_portable_identity_mismatch', 'Bluebox reference does not match its identity and version', 409);
  }
  const semanticHash = requiredText(source.semantic_hash, 64, 'semantic_hash').toLowerCase();
  if (!SHA256.test(semanticHash)) {
    throw portableError('bluebox_portable_invalid', 'Bluebox semantic hash is invalid');
  }
  const savedAt = requiredText(source.saved_at, 80, 'saved_at');
  return {
    schema: BLUEBOX_SCHEMA,
    bluebox_id: id,
    version,
    reference,
    name: requiredText(source.name, 240, 'name'),
    purpose: optionalText(source.purpose, 4_000, 'purpose'),
    input_hint: optionalText(source.input_hint, 2_000, 'input_hint'),
    output_hint: optionalText(source.output_hint, 2_000, 'output_hint'),
    semantic_hash: semanticHash,
    semantic_changed: source.semantic_changed !== false,
    fragment: normalizeFragment(source.fragment, savedAt),
    note: optionalText(source.note, 2_000, 'note'),
    saved_at: savedAt,
  };
}

function integrityProjection(envelope) {
  return {
    format: envelope.format,
    format_version: envelope.format_version,
    schema: envelope.schema,
    contract_version: envelope.contract_version,
    app: envelope.app,
    bluebox: envelope.bluebox,
  };
}

export function encodePortableBluebox(version, {
  exportedAt = new Date().toISOString(),
  localeHint,
} = {}) {
  const bluebox = normalizedBluebox(version);
  const envelope = {
    format: BLUEBOX_PORTABLE_FORMAT,
    format_version: BLUEBOX_PORTABLE_FORMAT_VERSION,
    schema: BLUEBOX_SCHEMA,
    contract_version: BLUEBOX_CONTRACT,
    exported_at: String(exportedAt || new Date().toISOString()).slice(0, 80),
    app: {
      product: BLUEBOX_PORTABLE_PRODUCT,
      min_reader_version: BLUEBOX_PORTABLE_MIN_READER_VERSION,
      ...(localeHint ? { locale_hint: String(localeHint).slice(0, 35) } : {}),
    },
    bluebox,
  };
  envelope.integrity = {
    algorithm: 'SHA-256',
    content_hash: sha256(envelope.bluebox),
    package_hash: sha256(integrityProjection(envelope)),
  };
  const bytes = Buffer.byteLength(JSON.stringify(envelope), 'utf8');
  if (bytes > CANVAS_LIMITS.documentBytes) {
    throw portableError('bluebox_portable_limit_exceeded', 'Portable Bluebox is too large', 413);
  }
  return envelope;
}

export function isPortableBluebox(value) {
  return Boolean(
    value
    && typeof value === 'object'
    && !Array.isArray(value)
    && matchesNamespacedContract(value.format, BLUEBOX_PORTABLE_FORMAT),
  );
}

export function decodePortableBluebox(input) {
  let envelope = input;
  if (typeof input === 'string') {
    try {
      envelope = JSON.parse(input);
    } catch {
      throw portableError('bluebox_portable_invalid_json', 'Bluebox file is not valid JSON');
    }
  }
  if (!isPortableBluebox(envelope)) {
    throw portableError(
      'bluebox_portable_format_required',
      'File is not an HASHI portable Bluebox (.hashi-bluebox.json).',
    );
  }
  if (Number(envelope.format_version) !== BLUEBOX_PORTABLE_FORMAT_VERSION) {
    throw portableError(
      'bluebox_portable_version_unsupported',
      'Portable Bluebox format version is unsupported.',
      409,
    );
  }
  if (
    !matchesNamespacedContract(envelope.schema, BLUEBOX_SCHEMA)
    || !matchesNamespacedContract(envelope.contract_version, BLUEBOX_CONTRACT)
  ) {
    throw portableError('bluebox_portable_incompatible', 'Bluebox schema or contract is incompatible', 409);
  }
  const expected = String(envelope.integrity?.package_hash || '').toLowerCase();
  const expectedContent = String(envelope.integrity?.content_hash || '').toLowerCase();
  if (
    envelope.integrity?.algorithm !== 'SHA-256'
    || !SHA256.test(expected)
    || !SHA256.test(expectedContent)
  ) {
    throw portableError('bluebox_portable_integrity_missing', 'Bluebox package integrity metadata is missing');
  }
  const actual = sha256(integrityProjection(envelope));
  const actualContent = sha256(envelope.bluebox);
  if (actual !== expected || actualContent !== expectedContent) {
    throw portableError('bluebox_portable_integrity_failed', 'Bluebox package integrity check failed', 409);
  }
  const bluebox = normalizedBluebox(envelope.bluebox);
  return {
    envelope: {
      ...clone(envelope),
      bluebox,
    },
    bluebox,
    package_hash: actual,
    content_hash: sha256(bluebox),
    summary: {
      id: bluebox.bluebox_id,
      reference: bluebox.reference,
      version: bluebox.version,
      name: bluebox.name,
      purpose: bluebox.purpose,
      scope: bluebox.fragment.scope,
      node_count: bluebox.fragment.nodes.length,
      edge_count: bluebox.fragment.edges.length,
    },
  };
}

export function portableBlueboxFilename(name, id = 'bluebox') {
  const base = String(name || id || 'bluebox')
    .normalize('NFKD')
    .replace(/[^\w\u4e00-\u9fff\-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'bluebox';
  return `${base}${BLUEBOX_PORTABLE_EXTENSION}`;
}

export function serializePortableBluebox(portable, { pretty = true } = {}) {
  return pretty ? `${JSON.stringify(portable, null, 2)}\n` : JSON.stringify(portable);
}
