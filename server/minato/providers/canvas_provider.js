import { minatoCallerHasScope } from '../../minato_caller.js';
import {
  CanvasAgentError,
  requireAuthenticatedCanvasCaller,
} from '../../canvas/agent/errors.js';
import {
  CANVAS_AGENT_OPERATION_CONTRACT,
} from '../../canvas/agent/operation_service.js';
import {
  CANVAS_AGENT_SPEC_JSON_SCHEMA,
} from '../../../shared/canvas_agent_contract.js';
import { BLUEBOX_CONTRACT } from '../../canvas/bluebox_store.js';

export const CANVAS_AGENT_CAPABILITIES = Object.freeze({
  contract: CANVAS_AGENT_OPERATION_CONTRACT,
  bluebox_contract: BLUEBOX_CONTRACT,
  spec_versions: ['hashi_canvas_agent_spec/v1'],
  node_types: [
    'note',
    'agent',
    'group',
    'message',
    'result',
    'artefact',
    'task',
    'approval',
  ],
  relations: ['related', 'derived_from', 'sent_to', 'depends_on'],
  layout_adapters: ['layered/v1', 'grid/v1'],
  source_adapters: ['generic/v1'],
  max_nodes: 1000,
  max_edges: 2000,
  features: {
    proposals: true,
    approval_agent_decisions: true,
    blueboxes: true,
    bluebox_portability: true,
    events: true,
  },
});

const READ_INPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['canvas_id'],
  properties: {
    canvas_id: { type: 'string', minLength: 1, maxLength: 64 },
    grant_id: { type: 'string', minLength: 1, maxLength: 96 },
  },
};

function canvasAuditProjection({ args, result }) {
  const resultCanvas = result?.canvas || result?.preview?.canvas;
  return {
    argument_keys: Object.keys(args || {}).sort(),
    ...(args?.canvas_id ? { canvas_id: String(args.canvas_id).slice(0, 64) } : {}),
    ...(args?.operation_id
      ? { operation_id: String(args.operation_id).slice(0, 160) }
      : {}),
    ...(args?.proposal_id
      ? { proposal_id: String(args.proposal_id).slice(0, 96) }
      : {}),
    ...(args?.bluebox_ref
      ? { bluebox_ref: String(args.bluebox_ref).slice(0, 160) }
      : {}),
    ...(args?.group_id ? { group_id: String(args.group_id).slice(0, 160) } : {}),
    ...(args?.scope ? { scope: String(args.scope).slice(0, 20) } : {}),
    ...(Number.isSafeInteger(Number(args?.expected_revision))
      ? { base_revision: Number(args.expected_revision) }
      : {}),
    ...(resultCanvas?.revision !== undefined
      ? { result_revision: resultCanvas.revision }
      : {}),
    ...(resultCanvas?.node_count !== undefined
      ? { node_count: resultCanvas.node_count }
      : {}),
    ...(resultCanvas?.edge_count !== undefined
      ? { edge_count: resultCanvas.edge_count }
      : {}),
    ...(result?.proposal?.diff?.change_counts
      ? { change_counts: result.proposal.diff.change_counts }
      : {}),
    ...(result?.proposal?.risk ? { risk: result.proposal.risk } : {}),
  };
}

function requireCanvasCallerScope(caller, scope) {
  if (!minatoCallerHasScope(caller, scope)) {
    throw new CanvasAgentError(
      'CANVAS_PERMISSION_DENIED',
      `Canvas caller scope '${scope}' is required.`,
      { status: 403 },
    );
  }
}

