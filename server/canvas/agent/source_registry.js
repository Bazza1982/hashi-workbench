import { CanvasAgentError } from './errors.js';

const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;

function normalizeProjectionDiagnostics(value) {
  if (value === undefined || value === null) return Object.freeze([]);
  if (!Array.isArray(value) || value.length > 64) {
    throw new CanvasAgentError(
      'CANVAS_SOURCE_UNAVAILABLE',
      'Canvas source diagnostics are invalid.',
      { status: 503 },
    );
  }
  return Object.freeze(value.map((diagnostic, index) => {
    const code = String(diagnostic?.code || '').trim();
    if (!/^[A-Z][A-Z0-9_]{0,119}$/.test(code)) {
      throw new CanvasAgentError(
        'CANVAS_SOURCE_UNAVAILABLE',
        `Canvas source diagnostic ${index} is invalid.`,
        { status: 503 },
      );
    }
    const count = Number(diagnostic?.count ?? 0);
    if (!Number.isSafeInteger(count) || count < 0 || count > 1_000_000) {
      throw new CanvasAgentError(
        'CANVAS_SOURCE_UNAVAILABLE',
        `Canvas source diagnostic ${index} count is invalid.`,
        { status: 503 },
      );
    }
    return Object.freeze({ code, count });
  }));
}

export function normalizeCanvasSourceReference(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'Canvas source must be an object.');
  }
  const allowed = new Set(['system', 'kind', 'id', 'revision']);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new CanvasAgentError('CANVAS_SPEC_INVALID', `Canvas source field '${key}' is unsupported.`);
    }
  }
  const system = String(value.system || '').toLowerCase();
  const kind = String(value.kind || '').toLowerCase();
  const id = String(value.id || '');
  if (!/^[a-z][a-z0-9_-]{0,39}$/.test(system)) {
    throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'Canvas source system is invalid.');
  }
  if (!/^[a-z][a-z0-9_-]{0,39}$/.test(kind)) {
    throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'Canvas source kind is invalid.');
  }
  if (!SOURCE_ID.test(id)) {
    throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'Canvas source ID is invalid.');
  }
  return {
    system,
    kind,
    id,
    ...(value.revision !== undefined
      ? { revision: String(value.revision).slice(0, 160) }
      : {}),
  };
}

export class CanvasSourceAdapterRegistry {
  constructor({ adapters = [] } = {}) {
    this.adapters = new Map();
    for (const adapter of adapters) this.register(adapter);
  }

  register(adapter) {
    if (
      !adapter
      || !/^[a-z][a-z0-9_-]*\/v[1-9][0-9]*$/.test(String(adapter.id || ''))
      || typeof adapter.canRead !== 'function'
      || typeof adapter.readSnapshot !== 'function'
      || typeof adapter.toAgentSpec !== 'function'
      || typeof adapter.getRevision !== 'function'
      || typeof adapter.getContentHash !== 'function'
      || (adapter.getDiagnostics !== undefined && typeof adapter.getDiagnostics !== 'function')
    ) {
      throw new TypeError('Canvas source adapter contract is invalid');
    }
    if (this.adapters.has(adapter.id)) {
      throw new TypeError(`Canvas source adapter '${adapter.id}' is already registered`);
    }
    this.adapters.set(adapter.id, Object.freeze(adapter));
    return adapter;
  }

  list() {
    return [...this.adapters.values()]
      .map((adapter) => ({
        id: adapter.id,
        version: String(adapter.version || '1.0.0'),
        systems: [...(adapter.systems || [])],
        kinds: [...(adapter.kinds || [])],
      }))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  resolve(sourceValue) {
    const source = normalizeCanvasSourceReference(sourceValue);
    const adapter = [...this.adapters.values()].find((candidate) => (
      (candidate.systems || []).includes(source.system)
      && (candidate.kinds || []).includes(source.kind)
    ));
    if (!adapter) {
      throw new CanvasAgentError(
        'CANVAS_SPEC_UNSUPPORTED',
        `No Canvas source adapter supports ${source.system}/${source.kind}.`,
      );
    }
    return { adapter, source };
  }

  async project(sourceValue, caller, options = {}) {
    const { adapter, source } = this.resolve(sourceValue);
    if (!await adapter.canRead(source, caller)) {
      throw new CanvasAgentError(
        'CANVAS_PERMISSION_DENIED',
        'The caller cannot read this Canvas source.',
        { status: 403 },
      );
    }
    let snapshot;
    try {
      snapshot = await adapter.readSnapshot(source, caller);
    } catch (error) {
      if (error instanceof CanvasAgentError) throw error;
      throw new CanvasAgentError(
        'CANVAS_SOURCE_UNAVAILABLE',
        'The Canvas source could not be verified.',
        {
          details: { adapter_id: adapter.id },
          status: 503,
        },
      );
    }
    const revision = String(await adapter.getRevision(snapshot)).slice(0, 160);
    const contentHash = String(await adapter.getContentHash(snapshot)).slice(0, 128);
    if (source.revision && source.revision !== revision) {
      throw new CanvasAgentError(
        'CANVAS_SOURCE_STALE',
        'The requested Canvas source revision is no longer current.',
        {
          details: { current_revision: revision },
          status: 409,
        },
      );
    }
    const canonicalSource = {
      ...source,
      revision,
      content_hash: contentHash,
    };
    const spec = await adapter.toAgentSpec(snapshot, {
      ...options,
      caller,
      source: canonicalSource,
    });
    const diagnostics = normalizeProjectionDiagnostics(
      typeof adapter.getDiagnostics === 'function'
        ? await adapter.getDiagnostics(snapshot, { ...options, caller, source: canonicalSource })
        : [],
    );
    return {
      adapter: {
        id: adapter.id,
        version: String(adapter.version || '1.0.0'),
      },
      source: canonicalSource,
      diagnostics,
      spec: {
        ...spec,
        source: canonicalSource,
      },
    };
  }
}
