import {
  CANVAS_LIMITS,
  CanvasStoreError,
  normalizeCanvasDocument,
  normalizeCanvasEdge,
  normalizeCanvasNode,
  validateCanvasId,
} from './canvas_store.js';
import { resetApprovalRuntimeData } from '../shared/canvas_approval_contract.js';
import { matchesNamespacedContract } from '../shared/namespaced_contract.js';

export const PORTABLE_FORMAT = 'hashi-canvas';
export const PORTABLE_FORMAT_VERSION = 1;
export const PORTABLE_PRODUCT = 'hashi-workbench';
export const PORTABLE_MIN_READER_VERSION = '0.1.0';
export const PORTABLE_EXTENSION = '.hashi-canvas.json';
export const PORTABLE_MIME = 'application/vnd.hashi.canvas+json';

export function isPortableCanvas(value) {
  return Boolean(
    value
    && typeof value === 'object'
    && !Array.isArray(value)
    && matchesNamespacedContract(value.format, PORTABLE_FORMAT),
  );
}

/** Top-level L0 / envelope keys that must never appear in portable exports. */
const FORBIDDEN_PORTABLE_TOP_LEVEL = Object.freeze([
  'storage_version',
  'document',
  'recent_requests',
  'deliveries',
  'revision',
  'absolute_path',
  'file_path',
  'path',
  'secret',
  'secrets',
  'token',
  'tokens',
  'password',
  'api_key',
  'apiKey',
]);

const FORBIDDEN_DATA_KEYS = Object.freeze([
  'absolute_path',
  'file_path',
  'path',
  'local_path',
  'secret',
  'secrets',
  'token',
  'tokens',
  'password',
  'api_key',
  'apiKey',
  'authorization',
  'cookie',
]);

const ABSOLUTE_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\|\/(?:home|Users|tmp|var|etc|mnt|opt|root|private)(?:\/|$))/;

function rejectIfForbiddenKeys(value, pathLabel = 'root') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_DATA_KEYS.includes(key) || FORBIDDEN_PORTABLE_TOP_LEVEL.includes(key)) {
      throw new CanvasStoreError(
        'canvas_portable_forbidden_field',
        `Portable Canvas must not include ${pathLabel}.${key}`,
        400,
        { field: `${pathLabel}.${key}` },
      );
    }
  }
}

function rejectAbsolutePathStrings(value, pathLabel = 'root') {
  if (typeof value === 'string') {
    if (ABSOLUTE_PATH_RE.test(value.trim())) {
      throw new CanvasStoreError(
        'canvas_portable_absolute_path',
        `Portable Canvas must not include absolute paths (${pathLabel})`,
        400,
        { field: pathLabel },
      );
    }
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => rejectAbsolutePathStrings(item, `${pathLabel}[${index}]`));
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    // Controlled artefact ids and content hashes are opaque; skip path heuristic on short ids.
    if (key === 'artefact_id' || key === 'content_hash' || key === 'message_ref') continue;
    rejectAbsolutePathStrings(child, `${pathLabel}.${key}`);
  }
}

function stripForbiddenDataKeys(data = {}) {
  const output = { ...data };
  for (const key of FORBIDDEN_DATA_KEYS) {
    delete output[key];
  }
  // Runtime-only projection flags are re-resolved on import.
  delete output.online;
  delete output.resource_missing;
  return output;
}

/**
 * Sanitize an L0 Canvas document into the portable L1 Document projection.
 */
