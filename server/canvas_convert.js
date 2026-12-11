/**
 * Intent Canvas Phase I4 — convert packages for downstream orchestration.
 * Canvas does NOT run Nagare/Superloop; it only emits handoff packages.
 */

import {
  CanvasStoreError,
  resolveDeliveryItems,
  serializeIntentBrief,
} from './canvas_store.js';
import { encodePortableCanvas } from './canvas_portable.js';

export const CONVERT_PACKAGE_SCHEMA = 'hashi_canvas_convert_v1';
export const CONVERT_PACKAGE_EXTENSION = '.hashi-convert.json';
export const CONVERT_PACKAGE_MIME = 'application/vnd.hashi.canvas-convert+json';

export const CONVERT_TARGETS = Object.freeze({
  nagare: Object.freeze({
    id: 'nagare',
    label: 'Nagare',
    suggested_command: '/nagare',
    operator_hint:
      'Import or paste this package into a Nagare-capable session. Review the intent brief, then run /nagare (or your project’s Nagare entry) to orchestrate — Canvas does not execute the run.',
  }),
  superloop: Object.freeze({
    id: 'superloop',
    label: 'Superloop',
    suggested_command: '/superloop',
    operator_hint:
      'Import or paste this package into a Superloop-capable session. Use the intent brief as the design surface, then start /superloop. Canvas does not start Superloop itself.',
  }),
  generic: Object.freeze({
    id: 'generic',
    label: 'Generic agent package',
    suggested_command: null,
    operator_hint:
      'Hand this package to any capable agent or orchestration tool. The intent_brief is the primary readable sketch; portable is the sanitized editable graph.',
  }),
});

export function normalizeConvertTarget(value) {
  const target = String(value || 'generic').trim().toLowerCase();
  if (!CONVERT_TARGETS[target]) {
    throw new CanvasStoreError(
      'canvas_convert_invalid_target',
      `convert target must be one of: ${Object.keys(CONVERT_TARGETS).join(', ')}`,
    );
  }
  return target;
}

