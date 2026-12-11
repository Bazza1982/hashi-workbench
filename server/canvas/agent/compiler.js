import crypto from 'node:crypto';

import {
  CANVAS_AGENT_SPEC_VERSION,
  normalizeCanvasAgentSpec,
} from '../../../shared/canvas_agent_contract.js';
import {
  defaultApprovalPolicy,
} from '../../../shared/canvas_approval_contract.js';
import {
  createCanvasDocument,
  normalizeCanvasDocument,
} from '../../canvas_store.js';
import { sha256Json } from './canonical_json.js';
import { CanvasAgentError } from './errors.js';
import { CanvasLayoutAdapterRegistry } from './layout_registry.js';
import { layeredLayoutAdapter } from './layouts/layered.js';
import { gridLayoutAdapter } from './layouts/grid.js';
import { CanvasReferenceResolverRegistry } from './reference_resolver.js';

const KIND_TO_NODE = Object.freeze({
  agent: 'agent',
  approval: 'approval',
  artefact: 'artefact',
  document: 'artefact',
  group: 'group',
  message: 'message',
  note: 'note',
  result: 'result',
  role: 'agent',
  stage: 'group',
  step: 'task',
  task: 'task',
});

function stableId(prefix, bindingId, semanticKey) {
  const hash = crypto.createHash('sha256')
    .update(`${bindingId}\0${semanticKey}`, 'utf8')
    .digest('hex')
    .slice(0, 24);
  return `${prefix}-${hash}`;
}

function stageSemanticKey(stage) {
  return `stage.${crypto.createHash('sha256').update(stage, 'utf8').digest('hex').slice(0, 20)}`;
}

function projectionData(item, resolution, requester, approvalResolution) {
  const data = { title: item.title };
  if (['note', 'result', 'task', 'step'].includes(item.kind) && item.body !== undefined) {
    data.text = item.body;
  }
  if (['task', 'step'].includes(item.kind)) data.task_status = item.state || 'todo';
  if (['agent', 'role'].includes(item.kind)) {
    data.agent_id = item.ref?.id || '';
    data.display_name = resolution?.display_name || item.title;
    data.online = resolution?.online === true;
    if (item.instructions !== undefined) data.custom_instructions = item.instructions;
  }
  if (['artefact', 'document'].includes(item.kind)) {
    data.artefact_id = item.ref?.id || '';
    data.artefact_type = resolution?.artefact_type || 'resource';
    data.provider_id = resolution?.provider_id || 'unresolved';
    data.artefact_revision = Number(resolution?.revision) || 0;
    data.access = resolution?.access || 'read';
    data.capabilities = resolution?.capabilities || ['read'];
    data.resource_missing = resolution?.resolved === false;
  }
  if (item.kind === 'message') {
    data.text = item.body || '';
    data.source = item.provenance;
  }
  if (['group', 'stage'].includes(item.kind)) data.collapsed = false;
  if (item.kind === 'approval') {
    const preset = item.policy?.preset || 'human';
    data.approval_question = item.question || item.title;
    data.requester_agent_id = requester?.ref?.id || '';
    data.approval_policy = defaultApprovalPolicy(preset, {
      agentId: approvalResolution?.id || item.policy?.approver_ref?.id || '',
    });
  }
  return data;
}

export class CanvasSemanticCompiler {
  constructor({
    layouts = new CanvasLayoutAdapterRegistry({
      adapters: [layeredLayoutAdapter, gridLayoutAdapter],
    }),
    references = new CanvasReferenceResolverRegistry(),
    now,
  } = {}) {
    this.layouts = layouts;
    this.references = references;
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
  }

  compile(rawSpec, {
    bindingId,
    canvasId,
    compatibilityMode = false,
    caller,
    existingRelationKeyMap = {},
    existingSemanticKeyMap = {},
  } = {}) {
    const normalized = normalizeCanvasAgentSpec(rawSpec, { compatibilityMode });
    const spec = normalized.spec;
    const warnings = [...normalized.warnings];
    if (spec.schema !== CANVAS_AGENT_SPEC_VERSION) {
      throw new CanvasAgentError(
        'CANVAS_SPEC_UNSUPPORTED',
        'Canvas Agent spec version is unsupported.',
      );
    }
    const safeBindingId = String(bindingId || canvasId || '');
    if (!safeBindingId) {
      throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'A compiler binding ID is required.');
    }

