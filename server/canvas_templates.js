/**
 * Intent Canvas Phase I5 — modular intent templates.
 * Templates only produce Document nodes/edges (no runtime, deliveries, or secrets).
 */

import crypto from 'node:crypto';

import {
  CanvasStoreError,
  createCanvasDocument,
  normalizeCanvasDocument,
  normalizeCanvasEdge,
  normalizeCanvasNode,
} from './canvas_store.js';

export const TEMPLATE_CATALOGUE_VERSION = 1;

/**
 * Built-in template library (plug-in style data — not hardcoded into canvas_store core).
 * node/edge ids are template-local and remapped on instantiate.
 */
const TEMPLATE_LIBRARY = Object.freeze([
  Object.freeze({
    id: 'intent_skeleton',
    title: 'Intent skeleton',
    description: 'Goal note, agent block, and an artefact slot — ready for Give to Agent.',
    default_title: 'Intent sketch',
    tags: Object.freeze(['starter', 'intent']),
    nodes: Object.freeze([
      Object.freeze({
        id: 'goal',
        type: 'note',
        position: { x: 80, y: 120 },
        data: {
          title: 'Goal',
          text: 'Describe the outcome you want in one or two sentences.',
        },
      }),
      Object.freeze({
        id: 'agent',
        type: 'agent',
        position: { x: 420, y: 100 },
        data: {
          title: 'Capable agent',
          agent_id: '',
          custom_instructions: 'Read the intent sketch, clarify gaps, and execute or propose next steps.',
        },
      }),
      Object.freeze({
        id: 'artefact',
        type: 'artefact',
        position: { x: 80, y: 320 },
        data: {
          title: 'Artefact slot',
          artefact_id: '',
          artefact_type: 'resource',
          access: 'read',
          capabilities: ['read', 'agent-context'],
          resource_missing: true,
          preview_text: 'Link a controlled artefact when ready.',
        },
      }),
    ]),
    edges: Object.freeze([
      Object.freeze({
        id: 'e-goal-agent',
        source: 'goal',
        target: 'agent',
        relation: 'sent_to',
      }),
      Object.freeze({
        id: 'e-art-agent',
        source: 'artefact',
        target: 'agent',
        relation: 'related',
      }),
    ]),
  }),
  Object.freeze({
    id: 'meeting_minutes',
    title: 'Meeting minutes → summary',
    description: 'Capture notes and hand them to a summary agent.',
    default_title: 'Meeting notes',
    tags: Object.freeze(['meeting', 'summary']),
    nodes: Object.freeze([
      Object.freeze({
        id: 'agenda',
        type: 'note',
        position: { x: 64, y: 80 },
        data: {
          title: 'Agenda / context',
          text: 'Meeting title, attendees, and purpose.',
        },
      }),
      Object.freeze({
        id: 'raw-notes',
        type: 'note',
        position: { x: 64, y: 280 },
        data: {
          title: 'Raw notes',
          text: 'Paste or type rough notes during the meeting.',
        },
      }),
      Object.freeze({
        id: 'summary-agent',
        type: 'agent',
        position: { x: 420, y: 180 },
        data: {
          title: 'Summary agent',
          agent_id: '',
          custom_instructions:
            'Produce decisions, action items (owner + due), and open questions. Prefer structured bullets.',
        },
      }),
      Object.freeze({
        id: 'summary-out',
        type: 'result',
        position: { x: 720, y: 180 },
        data: {
          title: 'Summary (pin reply here)',
          text: 'After Give to Agent, pin the model reply onto the canvas.',
        },
      }),
    ]),
    edges: Object.freeze([
      Object.freeze({
        id: 'e1',
        source: 'agenda',
        target: 'summary-agent',
        relation: 'sent_to',
      }),
      Object.freeze({
        id: 'e2',
        source: 'raw-notes',
        target: 'summary-agent',
        relation: 'sent_to',
      }),
      Object.freeze({
        id: 'e3',
        source: 'summary-out',
        target: 'summary-agent',
        relation: 'derived_from',
      }),
    ]),
  }),
  Object.freeze({
    id: 'document_review',
    title: 'Document review loop',
    description: 'Source material, review agent, and revision notes.',
    default_title: 'Document review',
    tags: Object.freeze(['review', 'document']),
    nodes: Object.freeze([
      Object.freeze({
        id: 'source',
        type: 'artefact',
        position: { x: 64, y: 120 },
        data: {
          title: 'Source document',
          artefact_id: '',
          artefact_type: 'document',
          access: 'read',
          capabilities: ['read', 'preview', 'agent-context'],
          resource_missing: true,
          preview_text: 'Attach or link the document to review.',
        },
      }),
      Object.freeze({
        id: 'criteria',
        type: 'note',
        position: { x: 64, y: 340 },
        data: {
          title: 'Review criteria',
          text: 'What must be checked? Tone, facts, structure, risks…',
        },
      }),
      Object.freeze({
        id: 'reviewer',
        type: 'agent',
        position: { x: 400, y: 180 },
        data: {
          title: 'Reviewer agent',
          agent_id: '',
          custom_instructions:
            'Review against the criteria. List findings by severity and suggest concrete edits. Do not invent sources.',
        },
      }),
      Object.freeze({
        id: 'findings',
        type: 'result',
        position: { x: 700, y: 180 },
        data: {
          title: 'Findings',
          text: 'Pin review output here after handoff.',
        },
      }),
    ]),
    edges: Object.freeze([
      Object.freeze({
        id: 'e1',
        source: 'source',
        target: 'reviewer',
        relation: 'sent_to',
      }),
      Object.freeze({
        id: 'e2',
        source: 'reviewer',
        target: 'criteria',
        relation: 'depends_on',
      }),
      Object.freeze({
        id: 'e3',
        source: 'findings',
        target: 'reviewer',
        relation: 'derived_from',
      }),
    ]),
  }),
  Object.freeze({
    id: 'multi_agent_relay',
    title: 'Multi-agent relay',
    description: 'Research → write → review relay for capable agents.',
    default_title: 'Agent relay',
    tags: Object.freeze(['relay', 'multi-agent']),
    nodes: Object.freeze([
      Object.freeze({
        id: 'brief',
        type: 'note',
        position: { x: 48, y: 200 },
        data: {
          title: 'Project brief',
          text: 'Audience, constraints, and definition of done.',
        },
      }),
      Object.freeze({
        id: 'research',
        type: 'agent',
        position: { x: 300, y: 80 },
        data: {
          title: 'Research agent',
          agent_id: '',
          custom_instructions: 'Gather facts and outline options. Cite uncertainty explicitly.',
        },
      }),
      Object.freeze({
        id: 'writer',
        type: 'agent',
        position: { x: 560, y: 200 },
        data: {
          title: 'Writer agent',
          agent_id: '',
          custom_instructions: 'Draft from research notes. Keep claims grounded in the brief.',
        },
      }),
      Object.freeze({
        id: 'reviewer',
        type: 'agent',
        position: { x: 820, y: 80 },
        data: {
          title: 'Review agent',
          agent_id: '',
          custom_instructions: 'Critique the draft; list must-fix issues before delivery.',
        },
      }),
      Object.freeze({
        id: 'delivery',
        type: 'result',
        position: { x: 820, y: 300 },
        data: {
          title: 'Delivery package',
          text: 'Final draft and review notes land here (pin replies).',
        },
      }),
    ]),
    edges: Object.freeze([
      Object.freeze({
        id: 'e1',
        source: 'brief',
        target: 'research',
        relation: 'sent_to',
      }),
      Object.freeze({
        id: 'e2',
        source: 'writer',
        target: 'research',
        relation: 'depends_on',
      }),
      Object.freeze({
        id: 'e3',
        source: 'reviewer',
        target: 'writer',
        relation: 'depends_on',
      }),
      Object.freeze({
        id: 'e4',
        source: 'delivery',
        target: 'reviewer',
        relation: 'derived_from',
      }),
      Object.freeze({
        id: 'e5',
        source: 'writer',
        target: 'delivery',
        relation: 'related',
      }),
    ]),
  }),
]);