export function convertFilename(title, canvasId, target, now = new Date()) {
  const safeTitle = String(title || 'canvas')
    .replace(/[^\p{L}\p{N}\-_]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'canvas';
  const safeId = String(canvasId || 'canvas').replace(/[^\w.-]+/g, '').slice(0, 24) || 'canvas';
  const day = now.toISOString().slice(0, 10);
  return `${safeTitle}-${safeId}-${target}-${day}${CONVERT_PACKAGE_EXTENSION}`;
}

/**
 * Project a document to a node-id subset for portable convert packages.
 * Edges kept only when both endpoints are in the subset.
 */
export function projectDocumentForPortable(document, nodeIds) {
  const allow = new Set((nodeIds || []).map((id) => String(id)));
  const nodes = (document?.nodes || [])
    .filter((node) => allow.has(node.id))
    .map((node) => {
      if (!node.parentId || allow.has(node.parentId)) return node;
      const detached = { ...node };
      delete detached.parentId;
      return detached;
    });
  const edges = (document?.edges || []).filter(
    (edge) => allow.has(edge.source) && allow.has(edge.target),
  );
  return {
    ...document,
    nodes,
    edges,
  };
}

/**
 * Build a convert package (no side effects, no runtime execution).
 *
 * brief_scope and portable_scope are aligned by default:
 * - scope=selection → both brief and portable cover the same node set
 * - scope=whole → full canvas
 */
export function buildConvertPackage(document, {
  target: targetValue = 'generic',
  scope: scopeValue = 'whole',
  items,
  node_ids: nodeIds,
  localeHint,
  operatorNote = '',
  exportedAt = new Date().toISOString(),
  includePortable = true,
  /** @deprecated use aligned scopes; kept for callers that force full portable */
  portableScope: portableScopeValue,
} = {}) {
  const target = normalizeConvertTarget(targetValue);
  const targetMeta = CONVERT_TARGETS[target];
  const resolved = resolveDeliveryItems(document, {
    scope: scopeValue,
    items,
    node_ids: nodeIds,
  });
  const briefScope = resolved.scope;
  const portableScope = portableScopeValue === 'whole' || portableScopeValue === 'selection'
    ? portableScopeValue
    : briefScope;

  const brief = serializeIntentBrief(document, resolved.items, {
    scope: briefScope,
    generatedAt: exportedAt,
    maximumCharacters: 120_000,
  });

  const note = String(operatorNote || '').trim().slice(0, 4000);
  let portable = null;
  if (includePortable) {
    const portableSource = portableScope === 'selection'
      ? projectDocumentForPortable(
        document,
        resolved.items.map((item) => item.node_id),
      )
      : document;
    portable = encodePortableCanvas(portableSource, {
      exportedAt,
      localeHint,
      tags: [
        'convert',
        target,
        `brief_scope:${briefScope}`,
        `portable_scope:${portableScope}`,
      ],
    });
  }

  const packageBody = {
    schema: CONVERT_PACKAGE_SCHEMA,
    schema_version: 1,
    target,
    exported_at: String(exportedAt).slice(0, 80),
    canvas: {
      id: document?.id || 'unknown',
      title: document?.title || 'Canvas',
      // intentionally no revision — convert is not a runtime resume
    },
    manifest: {
      product: 'hashi-workbench',
      purpose: 'intent_handoff_for_downstream_orchestration',
      executes_in_canvas: false,
      target_label: targetMeta.label,
      suggested_command: targetMeta.suggested_command,
      operator_hint: targetMeta.operator_hint,
      scope: briefScope,
      brief_scope: briefScope,
      portable_scope: includePortable ? portableScope : null,
      node_count: resolved.items.length,
      portable_node_count: portable ? portable.nodes.length : 0,
      brief_characters: brief.characters,
      brief_degraded: brief.degraded,
      hygiene_count: brief.hygiene.length,
      includes_portable: Boolean(portable),
      operator_note: note || undefined,
    },
    intent_brief: brief.text,
    portable: portable || undefined,
  };

  // Strip undefined optional fields for stable JSON.
  if (!packageBody.manifest.operator_note) delete packageBody.manifest.operator_note;
  if (packageBody.manifest.portable_scope === null) delete packageBody.manifest.portable_scope;
  if (!packageBody.portable) delete packageBody.portable;

  return {
    package: packageBody,
    target,
    scope: briefScope,
    portable_scope: portableScope,
    filename: convertFilename(document?.title, document?.id, target),
    content_type: CONVERT_PACKAGE_MIME,
    node_count: resolved.items.length,
    brief_characters: brief.characters,
    hygiene_count: brief.hygiene.length,
  };
}

export function serializeConvertPackage(packageBody, { pretty = true } = {}) {
  return `${JSON.stringify(packageBody, null, pretty ? 2 : 0)}\n`;
}

/** Human-readable brief-only extract for clipboard handoff. */
export function formatConvertClipboardText(packageBody) {
  const manifest = packageBody?.manifest || {};
  const lines = [
    `# HASHI Canvas Convert — ${manifest.target_label || packageBody?.target || 'generic'}`,
    '',
    `Canvas: ${packageBody?.canvas?.title || 'Canvas'} (${packageBody?.canvas?.id || 'unknown'})`,
    `Brief scope: ${manifest.brief_scope || manifest.scope || 'whole'} · brief nodes: ${manifest.node_count ?? '?'}`,
    `Portable scope: ${manifest.portable_scope || 'n/a'} · portable nodes: ${manifest.portable_node_count ?? 0}`,
    `Executes in Canvas: no`,
  ];
  if (manifest.suggested_command) {
    lines.push(`Suggested command: ${manifest.suggested_command}`);
  }
  if (manifest.operator_hint) {
    lines.push('', manifest.operator_hint);
  }
  if (manifest.operator_note) {
    lines.push('', `Operator note: ${manifest.operator_note}`);
  }
  lines.push('', '--- intent_brief ---', '', packageBody?.intent_brief || '');
  return lines.join('\n');
}
