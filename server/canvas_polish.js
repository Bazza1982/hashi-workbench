/**
 * Intent Canvas Phase I3 — polish proposal parse / preview / apply helpers.
 * Modular: instruction template and proposal contract live here, not in a giant core.
 */

import {
  applyCanvasCommand,
  CanvasStoreError,
  resolveDeliveryItems,
} from './canvas_store.js';

export const POLISH_PROPOSAL_SCHEMA = 'hashi_canvas_polish_v1';

/**
 * Commands an agent may propose during polish.
 * Destructive bulk deletes are excluded — operators delete explicitly in the editor.
 */
export const POLISH_ALLOWED_COMMANDS = Object.freeze([
  'create_node',
  'update_node',
  'move_nodes',
  'reparent_nodes',
  'create_edge',
  'update_edge',
  'delete_edges',
  'rename_canvas',
  'set_viewport',
]);

const ALLOWED = new Set(POLISH_ALLOWED_COMMANDS);

/**
 * Fixed polish system instruction. Operator note is appended separately.
 * Agents must return structured JSON; natural language is a graceful fallback only.
 */
export function buildPolishInstruction({
  scope = 'whole',
  operatorNote = '',
} = {}) {
  const note = String(operatorNote || '').trim();
  const lines = [
    '[HASHI CANVAS POLISH REQUEST v1]',
    'You are polishing an Intent Canvas sketch for a capable operator.',
    'This is NOT a precise workflow program. Improve clarity, structure, titles, and relationships.',
    `Handoff scope: ${scope === 'selection' ? 'selection' : 'whole'}.`,
    'Do NOT invent secrets, API keys, or absolute local paths.',
    'Do NOT claim to have executed the workflow — only propose canvas edits.',
    '',
    'Return ONLY one JSON object (no markdown fences required, but allowed):',
    '{',
    `  "schema": "${POLISH_PROPOSAL_SCHEMA}",`,
    '  "summary": "one-line operator-facing summary",',
    '  "commands": [',
    '    { "type": "update_node", "payload": { "node_id": "...", "patch": { "data": { "title": "..." } } } }',
    '  ]',
    '}',
    '',
    'Allowed command types:',
    POLISH_ALLOWED_COMMANDS.join(', '),
    '',
    'Command payloads must use these exact Canvas API field names:',
    'create_node: { "node": { "id": "...", "type": "note|task|agent|result|approval|group|artefact", "position": { "x": 0, "y": 0 }, "data": {} } }',
    'update_node: { "node_id": "...", "patch": { "position": { "x": 0, "y": 0 }, "data": {} } }',
    'move_nodes: { "positions": [{ "id": "...", "position": { "x": 0, "y": 0 } }] }',
    'reparent_nodes: { "items": [{ "node_id": "...", "parent_id": "group-id-or-null", "position": { "x": 0, "y": 0 } }] }',
    'create_edge: { "edge": { "id": "...", "source": "node-id", "target": "node-id", "relation": "depends_on|related|derived_from|sent_to" } }',
    'update_edge: { "edge_id": "...", "relation": "depends_on|related|derived_from|sent_to" }',
    'delete_edges: { "edge_ids": ["..."] }',
    'rename_canvas: { "title": "..." }',
    'set_viewport: { "viewport": { "x": 0, "y": 0, "zoom": 1 } }',
    'Use node and edge IDs verbatim from the Intent Brief. In particular, create_edge does not accept from_node, to_node, or data aliases.',
    'Relation direction is semantic, not generic execution-flow shorthand:',
    '- depends_on: source is blocked by target. For Prepare then Review, use source=Review and target=Prepare.',
    '- derived_from: source is the derived Result or Artefact; target is the item that produced it.',
    '- sent_to: source content is sent to target.',
    '',
    'If you cannot safely emit commands, return instead:',
    '{',
    `  "schema": "${POLISH_PROPOSAL_SCHEMA}",`,
    '  "summary": "...",',
    '  "natural_language": "plain advice the operator can apply manually"',
    '}',
    '',
    'The Intent Brief follows. Read it and polish accordingly.',
    '[/HASHI CANVAS POLISH REQUEST v1]',
  ];
  if (note) {
    lines.splice(4, 0, `Operator note: ${note}`);
  }
  return lines.join('\n');
}

