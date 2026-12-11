import { matchesNamespacedContract } from './namespaced_contract.js';

export const MINATO_SURFACE_MANIFEST_VERSION = 'hashi_minato_surface_manifest/v1';
export const MINATO_CONTEXT_SNAPSHOT_VERSION = 'hashi_minato_context_snapshot/v1';

export const MINATO_SURFACE_VIEW_KINDS = Object.freeze([
  'current_objective',
  'shimanto_chapters',
  'approval_queue',
  'agent_party',
  'workflow_library',
  'workflow_runs',
  'canvas_library',
  'artefact_inventory',
  'activity_timeline',
]);

export const MINATO_SURFACE_ACTION_KINDS = Object.freeze([
  'open_canvas',
  'open_chat',
  'open_workbench',
]);

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const VIEW_KIND = /^[a-z][a-z0-9_]{0,79}$/;
const STATUS = /^[a-z][a-z0-9_-]{0,63}$/;

export class MinatoSurfaceContractError extends Error {
  constructor(message, field = '') {
    super(message);
    this.name = 'MinatoSurfaceContractError';
    this.code = 'MINATO_SURFACE_INVALID';
    this.field = field;
  }
}

function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new MinatoSurfaceContractError(`${field} must be an object.`, field);
  }
  return value;
}

function text(value, maximum, field, { required = false } = {}) {
  const output = String(value ?? '').trim();
  if (required && !output) {
    throw new MinatoSurfaceContractError(`${field} is required.`, field);
  }
  if (output.length > maximum) {
    throw new MinatoSurfaceContractError(`${field} is too long.`, field);
  }
  return output;
}

function identifier(value, field) {
  const output = text(value, 160, field, { required: true });
  if (!IDENTIFIER.test(output)) {
    throw new MinatoSurfaceContractError(`${field} is invalid.`, field);
  }
  return output;
}

function boundedArray(value, field, maximum) {
  if (!Array.isArray(value) || value.length > maximum) {
    throw new MinatoSurfaceContractError(`${field} is invalid.`, field);
  }
  return value;
}

function requireUniqueIds(records, field) {
  const ids = new Set();
  for (const record of records) {
    if (ids.has(record.id)) {
      throw new MinatoSurfaceContractError(`${field} contains duplicate ids.`, field);
    }
    ids.add(record.id);
  }
  return records;
}

function normalizeReference(value, field) {
  if (value === undefined || value === null) return null;
  const source = object(value, field);
  return {
    system: identifier(source.system, `${field}.system`),
    kind: identifier(source.kind, `${field}.kind`),
    id: identifier(source.id, `${field}.id`),
    ...(source.revision === undefined || source.revision === null
      ? {}
      : { revision: text(source.revision, 160, `${field}.revision`) }),
  };
}

function normalizeProject(value, field) {
  if (value === undefined || value === null) return null;
  const source = object(value, field);
  return {
    id: identifier(source.id, `${field}.id`),
    title: text(source.title, 240, `${field}.title`, { required: true }),
  };
}

function normalizeMetadata(value, field) {
  if (value === undefined || value === null) return {};
  const source = object(value, field);
  const output = {};
  for (const [key, candidate] of Object.entries(source).slice(0, 32)) {
    if (!VIEW_KIND.test(key)) {
      throw new MinatoSurfaceContractError(`${field}.${key} is invalid.`, `${field}.${key}`);
    }
    if (typeof candidate === 'boolean') output[key] = candidate;
    else if (typeof candidate === 'number' && Number.isFinite(candidate)) output[key] = candidate;
    else if (typeof candidate === 'string') output[key] = text(candidate, 4000, `${field}.${key}`);
    else if (Array.isArray(candidate)) {
      output[key] = candidate.slice(0, 64).map((item, index) => {
        const itemField = `${field}.${key}[${index}]`;
        if (typeof item === 'boolean') return item;
        if (typeof item === 'number' && Number.isFinite(item)) return item;
        if (typeof item === 'string') return text(item, 240, itemField);
        throw new MinatoSurfaceContractError(`${itemField} is unsupported.`, itemField);
      });
    } else if (candidate !== undefined && candidate !== null) {
      throw new MinatoSurfaceContractError(`${field}.${key} is unsupported.`, `${field}.${key}`);
    }
  }
  return output;
}

function normalizeAction(value, field) {
  const source = object(value, field);
  const kind = text(source.kind, 80, `${field}.kind`, { required: true });
  if (!MINATO_SURFACE_ACTION_KINDS.includes(kind)) {
    throw new MinatoSurfaceContractError(`${field}.kind is unsupported.`, `${field}.kind`);
  }
  const target = normalizeReference(source.target_ref, `${field}.target_ref`);
  if (kind !== 'open_workbench' && !target) {
    throw new MinatoSurfaceContractError(
      `${field}.target_ref is required.`,
      `${field}.target_ref`,
    );
  }
  return {
    id: identifier(source.id, `${field}.id`),
    kind,
    target_ref: target,
  };
}