export function encodePortableCanvas(document, {
  exportedAt = new Date().toISOString(),
  localeHint,
  tags,
} = {}) {
  const normalized = normalizeCanvasDocument(document);
  const nodes = normalized.nodes.map((node) => {
    const cleanData = stripForbiddenDataKeys(
      node.type === 'approval' ? resetApprovalRuntimeData(node.data) : (node.data || {}),
    );
    rejectAbsolutePathStrings(cleanData, `node.${node.id}.data`);
    const portableNode = normalizeCanvasNode({
      ...node,
      data: cleanData,
    });
    return portableNode;
  });
  const edges = normalized.edges.map((edge) => normalizeCanvasEdge(edge));

  const portable = {
    format: PORTABLE_FORMAT,
    format_version: PORTABLE_FORMAT_VERSION,
    schema_version: normalized.schema_version,
    id: normalized.id,
    title: normalized.title,
    created_at: normalized.created_at,
    updated_at: normalized.updated_at,
    exported_at: String(exportedAt || new Date().toISOString()).slice(0, 80),
    app: {
      product: PORTABLE_PRODUCT,
      min_reader_version: PORTABLE_MIN_READER_VERSION,
    },
    viewport: normalized.viewport,
    nodes,
    edges,
  };

  if (localeHint || (Array.isArray(tags) && tags.length)) {
    portable.meta = {};
    if (localeHint) portable.meta.locale_hint = String(localeHint).slice(0, 35);
    if (Array.isArray(tags) && tags.length) {
      portable.meta.tags = tags.map((tag) => String(tag).slice(0, 80)).slice(0, 32);
    }
  }

  rejectIfForbiddenKeys(portable);
  // Ensure no revision / envelope leakage.
  if ('revision' in portable) {
    throw new CanvasStoreError('canvas_portable_forbidden_field', 'revision must not be exported', 500);
  }

  const bytes = Buffer.byteLength(JSON.stringify(portable), 'utf8');
  if (bytes > CANVAS_LIMITS.documentBytes) {
    throw new CanvasStoreError('canvas_limit_exceeded', 'portable canvas is too large', 413);
  }
  return portable;
}

/**
 * Detect portable public JSON vs unsupported / protected containers.
 */
export function detectPortableFormat(input) {
  if (input == null) {
    return { kind: 'unknown', error_code: 'canvas_portable_empty' };
  }
  let value = input;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return { kind: 'unknown', error_code: 'canvas_portable_empty' };
    try {
      value = JSON.parse(trimmed);
    } catch {
      // Binary or non-JSON containers are not supported in Phase C MVP.
      return { kind: 'unknown', error_code: 'canvas_portable_invalid_json' };
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { kind: 'unknown', error_code: 'canvas_portable_invalid' };
  }
  if (
    matchesNamespacedContract(value.format, 'hashi-canvas-protected')
    || value.magic === 'HASHICANVAS'
  ) {
    return { kind: 'protected', value, error_code: null };
  }
  if (isPortableCanvas(value)) {
    return { kind: 'public_json', value };
  }
  // Legacy bare L0 document without portable envelope: reject for Phase A honesty.
  if (value.nodes && value.edges && value.schema_version && !value.format) {
    return { kind: 'legacy_l0', error_code: 'canvas_portable_format_required' };
  }
  return { kind: 'unknown', error_code: 'canvas_portable_unrecognized' };
}

/**
 * Decode and validate a portable L1 document into an L0-shaped document (no revision).
 */
export function decodePortableCanvas(input) {
  const detected = detectPortableFormat(input);
  if (detected.kind === 'protected') {
    throw new CanvasStoreError(
      'canvas_protected_requires_decrypt',
      'Protected .hashicanvas must be decrypted before portable decode.',
      400,
    );
  }
  if (detected.kind !== 'public_json') {
    throw new CanvasStoreError(
      detected.error_code || 'canvas_portable_invalid',
      'File is not a valid HASHI portable Canvas (.hashi-canvas.json).',
      400,
    );
  }
  const portable = detected.value;
  rejectIfForbiddenKeys(portable);
  if (Number(portable.format_version) !== PORTABLE_FORMAT_VERSION) {
    throw new CanvasStoreError(
      'canvas_portable_version_unsupported',
      'Portable Canvas format version is unsupported.',
      409,
    );
  }
  if (portable.revision !== undefined) {
    throw new CanvasStoreError(
      'canvas_portable_forbidden_field',
      'Portable Canvas must not include revision.',
      400,
      { field: 'revision' },
    );
  }
  for (const key of ['storage_version', 'recent_requests', 'deliveries', 'document']) {
    if (portable[key] !== undefined) {
      throw new CanvasStoreError(
        'canvas_portable_forbidden_field',
        `Portable Canvas must not include ${key}.`,
        400,
        { field: key },
      );
    }
  }

  rejectAbsolutePathStrings(portable.nodes, 'nodes');
  rejectAbsolutePathStrings(portable.edges, 'edges');

  const document = normalizeCanvasDocument({
    schema_version: portable.schema_version,
    id: validateCanvasId(portable.id),
    title: portable.title,
    revision: 0,
    created_at: portable.created_at,
    updated_at: portable.updated_at,
    viewport: portable.viewport,
    nodes: (portable.nodes || []).map((node) => ({
      ...node,
      data: stripForbiddenDataKeys(
        node.type === 'approval' ? resetApprovalRuntimeData(node.data) : (node.data || {}),
      ),
    })),
    edges: portable.edges || [],
  });

  return {
    document,
    exported_at: portable.exported_at,
    meta: portable.meta || null,
    app: portable.app || null,
  };
}