    const semanticKeyMap = {};
    const stageByTitle = new Map();
    if (spec.layout.grouping === 'stage') {
      for (const item of spec.items) {
        if (!item.stage) continue;
        const key = stageSemanticKey(item.stage);
        if (!stageByTitle.has(item.stage)) stageByTitle.set(item.stage, key);
      }
    }
    const allSemanticKeys = [
      ...[...stageByTitle.values()],
      ...spec.items.map((item) => item.key),
    ];
    for (const key of allSemanticKeys) {
      semanticKeyMap[key] = existingSemanticKeyMap[key]
        || stableId('node', safeBindingId, key);
    }
    const itemByKey = new Map(spec.items.map((item) => [item.key, item]));
    const resolutionByKey = new Map();
    for (const item of spec.items) {
      if (item.ref) {
        const resolution = this.references.resolve(item.ref, { caller }, { compatibilityMode });
        resolutionByKey.set(item.key, resolution);
        if (resolution?.warning) warnings.push({ ...resolution.warning, item_key: item.key });
      }
      if (item.policy?.approver_ref) {
        const resolution = this.references.resolve(
          item.policy.approver_ref,
          { caller },
          { compatibilityMode },
        );
        resolutionByKey.set(`${item.key}:approver`, resolution);
        if (resolution?.warning) warnings.push({ ...resolution.warning, item_key: item.key });
      }
    }

    const nodes = [...stageByTitle.entries()]
      .map(([title, key]) => ({
        id: semanticKeyMap[key],
        type: 'group',
        position: { x: 0, y: 0 },
        data: { title, collapsed: false },
      }));
    for (const item of spec.items) {
      const requester = item.requester_key ? itemByKey.get(item.requester_key) : null;
      if (
        item.kind === 'approval'
        && requester
        && !['agent', 'role'].includes(requester.kind)
      ) {
        throw new CanvasAgentError(
          'CANVAS_SPEC_INVALID',
          `Approval requester '${item.requester_key}' must be an Agent or role.`,
          { details: { item_key: item.key } },
        );
      }
      const node = {
        id: semanticKeyMap[item.key],
        type: KIND_TO_NODE[item.kind],
        position: { x: 0, y: 0 },
        data: projectionData(
          item,
          resolutionByKey.get(item.key),
          requester,
          resolutionByKey.get(`${item.key}:approver`),
        ),
      };
      const parentKey = item.parent_key
        || (item.stage ? stageByTitle.get(item.stage) : null);
      if (parentKey) {
        const parent = itemByKey.get(parentKey);
        if (parent && !['group', 'stage'].includes(parent.kind)) {
          throw new CanvasAgentError(
            'CANVAS_SPEC_INVALID',
            `Parent '${parentKey}' is not a group.`,
            { details: { item_key: item.key } },
          );
        }
        node.parentId = semanticKeyMap[parentKey];
      }
      nodes.push(node);
    }
    const edges = spec.relations.map((relation) => ({
      id: existingRelationKeyMap[relation.key]
        || stableId('edge', safeBindingId, relation.key),
      source: semanticKeyMap[relation.from],
      target: semanticKeyMap[relation.to],
      relation: relation.relation,
    }));
    const relationKeyMap = Object.fromEntries(
      spec.relations.map((relation, index) => [relation.key, edges[index].id]),
    );

    const adapterId = `${spec.layout.strategy}/v1`;
    const layout = this.layouts.layout(adapterId, {
      nodes,
      edges,
      groups: nodes.filter((node) => node.type === 'group'),
      direction: spec.layout.direction,
      previousPositions: new Map(),
      lockedNodeIds: new Set(),
      hints: {},
    });
    warnings.push(...layout.warnings);
    const positions = new Map(layout.positions.map((entry) => [entry.id, entry.position]));
    const sizes = new Map((layout.sizes || []).map((entry) => [entry.id, entry]));
    const now = this.now();
    const document = normalizeCanvasDocument({
      ...createCanvasDocument(canvasId, spec.intent.title, now),
      revision: 1,
      nodes: nodes.map((node) => {
        const size = node.type === 'group' ? sizes.get(node.id) : null;
        return {
          ...node,
          position: positions.get(node.id) || node.position,
          ...(size ? {
            data: {
              ...node.data,
              layout_width: size.width,
              layout_height: size.height,
            },
          } : {}),
        };
      }),
      edges,
    });
    return {
      document,
      semantic_key_map: semanticKeyMap,
      relation_key_map: relationKeyMap,
      spec,
      spec_hash: sha256Json(spec),
      warnings,
      layout: {
        adapter_id: layout.adapterId,
        adapter_version: layout.adapterVersion,
      },
    };
  }
}