function normalizeItem(value, field) {
  const source = object(value, field);
  const status = text(source.status || 'available', 64, `${field}.status`, { required: true });
  if (!STATUS.test(status)) {
    throw new MinatoSurfaceContractError(`${field}.status is invalid.`, `${field}.status`);
  }
  const actions = requireUniqueIds(
    boundedArray(source.actions || [], `${field}.actions`, 8)
      .map((action, index) => normalizeAction(action, `${field}.actions[${index}]`)),
    `${field}.actions`,
  );
  return {
    id: identifier(source.id, `${field}.id`),
    title: text(source.title, 240, `${field}.title`, { required: true }),
    ...(source.summary ? { summary: text(source.summary, 4000, `${field}.summary`) } : {}),
    status,
    ...(source.timestamp ? { timestamp: text(source.timestamp, 80, `${field}.timestamp`) } : {}),
    ...(source.ref ? { ref: normalizeReference(source.ref, `${field}.ref`) } : {}),
    metadata: normalizeMetadata(source.metadata, `${field}.metadata`),
    actions,
  };
}

function normalizeView(value, field) {
  const source = object(value, field);
  const kind = text(source.kind, 80, `${field}.kind`, { required: true });
  if (!VIEW_KIND.test(kind)) {
    throw new MinatoSurfaceContractError(`${field}.kind is invalid.`, `${field}.kind`);
  }
  const state = text(source.state || 'ready', 40, `${field}.state`, { required: true });
  if (!['ready', 'empty', 'degraded'].includes(state)) {
    throw new MinatoSurfaceContractError(`${field}.state is unsupported.`, `${field}.state`);
  }
  const scope = text(source.scope || 'project', 40, `${field}.scope`, { required: true });
  if (!['project', 'workspace'].includes(scope)) {
    throw new MinatoSurfaceContractError(`${field}.scope is unsupported.`, `${field}.scope`);
  }
  const priority = Number(source.priority ?? 100);
  if (!Number.isInteger(priority) || priority < 0 || priority > 1000) {
    throw new MinatoSurfaceContractError(`${field}.priority is invalid.`, `${field}.priority`);
  }
  return {
    id: identifier(source.id, `${field}.id`),
    kind,
    state,
    scope,
    priority,
    items: requireUniqueIds(
      boundedArray(source.items || [], `${field}.items`, 100)
        .map((item, index) => normalizeItem(item, `${field}.items[${index}]`)),
      `${field}.items`,
    ),
  };
}

function normalizeWarning(value, field) {
  const source = object(value, field);
  return {
    code: identifier(source.code, `${field}.code`),
  };
}

/**
 * Validate the semantic surface boundary shared by the server, MCP provider,
 * and replaceable Workbench renderer. Unknown view kinds remain valid so an
 * older client can render a safe generic card instead of rejecting the whole
 * surface when a provider is upgraded.
 */
export function normalizeMinatoSurfaceManifest(value) {
  const source = object(value, 'manifest');
  if (!matchesNamespacedContract(source.schema, MINATO_SURFACE_MANIFEST_VERSION)) {
    throw new MinatoSurfaceContractError('manifest.schema is unsupported.', 'manifest.schema');
  }
  const context = object(source.context, 'manifest.context');
  if (!matchesNamespacedContract(context.schema, MINATO_CONTEXT_SNAPSHOT_VERSION)) {
    throw new MinatoSurfaceContractError(
      'manifest.context.schema is unsupported.',
      'manifest.context.schema',
    );
  }
  const views = boundedArray(source.views, 'manifest.views', 32)
    .map((view, index) => normalizeView(view, `manifest.views[${index}]`))
    .sort((left, right) => left.priority - right.priority || left.id.localeCompare(right.id));
  requireUniqueIds(views, 'manifest.views');
  const projects = requireUniqueIds(
    boundedArray(source.projects || [], 'manifest.projects', 200)
      .map((project, index) => normalizeProject(project, `manifest.projects[${index}]`)),
    'manifest.projects',
  );
  return {
    schema: MINATO_SURFACE_MANIFEST_VERSION,
    surface_id: identifier(source.surface_id, 'manifest.surface_id'),
    revision: text(source.revision, 160, 'manifest.revision', { required: true }),
    generated_at: text(source.generated_at, 80, 'manifest.generated_at', { required: true }),
    context: {
      schema: MINATO_CONTEXT_SNAPSHOT_VERSION,
      project: normalizeProject(context.project, 'manifest.context.project'),
      objective: text(context.objective, 4000, 'manifest.context.objective'),
      shimanto_groups: boundedArray(
        context.shimanto_groups || [],
        'manifest.context.shimanto_groups',
        64,
      ).map((group, index) => normalizeReference(
        group,
        `manifest.context.shimanto_groups[${index}]`,
      )),
      ...(context.updated_at
        ? { updated_at: text(context.updated_at, 80, 'manifest.context.updated_at') }
        : {}),
    },
    projects,
    views,
    warnings: boundedArray(source.warnings || [], 'manifest.warnings', 32)
      .map((warning, index) => normalizeWarning(warning, `manifest.warnings[${index}]`)),
  };
}