/**
 * Resolve artefact availability on the local machine after import.
 */
export function annotatePortableReferences(document, {
  artefactExists,
  agentExists,
} = {}) {
  const warnings = [];
  const nodes = document.nodes.map((node) => {
    if (node.type === 'artefact' && node.data?.artefact_id) {
      const available = typeof artefactExists === 'function'
        ? Boolean(artefactExists(node.data.artefact_id))
        : true;
      if (!available) {
        warnings.push({
          kind: 'artefact_unavailable',
          node_id: node.id,
          artefact_id: node.data.artefact_id,
        });
        return {
          ...node,
          data: {
            ...node.data,
            resource_missing: true,
            capabilities: ['read'],
          },
        };
      }
      return {
        ...node,
        data: {
          ...node.data,
          resource_missing: false,
        },
      };
    }
    if (node.type === 'agent' && node.data?.agent_id) {
      const available = typeof agentExists === 'function'
        ? Boolean(agentExists(node.data.agent_id))
        : true;
      if (!available) {
        warnings.push({
          kind: 'agent_unavailable',
          node_id: node.id,
          agent_id: node.data.agent_id,
        });
        return {
          ...node,
          data: {
            ...node.data,
            online: false,
            status: 'unavailable',
          },
        };
      }
    }
    return node;
  });
  return {
    document: {
      ...document,
      nodes,
    },
    warnings,
  };
}

export function portableFilename(title, id = 'canvas') {
  const base = String(title || id || 'canvas')
    .normalize('NFKD')
    .replace(/[^\w\u4e00-\u9fff\-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'canvas';
  return `${base}${PORTABLE_EXTENSION}`;
}

export function serializePortableCanvas(portable, { pretty = true } = {}) {
  return pretty ? `${JSON.stringify(portable, null, 2)}\n` : JSON.stringify(portable);
}

/**
 * Unified Phase B pipeline: detect → decode/validate → annotate refs → summary.
 * Does not write to disk; callers materialise with create or replace.
 */
export function preparePortableImport(input, {
  artefactExists,
  agentExists,
  titleOverride,
} = {}) {
  const decoded = decodePortableCanvas(input);
  const annotated = annotatePortableReferences(decoded.document, {
    artefactExists,
    agentExists,
  });
  const title = String(titleOverride || annotated.document.title || 'Imported Canvas').trim()
    || 'Imported Canvas';
  const document = {
    ...annotated.document,
    title,
  };
  const warningKinds = annotated.warnings.reduce((counts, warning) => {
    counts[warning.kind] = (counts[warning.kind] || 0) + 1;
    return counts;
  }, {});
  return {
    format: 'public_json',
    document,
    warnings: annotated.warnings,
    summary: {
      source_id: decoded.document.id,
      title,
      original_title: decoded.document.title,
      node_count: document.nodes.length,
      edge_count: document.edges.length,
      artefact_count: document.nodes.filter((node) => node.type === 'artefact').length,
      agent_count: document.nodes.filter((node) => node.type === 'agent').length,
      missing_artefact_count: warningKinds.artefact_unavailable || 0,
      missing_agent_count: warningKinds.agent_unavailable || 0,
      exported_at: decoded.exported_at || null,
      schema_version: document.schema_version,
    },
    meta: decoded.meta,
    app: decoded.app,
  };
}