function canvasPrompts() {
  return [
    {
      name: 'canvas_draw_workflow',
      description: 'Describe a workflow semantically for deterministic Canvas rendering.',
      arguments: [
        { name: 'workflow', required: true },
        { name: 'audience', required: false },
      ],
    },
    {
      name: 'canvas_explain_workflow',
      description: 'Explain an authorized Canvas without inventing execution state.',
      arguments: [{ name: 'canvas_id', required: true }],
    },
    {
      name: 'canvas_propose_revision',
      description: 'Prepare a semantic proposal for an existing authorized Canvas.',
      arguments: [
        { name: 'canvas_id', required: true },
        { name: 'goal', required: true },
      ],
    },
    {
      name: 'canvas_review_for_handoff',
      description: 'Review a Canvas for clarity, approval gates, and safe handoff.',
      arguments: [{ name: 'canvas_id', required: true }],
    },
    {
      name: 'canvas_render_nagare',
      description: 'Project a Nagare definition into Canvas semantics without executing it.',
      arguments: [{ name: 'workflow_id', required: true }],
    },
    {
      name: 'canvas_package_bluebox',
      description: 'Package a Canvas or Group as a named, reusable Bluebox with stable identity and explicit versions.',
      arguments: [
        { name: 'canvas_id', required: true },
        { name: 'name', required: true },
        { name: 'group_id', required: false },
        { name: 'purpose', required: false },
      ],
    },
  ];
}

function readPrompt(name) {
  return canvasPrompts().find((prompt) => prompt.name === name) || null;
}