function stripCodeFences(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/iu);
  if (fenced) return fenced[1].trim();
  return raw;
}

function extractJsonObject(text) {
  const source = stripCodeFences(text);
  try {
    return JSON.parse(source);
  } catch {
    // fall through
  }
  const start = source.indexOf('{');
  const end = source.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(source.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  return null;
}

export function normalizePolishCommands(commandsValue) {
  if (!Array.isArray(commandsValue)) {
    throw new CanvasStoreError('canvas_polish_invalid', 'proposal.commands must be an array');
  }
  if (!commandsValue.length) {
    throw new CanvasStoreError('canvas_polish_invalid', 'proposal.commands must not be empty');
  }
  if (commandsValue.length > 200) {
    throw new CanvasStoreError('canvas_polish_invalid', 'proposal.commands exceeds limit', 413);
  }
  const commands = [];
  for (const raw of commandsValue) {
    if (!raw || typeof raw !== 'object') {
      throw new CanvasStoreError('canvas_polish_invalid', 'each command must be an object');
    }
    const type = String(raw.type || '').trim();
    if (!ALLOWED.has(type)) {
      throw new CanvasStoreError(
        'canvas_polish_command_denied',
        `command type not allowed in polish: ${type || '(empty)'}`,
      );
    }
    if (type === 'clear_canvas' || type === 'delete_nodes') {
      throw new CanvasStoreError(
        'canvas_polish_command_denied',
        `${type} is not allowed in polish`,
      );
    }
    const payload = raw.payload && typeof raw.payload === 'object' ? raw.payload : {};
    commands.push({ type, payload });
  }
  return commands;
}

/**
 * Parse agent reply into a polish proposal.
 * @returns {{
 *   kind: 'commands' | 'natural_language' | 'unparseable',
 *   summary: string,
 *   commands?: object[],
 *   natural_language?: string,
 *   raw_schema?: string,
 * }}
 */
export function parsePolishProposal(text) {
  const rawText = String(text || '').trim();
  if (!rawText) {
    return { kind: 'unparseable', summary: '', error_code: 'canvas_polish_empty' };
  }
  const parsed = extractJsonObject(rawText);
  if (!parsed || typeof parsed !== 'object') {
    // Entire reply is prose — treat as natural-language advice.
    if (rawText.length > 20 && !rawText.startsWith('{')) {
      return {
        kind: 'natural_language',
        summary: 'Natural-language polish advice',
        natural_language: rawText.slice(0, 40_000),
      };
    }
    return { kind: 'unparseable', summary: '', error_code: 'canvas_polish_unparseable' };
  }

  const schema = String(parsed.schema || '').trim();
  const summary = String(parsed.summary || '').trim().slice(0, 500);
  const natural = String(parsed.natural_language || parsed.advice || '').trim();

  if (Array.isArray(parsed.commands) && parsed.commands.length) {
    try {
      const commands = normalizePolishCommands(parsed.commands);
      return {
        kind: 'commands',
        summary: summary || `Polish proposal (${commands.length} commands)`,
        commands,
        raw_schema: schema || POLISH_PROPOSAL_SCHEMA,
      };
    } catch (error) {
      return {
        kind: 'unparseable',
        summary: summary || '',
        error_code: error?.code || 'canvas_polish_invalid',
        error: error?.message || 'invalid commands',
      };
    }
  }

  if (natural) {
    return {
      kind: 'natural_language',
      summary: summary || 'Natural-language polish advice',
      natural_language: natural.slice(0, 40_000),
      raw_schema: schema || POLISH_PROPOSAL_SCHEMA,
    };
  }

  return {
    kind: 'unparseable',
    summary: summary || '',
    error_code: 'canvas_polish_unparseable',
  };
}

export function summarizePolishDiff(before, after) {
  const beforeNodes = new Map((before?.nodes || []).map((node) => [node.id, node]));
  const afterNodes = new Map((after?.nodes || []).map((node) => [node.id, node]));
  const beforeEdges = new Map((before?.edges || []).map((edge) => [edge.id, edge]));
  const afterEdges = new Map((after?.edges || []).map((edge) => [edge.id, edge]));

  let nodesAdded = 0;
  let nodesRemoved = 0;
  let nodesUpdated = 0;
  for (const id of afterNodes.keys()) {
    if (!beforeNodes.has(id)) nodesAdded += 1;
    else if (JSON.stringify(beforeNodes.get(id)) !== JSON.stringify(afterNodes.get(id))) {
      nodesUpdated += 1;
    }
  }
  for (const id of beforeNodes.keys()) {
    if (!afterNodes.has(id)) nodesRemoved += 1;
  }

  let edgesAdded = 0;
  let edgesRemoved = 0;
  let edgesUpdated = 0;
  for (const id of afterEdges.keys()) {
    if (!beforeEdges.has(id)) edgesAdded += 1;
    else if (JSON.stringify(beforeEdges.get(id)) !== JSON.stringify(afterEdges.get(id))) {
      edgesUpdated += 1;
    }
  }
  for (const id of beforeEdges.keys()) {
    if (!afterEdges.has(id)) edgesRemoved += 1;
  }

  return {
    nodes_before: beforeNodes.size,
    nodes_after: afterNodes.size,
    edges_before: beforeEdges.size,
    edges_after: afterEdges.size,
    nodes_added: nodesAdded,
    nodes_removed: nodesRemoved,
    nodes_updated: nodesUpdated,
    edges_added: edgesAdded,
    edges_removed: edgesRemoved,
    edges_updated: edgesUpdated,
    title_changed: String(before?.title || '') !== String(after?.title || ''),
    title_after: after?.title || before?.title || '',
  };
}

/**
 * Dry-run polish commands against a document snapshot (does not persist).
 */
export function previewPolishCommands(document, commands) {
  const normalized = normalizePolishCommands(commands);
  let current = document;
  const steps = [];
  for (let index = 0; index < normalized.length; index += 1) {
    const command = normalized[index];
    try {
      if (command.type === 'delete_edges') {
        const edgeIds = Array.isArray(command.payload?.edge_ids)
          ? [...new Set(command.payload.edge_ids.map((id) => String(id || '').trim()).filter(Boolean))]
          : [];
        const existingEdgeIds = new Set((current?.edges || []).map((edge) => edge.id));
        const missingEdgeIds = edgeIds.filter((id) => !existingEdgeIds.has(id));
        if (!edgeIds.length || missingEdgeIds.length) {
          throw new CanvasStoreError(
            'canvas_polish_target_missing',
            'delete_edges must reference existing edge IDs from the Intent Brief',
            422,
            { edge_ids: missingEdgeIds.length ? missingEdgeIds : edgeIds },
          );
        }
      }
      const next = applyCanvasCommand(current, command);
      steps.push({
        index,
        ok: true,
        type: command.type,
        revision: next.revision,
      });
      current = next;
    } catch (error) {
      steps.push({
        index,
        ok: false,
        type: command.type,
        error_code: error?.code || 'canvas_polish_preview_failed',
        error: error?.message || 'preview failed',
      });
      return {
        ok: false,
        commands: normalized,
        steps,
        diff: null,
        error_code: error?.code || 'canvas_polish_preview_failed',
        error: error?.message || 'preview failed',
        failed_at: index,
      };
    }
  }
  return {
    ok: true,
    commands: normalized,
    steps,
    diff: summarizePolishDiff(document, current),
    document_preview: {
      revision: current.revision,
      title: current.title,
      node_count: current.nodes.length,
      edge_count: current.edges.length,
    },
  };
}

export function resolvePolishSelection(document, body = {}) {
  return resolveDeliveryItems(document, {
    scope: body.scope || 'whole',
    items: body.items,
    node_ids: body.node_ids,
  });
}