const BY_ID = new Map(TEMPLATE_LIBRARY.map((item) => [item.id, item]));

export function listCanvasTemplates() {
  return TEMPLATE_LIBRARY.map((template) => ({
    id: template.id,
    title: template.title,
    description: template.description,
    default_title: template.default_title,
    tags: [...template.tags],
    node_count: template.nodes.length,
    edge_count: template.edges.length,
  }));
}

export function getCanvasTemplate(templateId) {
  const id = String(templateId || '').trim();
  const template = BY_ID.get(id);
  if (!template) {
    throw new CanvasStoreError(
      'canvas_template_not_found',
      `unknown canvas template: ${id || '(empty)'}`,
      404,
    );
  }
  return template;
}

/**
 * Materialise a template into a normalized Document (not yet persisted).
 * All node/edge ids are freshly generated.
 */
export function buildDocumentFromTemplate(templateId, {
  title,
  now = new Date().toISOString(),
} = {}) {
  const template = getCanvasTemplate(templateId);
  const idMap = new Map();
  const nodes = template.nodes.map((node) => {
    const nextId = `${node.type}-${crypto.randomUUID()}`;
    idMap.set(node.id, nextId);
    return normalizeCanvasNode({
      ...node,
      id: nextId,
      data: { ...node.data },
      position: { ...node.position },
    });
  });
  const edges = template.edges.map((edge) => normalizeCanvasEdge({
    id: `edge-${crypto.randomUUID()}`,
    source: idMap.get(edge.source),
    target: idMap.get(edge.target),
    relation: edge.relation,
  }));

  const canvasId = `canvas-${crypto.randomUUID()}`;
  const finalTitle = String(title || template.default_title || template.title).trim().slice(0, 240)
    || template.default_title;

  return normalizeCanvasDocument({
    ...createCanvasDocument(canvasId, finalTitle, now),
    nodes,
    edges,
    revision: 0,
  });
}