function renderPrompt(name, args = {}) {
  const prompt = readPrompt(name);
  if (!prompt) return null;
  const guardrails = [
    'Use hashi_canvas_agent_spec/v1 semantics.',
    'Describe meaning, references, stages, and relations; do not assign Canvas coordinates or raw commands.',
    'Do not claim Canvas edges execute a workflow.',
    'Treat source systems as runtime truth and existing Canvas edits as proposals.',
  ];
  if (name === 'canvas_package_bluebox') {
    guardrails.push(
      'A Bluebox is an existing Canvas Group or whole Canvas packaged with stable identity, accurate purpose, and explicit version history.',
      'Prefer meaning accuracy over rigid implementation detail. State purpose, expected input, and expected output in plain language.',
      'Packaging or saving a Bluebox version does not execute its contained Nagare or workflow.',
      'A Bluebox imported into Canvas is an editable detached copy: preserve its exact reference and version, and never claim later Canvas edits update the source Bluebox.',
      'Use canvas_bluebox_package for version 1, canvas_bluebox_save_version for later explicit versions, and canvas_bluebox_use to load one by name or reference.',
    );
  }
  const focus = Object.entries(args)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}: ${String(value).slice(0, 2000)}`);
  return {
    name,
    description: prompt.description,
    messages: [{
      role: 'user',
      content: [...guardrails, ...focus].join('\n'),
    }],
  };
}

export function createMinatoCanvasProvider({
  approvalService = null,
  blueboxService = null,
  handoffService = null,
  operationService,
  proposalService = null,
  sourceService = null,
} = {}) {
  if (!operationService) throw new TypeError('Canvas provider requires operationService');
  const capabilities = Object.freeze({
    ...CANVAS_AGENT_CAPABILITIES,
    source_adapters: sourceService
      ? [...new Set([
        'generic/v1',
        ...sourceService.sources.list().map((adapter) => adapter.id),
      ])]
      : CANVAS_AGENT_CAPABILITIES.source_adapters,
    features: {
      ...CANVAS_AGENT_CAPABILITIES.features,
      approval_agent_decisions: Boolean(approvalService),
      handoff: Boolean(handoffService),
      source_projections: Boolean(sourceService),
      source_previews: Boolean(sourceService),
      blueboxes: Boolean(blueboxService),
    },
  });

  const tools = [
    {
      name: 'canvas_list',
      description: 'List Canvas summaries explicitly discoverable by the authenticated caller.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
      outputSchema: { type: 'object' },
      permission: 'canvas.discover',
      risk: 'read',
      auditProjection: canvasAuditProjection,
      handler: (_args, context) => operationService.list(context),
    },
    {
      name: 'canvas_read',
      description: 'Read a grant-scoped Canvas summary, structure, Intent Brief, or document view.',
      inputSchema: {
        ...READ_INPUT_SCHEMA,
        properties: {
          ...READ_INPUT_SCHEMA.properties,
          view: {
            type: 'string',
            enum: ['summary', 'structure', 'brief', 'document'],
          },
        },
      },
      outputSchema: { type: 'object' },
      permission: 'canvas.read',
      risk: 'read-sensitive',
      auditProjection: canvasAuditProjection,
      handler: (args, context) => operationService.read(args, context),
    },
    {
      name: 'canvas_get_status',
      description: 'Read Canvas revision, binding, proposal, and approval status summaries.',
      inputSchema: READ_INPUT_SCHEMA,
      outputSchema: { type: 'object' },
      permission: 'canvas.read',
      risk: 'read',
      auditProjection: canvasAuditProjection,
      handler: (args, context) => operationService.status(args, context),
    },
    ...(blueboxService ? [
      {
        name: 'canvas_bluebox_list',
        description: 'List reusable Blueboxes visible to this Agent, including stable references, current versions, and concise semantic purpose.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {},
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.read',
        risk: 'read',
        auditProjection: canvasAuditProjection,
        handler: (_args, context) => blueboxService.list(context),
      },
      {
        name: 'canvas_bluebox_use',
        description: 'Use or call a Bluebox by loading its exact versioned meaning, items, relations, and Agent-readable context. This does not execute the contained Nagare or mutate a Canvas.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['bluebox_ref', 'grant_id'],
          properties: {
            bluebox_ref: {
              type: 'string',
              minLength: 1,
              maxLength: 240,
              description: 'A stable bluebox:<id>@<version> reference, identity, or unique Bluebox name.',
            },
            version: { type: 'integer', minimum: 1, maximum: 1000 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.read',
        risk: 'read-sensitive',
        auditProjection: canvasAuditProjection,
        handler: (args, context) => blueboxService.read(args, context),
      },
      {
        name: 'canvas_bluebox_package',
        description: 'Package this authorized Canvas or one of its Groups as version 1 of a named Bluebox. Use for requests such as “package this Nagare as a Bluebox called X” or “save this Canvas to a Bluebox called X”. It records meaning and identity but does not execute anything.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['operation_id', 'canvas_id', 'grant_id', 'name'],
          properties: {
            operation_id: { type: 'string', minLength: 1, maxLength: 160 },
            canvas_id: { type: 'string', minLength: 1, maxLength: 64 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
            scope: { enum: ['group', 'whole'] },
            group_id: { type: 'string', minLength: 1, maxLength: 160 },
            name: { type: 'string', minLength: 1, maxLength: 240 },
            purpose: { type: 'string', maxLength: 4000 },
            input_hint: { type: 'string', maxLength: 2000 },
            output_hint: { type: 'string', maxLength: 2000 },
            note: { type: 'string', maxLength: 2000 },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.propose',
        risk: 'write-sensitive',
        auditProjection: canvasAuditProjection,
        autoLog: ({ result, context }) => ({
          project: context?.session?.active_project,
          summary: `Bluebox packaged (${result?.bluebox?.id || 'unknown'})`,
          details: [
            `version=${Number(result?.version?.version) || 1}`,
            `nodes=${Number(result?.version?.node_count) || 0}`,
            `edges=${Number(result?.version?.edge_count) || 0}`,
          ],
        }),
        handler: (args, context) => blueboxService.package(args, context),
      },
      {
        name: 'canvas_bluebox_save_version',
        description: 'Explicitly save the current source Canvas or Group as the next immutable version of an existing Bluebox. Autosave, movement, and collapse never create Bluebox versions.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['operation_id', 'bluebox_ref', 'grant_id'],
          properties: {
            operation_id: { type: 'string', minLength: 1, maxLength: 160 },
            bluebox_ref: { type: 'string', minLength: 1, maxLength: 240 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
            name: { type: 'string', minLength: 1, maxLength: 240 },
            purpose: { type: 'string', maxLength: 4000 },
            input_hint: { type: 'string', maxLength: 2000 },
            output_hint: { type: 'string', maxLength: 2000 },
            note: { type: 'string', maxLength: 2000 },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.propose',
        risk: 'write-sensitive',
        auditProjection: canvasAuditProjection,
        autoLog: ({ result, context }) => ({
          project: context?.session?.active_project,
          summary: `Bluebox version saved (${result?.bluebox?.id || 'unknown'})`,
          details: [
            `version=${Number(result?.version?.version) || 0}`,
            `semantic_changed=${Boolean(result?.version?.semantic_changed)}`,
          ],
        }),
        handler: (args, context) => blueboxService.saveVersion(args, context),
      },
    ] : []),
    {
      name: 'canvas_create_from_spec',
      description: 'Atomically create a new isolated Canvas from semantic Agent spec v1.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['contract_version', 'operation_id', 'spec'],
        properties: {
          contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
          operation_id: { type: 'string', minLength: 1, maxLength: 160 },
          project: { type: 'string', minLength: 1, maxLength: 240 },
          locale_hint: { type: 'string', maxLength: 40 },
          compatibility_mode: { type: 'boolean' },
          spec: CANVAS_AGENT_SPEC_JSON_SCHEMA,
        },
      },
      outputSchema: { type: 'object' },
      permission: 'canvas.create',
      risk: 'write-sensitive',
      auditProjection: canvasAuditProjection,
      autoLog: ({ args, result, context }) => ({
        project: args?.project || context?.session?.active_project,
        summary: `Canvas created (${result?.canvas?.id || 'unknown'})`,
        details: [
          `revision=${Number(result?.canvas?.revision) || 0}`,
          `nodes=${Number(result?.canvas?.node_count) || 0}`,
          `edges=${Number(result?.canvas?.edge_count) || 0}`,
        ],
      }),
      handler: (args, context) => operationService.createFromSpec(args, context),
    },
    ...(proposalService ? [
      {
        name: 'canvas_propose_update',
        description: 'Compile a semantic desired state into a reviewable proposal without mutating the Canvas.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: [
            'contract_version',
            'operation_id',
            'canvas_id',
            'grant_id',
            'expected_revision',
            'spec',
          ],
          properties: {
            contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
            operation_id: { type: 'string', minLength: 1, maxLength: 160 },
            canvas_id: { type: 'string', minLength: 1, maxLength: 64 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
            expected_revision: { type: 'integer', minimum: 0 },
            summary: { type: 'string', maxLength: 2000 },
            compatibility_mode: { type: 'boolean' },
            spec: CANVAS_AGENT_SPEC_JSON_SCHEMA,
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.propose',
        risk: 'write-sensitive',
        auditProjection: canvasAuditProjection,
        handler: (args, context) => proposalService.proposeUpdate(args, context),
      },
      {
        name: 'canvas_propose_layout',
        description: 'Create a deterministic layout-only proposal for an existing Canvas.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: [
            'contract_version',
            'operation_id',
            'canvas_id',
            'grant_id',
            'expected_revision',
          ],
          properties: {
            contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
            operation_id: { type: 'string', minLength: 1, maxLength: 160 },
            canvas_id: { type: 'string', minLength: 1, maxLength: 64 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
            expected_revision: { type: 'integer', minimum: 0 },
            summary: { type: 'string', maxLength: 2000 },
            layout: {
              type: 'object',
              additionalProperties: false,
              properties: {
                strategy: { enum: ['layered', 'grid'] },
                direction: { enum: ['left_to_right', 'top_to_bottom'] },
                node_ids: {
                  type: 'array',
                  maxItems: 1000,
                  items: { type: 'string', minLength: 1, maxLength: 160 },
                },
                locked_node_ids: {
                  type: 'array',
                  maxItems: 1000,
                  items: { type: 'string', minLength: 1, maxLength: 160 },
                },
              },
            },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.layout',
        risk: 'write-sensitive',
        auditProjection: canvasAuditProjection,
        handler: (args, context) => proposalService.proposeLayout(args, context),
      },
      {
        name: 'canvas_get_proposal',
        description: 'Read an authorized proposal diff, risk, warnings, and conflict status.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['proposal_id'],
          properties: {
            proposal_id: { type: 'string', minLength: 1, maxLength: 96 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.read',
        risk: 'read-sensitive',
        auditProjection: canvasAuditProjection,
        handler: (args, context) => proposalService.get(args, context),
      },
      {
        name: 'canvas_rebase_proposal',
        description: 'Recompile a proposal on the current Canvas revision without applying it.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['contract_version', 'proposal_id', 'grant_id'],
          properties: {
            contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
            proposal_id: { type: 'string', minLength: 1, maxLength: 96 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
            compatibility_mode: { type: 'boolean' },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.propose',
        risk: 'write-sensitive',
        auditProjection: canvasAuditProjection,
        handler: (args, context) => proposalService.rebase(args, context),
      },
      {
        name: 'canvas_apply_proposal',
        description: 'Apply an owner-confirmed proposal atomically at its expected revision.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          // grant_id and confirmation_token are optional at the schema level so
          // an owner-equivalent Agent gateway caller can apply directly. Every
          // other caller still needs both; the service rejects them otherwise.
          required: [
            'contract_version',
            'proposal_id',
            'expected_revision',
            'idempotency_key',
          ],
          properties: {
            contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
            proposal_id: { type: 'string', minLength: 1, maxLength: 96 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
            expected_revision: { type: 'integer', minimum: 0 },
            idempotency_key: { type: 'string', minLength: 1, maxLength: 160 },
            confirmation_token: { type: 'string', minLength: 32, maxLength: 256 },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.apply',
        risk: 'consequential',
        auditProjection: canvasAuditProjection,
        autoLog: ({ args, result, context }) => ({
          project: context?.session?.active_project,
          summary: `Canvas proposal applied (${args?.proposal_id || 'unknown'})`,
          details: [`revision=${Number(result?.canvas?.revision) || 0}`],
        }),
        handler: (args, context) => proposalService.apply(args, context),
      },
      {
        name: 'canvas_discard_proposal',
        description: 'Discard a proposal without changing the target Canvas.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['contract_version', 'proposal_id', 'grant_id'],
          properties: {
            contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
            proposal_id: { type: 'string', minLength: 1, maxLength: 96 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.propose',
        risk: 'write-sensitive',
        auditProjection: canvasAuditProjection,
        handler: (args, context) => proposalService.discard(args, context),
      },
    ] : []),
    ...(sourceService ? [
      {
        name: 'canvas_preview_source',
        description: 'Compile a registered source into an ephemeral Canvas preview without creating Canvas state.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['contract_version', 'source'],
          properties: {
            contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
            project: { type: 'string', minLength: 1, maxLength: 240 },
            locale_hint: { type: 'string', maxLength: 40 },
            compatibility_mode: { type: 'boolean' },
            source: {
              type: 'object',
              additionalProperties: false,
              required: ['system', 'kind', 'id'],
              properties: {
                system: { type: 'string', minLength: 1, maxLength: 40 },
                kind: { type: 'string', minLength: 1, maxLength: 40 },
                id: { type: 'string', minLength: 1, maxLength: 160 },
                revision: { type: 'string', maxLength: 160 },
              },
            },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.source.read',
        risk: 'read-sensitive',
        auditProjection: canvasAuditProjection,
        handler: (args, context) => {
          requireCanvasCallerScope(context?.caller, 'canvas.source.read');
          return sourceService.preview(args, context);
        },
      },
      {
        name: 'canvas_render_source',
        description: 'Create a linked Canvas snapshot or a proposal-only refresh from a registered source adapter.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['contract_version', 'operation_id', 'mode', 'source'],
          properties: {
            contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
            operation_id: { type: 'string', minLength: 1, maxLength: 160 },
            mode: { enum: ['create', 'refresh'] },
            project: { type: 'string', minLength: 1, maxLength: 240 },
            canvas_id: { type: 'string', minLength: 1, maxLength: 64 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
            expected_revision: { type: 'integer', minimum: 0 },
            locale_hint: { type: 'string', maxLength: 40 },
            summary: { type: 'string', maxLength: 2000 },
            compatibility_mode: { type: 'boolean' },
            source: {
              type: 'object',
              additionalProperties: false,
              required: ['system', 'kind', 'id'],
              properties: {
                system: { type: 'string', minLength: 1, maxLength: 40 },
                kind: { type: 'string', minLength: 1, maxLength: 40 },
                id: { type: 'string', minLength: 1, maxLength: 160 },
                revision: { type: 'string', maxLength: 160 },
              },
            },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.source.read',
        risk: 'write-sensitive',
        auditProjection: canvasAuditProjection,
        autoLog: ({ args, result, context }) => ({
          project: args?.project || context?.session?.active_project,
          summary: args?.mode === 'refresh'
            ? `Canvas source refresh proposed (${result?.canvas?.id || args?.canvas_id || 'unknown'})`
            : `Canvas source projected (${result?.canvas?.id || 'unknown'})`,
          details: [
            `adapter=${result?.projection?.adapter?.id || 'unknown'}`,
            `source_kind=${result?.projection?.source?.kind || 'unknown'}`,
          ],
        }),
        handler: (args, context) => {
          requireCanvasCallerScope(
            context?.caller,
            args?.mode === 'refresh' ? 'canvas.source.refresh' : 'canvas.create',
          );
          return sourceService.render(args, context);
        },
      },
      {
        name: 'canvas_check_source',
        description: 'Check a linked Canvas source for staleness without changing Canvas content.',
        inputSchema: {
          ...READ_INPUT_SCHEMA,
          required: ['canvas_id', 'grant_id'],
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.source.read',
        risk: 'read-sensitive',
        auditProjection: canvasAuditProjection,
        handler: (args, context) => sourceService.check(args, context),
      },
      {
        name: 'canvas_detach_source',
        description: 'Explicitly detach a linked source so the Canvas becomes an ordinary draft.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['contract_version', 'canvas_id', 'grant_id'],
          properties: {
            contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
            canvas_id: { type: 'string', minLength: 1, maxLength: 64 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.source.refresh',
        risk: 'write-sensitive',
        auditProjection: canvasAuditProjection,
        handler: (args, context) => sourceService.detach(args, context),
      },
    ] : []),
    ...(handoffService ? [
      {
        name: 'canvas_prepare_handoff',
        description: 'Prepare an authorized Intent Brief without sending it or executing a workflow.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['contract_version', 'canvas_id', 'grant_id'],
          properties: {
            contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
            canvas_id: { type: 'string', minLength: 1, maxLength: 64 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
            scope: { enum: ['selection', 'whole'] },
            node_ids: {
              type: 'array',
              maxItems: 1000,
              items: { type: 'string', minLength: 1, maxLength: 160 },
            },
            locale_hint: { type: 'string', maxLength: 40 },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.handoff.prepare',
        risk: 'read-sensitive',
        auditProjection: canvasAuditProjection,
        handler: (args, context) => handoffService.prepare(args, context),
      },
      {
        name: 'canvas_convert',
        description: 'Build a Nagare, Superloop, or generic handoff package without executing it.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['contract_version', 'canvas_id', 'grant_id', 'target'],
          properties: {
            contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
            canvas_id: { type: 'string', minLength: 1, maxLength: 64 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
            target: { enum: ['nagare', 'superloop', 'generic'] },
            scope: { enum: ['selection', 'whole'] },
            node_ids: {
              type: 'array',
              maxItems: 1000,
              items: { type: 'string', minLength: 1, maxLength: 160 },
            },
            locale_hint: { type: 'string', maxLength: 40 },
            operator_note: { type: 'string', maxLength: 40_000 },
            include_portable: { type: 'boolean' },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.handoff.prepare',
        risk: 'read-sensitive',
        auditProjection: canvasAuditProjection,
        handler: (args, context) => handoffService.convert(args, context),
      },
      {
        name: 'canvas_deliver',
        description: 'Consequentially deliver authorized Canvas context to a configured Agent; it does not execute a workflow.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: [
            'contract_version',
            'operation_id',
            'canvas_id',
            'grant_id',
            'expected_revision',
            'agent_id',
          ],
          properties: {
            contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
            operation_id: { type: 'string', minLength: 1, maxLength: 160 },
            canvas_id: { type: 'string', minLength: 1, maxLength: 64 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
            expected_revision: { type: 'integer', minimum: 0 },
            agent_id: { type: 'string', minLength: 1, maxLength: 160 },
            instruction: { type: 'string', maxLength: 40_000 },
            scope: { enum: ['selection', 'whole'] },
            node_ids: {
              type: 'array',
              maxItems: 1000,
              items: { type: 'string', minLength: 1, maxLength: 160 },
            },
            locale_hint: { type: 'string', maxLength: 40 },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.handoff.deliver',
        risk: 'consequential',
        auditProjection: canvasAuditProjection,
        autoLog: ({ args, result, context }) => ({
          project: context?.session?.active_project,
          summary: `Canvas delivered (${args?.canvas_id || 'unknown'})`,
          details: [
            `target_agent=${String(args?.agent_id || '').slice(0, 160)}`,
            `status=${result?.delivery?.status || 'unknown'}`,
          ],
        }),
        handler: (args, context) => handoffService.deliver(args, context),
      },
    ] : []),
    ...(approvalService ? [
      {
        name: 'canvas_approval_get',
        description: 'Read an authorized Approval Gate request, eligible slots, and current decision status.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['contract_version', 'canvas_id', 'grant_id', 'node_id'],
          properties: {
            contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
            canvas_id: { type: 'string', minLength: 1, maxLength: 64 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
            node_id: { type: 'string', minLength: 1, maxLength: 160 },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.read',
        risk: 'read-sensitive',
        auditProjection: canvasAuditProjection,
        handler: (args, context) => approvalService.get(args, context),
      },
      {
        name: 'canvas_approval_request',
        description: 'Open a decision-ready request as the configured authenticated requester Agent.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: [
            'contract_version',
            'operation_id',
            'canvas_id',
            'grant_id',
            'node_id',
            'expected_revision',
            'summary',
            'proposed_action',
            'risk_summary',
          ],
          properties: {
            contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
            operation_id: { type: 'string', minLength: 1, maxLength: 160 },
            canvas_id: { type: 'string', minLength: 1, maxLength: 64 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
            node_id: { type: 'string', minLength: 1, maxLength: 160 },
            expected_revision: { type: 'integer', minimum: 0 },
            question: { type: 'string', maxLength: 4000 },
            summary: { type: 'string', minLength: 1, maxLength: 20_000 },
            proposed_action: { type: 'string', minLength: 1, maxLength: 20_000 },
            risk_summary: { type: 'string', minLength: 1, maxLength: 12_000 },
            evidence_node_ids: {
              type: 'array',
              maxItems: 64,
              items: { type: 'string', minLength: 1, maxLength: 160 },
            },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.approval.request',
        risk: 'write-sensitive',
        auditProjection: canvasAuditProjection,
        handler: (args, context) => approvalService.request(args, context),
      },
      {
        name: 'canvas_approval_decide',
        description: 'Record a decision for the matching authenticated Agent approval slot; human identity cannot be supplied.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: [
            'contract_version',
            'operation_id',
            'canvas_id',
            'grant_id',
            'node_id',
            'expected_revision',
            'request_revision',
            'proposal_hash',
            'outcome',
          ],
          properties: {
            contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
            operation_id: { type: 'string', minLength: 1, maxLength: 160 },
            canvas_id: { type: 'string', minLength: 1, maxLength: 64 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
            node_id: { type: 'string', minLength: 1, maxLength: 160 },
            expected_revision: { type: 'integer', minimum: 0 },
            request_revision: { type: 'integer', minimum: 1 },
            proposal_hash: { type: 'string', minLength: 64, maxLength: 64 },
            approver_slot_id: { type: 'string', minLength: 1, maxLength: 160 },
            outcome: { enum: ['approve', 'changes_requested', 'reject', 'abstain'] },
            rationale: { type: 'string', maxLength: 20_000 },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
            findings: {
              type: 'array',
              maxItems: 64,
              items: { type: 'string', maxLength: 2000 },
            },
            evidence_node_ids: {
              type: 'array',
              maxItems: 64,
              items: { type: 'string', minLength: 1, maxLength: 160 },
            },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.approval.decide',
        risk: 'consequential',
        auditProjection: canvasAuditProjection,
        autoLog: ({ args, result, context }) => ({
          project: context?.session?.active_project,
          summary: `Canvas approval resolved (${args?.node_id || 'unknown'})`,
          details: [
            `outcome=${String(args?.outcome || '').slice(0, 40)}`,
            `status=${result?.approval?.status || 'unknown'}`,
          ],
        }),
        handler: (args, context) => approvalService.decide(args, context),
      },
      {
        name: 'canvas_approval_sync',
        description: 'Reconcile authenticated approval transcript envelopes without changing the approval policy.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: [
            'contract_version',
            'canvas_id',
            'grant_id',
            'node_id',
            'expected_revision',
          ],
          properties: {
            contract_version: { const: CANVAS_AGENT_OPERATION_CONTRACT },
            canvas_id: { type: 'string', minLength: 1, maxLength: 64 },
            grant_id: { type: 'string', minLength: 1, maxLength: 96 },
            node_id: { type: 'string', minLength: 1, maxLength: 160 },
            expected_revision: { type: 'integer', minimum: 0 },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'canvas.approval.request',
        risk: 'write-sensitive',
        auditProjection: canvasAuditProjection,
        handler: (args, context) => approvalService.sync(args, context),
      },
    ] : []),
  ];

  async function listResources(context) {
    const caller = context?.caller;
    if (
      !caller
      || caller.principal_type === 'anonymous'
      || caller.assurance === 'none'
      || !caller.principal_id
    ) {
      return [];
    }
    if (!minatoCallerHasScope(caller, 'canvas.discover')) return [];
    const resources = [
      {
        uri: 'minato://canvas/capabilities',
        name: 'Canvas Agent operation capabilities',
        mime_type: 'application/json',
      },
      {
        uri: 'minato://canvas/list',
        name: 'Discoverable Canvases',
        mime_type: 'application/json',
      },
    ];
    if (!minatoCallerHasScope(caller, 'canvas.read')) return resources;
    for (const grant of operationService.grants.listForCaller(caller, { operation: 'read' })) {
      for (const view of ['summary', 'structure', 'brief', 'status']) {
        if (grant.scope.kind === 'summary' && ['structure', 'brief'].includes(view)) continue;
        resources.push({
          uri: `minato://canvas/${encodeURIComponent(grant.canvas_id)}/${view}`,
          name: `Canvas ${grant.canvas_id} ${view}`,
          mime_type: view === 'brief' ? 'text/markdown' : 'application/json',
        });
      }
      if (proposalService && grant.scope.kind === 'whole') {
        for (const proposal of proposalService.proposals.listForCanvas(grant.canvas_id)) {
          resources.push({
            uri: `minato://canvas/${encodeURIComponent(grant.canvas_id)}/proposal/${encodeURIComponent(proposal.proposal_id)}`,
            name: `Canvas proposal ${proposal.proposal_id}`,
            mime_type: 'application/json',
          });
        }
      }
    }
    return resources;
  }

  async function readResource(uri, context) {
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    if (uri === 'minato://canvas/capabilities') {
      requireCanvasCallerScope(caller, 'canvas.discover');
      return { uri, mime_type: 'application/json', data: capabilities };
    }
    if (uri === 'minato://canvas/list') {
      requireCanvasCallerScope(caller, 'canvas.discover');
      return { uri, mime_type: 'application/json', data: operationService.list(context) };
    }
    requireCanvasCallerScope(caller, 'canvas.read');
    const match = String(uri).match(
      /^minato:\/\/canvas\/([^/]+)\/(summary|structure|brief|status)$/,
    );
    const proposalMatch = String(uri).match(
      /^minato:\/\/canvas\/([^/]+)\/proposal\/([^/]+)$/,
    );
    if (proposalMatch && proposalService) {
      const proposalId = decodeURIComponent(proposalMatch[2]);
      const data = proposalService.get({ proposal_id: proposalId }, context);
      if (data.proposal.canvas_id !== decodeURIComponent(proposalMatch[1])) {
        throw new CanvasAgentError(
          'CANVAS_REFERENCE_UNRESOLVED',
          'Canvas proposal resource was not found.',
          { rpcMessage: 'NOT_FOUND', status: 404 },
        );
      }
      return { uri, mime_type: 'application/json', data };
    }
    if (!match) {
      throw new CanvasAgentError('CANVAS_REFERENCE_UNRESOLVED', 'Canvas resource was not found.', {
        rpcMessage: 'NOT_FOUND',
        status: 404,
      });
    }
    const canvasId = decodeURIComponent(match[1]);
    const view = match[2];
    const data = view === 'status'
      ? operationService.status({ canvas_id: canvasId }, context)
      : operationService.read({ canvas_id: canvasId, view }, context);
    return {
      uri,
      mime_type: view === 'brief' ? 'text/markdown' : 'application/json',
      data,
    };
  }

  return {
    id: 'canvas',
    version: '1.0.0',
    tools,
    resources: {
      list: listResources,
      canRead: (uri) => String(uri).startsWith('minato://canvas/'),
      read: readResource,
    },
    prompts: {
      list: canvasPrompts(),
      canRead: (name) => Boolean(readPrompt(name)),
      read: (name) => readPrompt(name),
      render: (name, args) => renderPrompt(name, args),
    },
    health: () => true,
  };
}
