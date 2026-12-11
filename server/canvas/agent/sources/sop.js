import { sha256Json } from '../canonical_json.js';

function semanticKey(prefix, index, text) {
  const slug = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 100);
  return `${prefix}.${index + 1}.${slug || prefix}`.slice(0, 160);
}

function markdownItems(content) {
  const items = [];
  const diagnostics = [];
  let droppedItems = 0;
  let truncatedTitles = 0;
  let stage = 'Procedure';
  for (const line of String(content || '').split(/\r?\n/)) {
    const heading = line.match(/^#{1,4}\s+(.+?)\s*$/);
    if (heading) {
      stage = heading[1].slice(0, 160);
      continue;
    }
    const task = line.match(/^\s*(?:[-*+]\s*)?(?:\[[ xX]\]\s*)?(\d+[.)]\s*)?(.+?)\s*$/);
    // F110: cover the common Markdown list markers (-, *, +) and ordered lists.
    const looksActionable = /^\s*(?:[-*+]\s+|\d+[.)]\s+)/.test(line);
    if (!task || !looksActionable) continue;
    if (items.length >= 1000) {
      droppedItems += 1;
      continue;
    }
    const title = task[2].replace(/\s+/g, ' ').trim();
    if (!title) continue;
    if (title.length > 240) truncatedTitles += 1;
    items.push({
      key: semanticKey('step', items.length, title),
      kind: 'task',
      title: title.slice(0, 240),
      state: /\[[xX]\]/.test(line) ? 'done' : 'todo',
      stage,
    });
  }
  if (!items.length) {
    const body = String(content || '');
    items.push({
      key: 'sop.summary',
      kind: 'note',
      title: 'SOP',
      body: body.slice(0, 200_000),
      stage: 'Procedure',
    });
    // F110: the fallback body cap was silent as well.
    if (body.length > 200_000) {
      diagnostics.push({ code: 'SOP_BODY_TRUNCATED', count: body.length - 200_000 });
    }
  }
  // F110: silent caps made a large SOP look complete. Surface them.
  if (droppedItems) diagnostics.push({ code: 'SOP_ITEMS_TRUNCATED', count: droppedItems });
  if (truncatedTitles) diagnostics.push({ code: 'SOP_TITLES_TRUNCATED', count: truncatedTitles });
  return { items, diagnostics };
}

export function createSopSourceAdapter({ readSop } = {}) {
  if (typeof readSop !== 'function') {
    throw new TypeError('SOP source adapter requires readSop');
  }
  return {
    id: 'sop/v1',
    version: '1.0.0',
    systems: ['sop'],
    kinds: ['document'],
    canRead: () => true,
    readSnapshot: (source) => readSop(source.id),
    getRevision: (snapshot) => snapshot.revision || snapshot.updated_at || sha256Json(snapshot.content),
    getContentHash: (snapshot) => sha256Json(String(snapshot.content || '')),
    getDiagnostics: (snapshot) => markdownItems(snapshot.content).diagnostics,
    toAgentSpec(snapshot, { source }) {
      const { items } = markdownItems(snapshot.content);
      return {
        schema: 'hashi_canvas_agent_spec/v1',
        intent: {
          title: snapshot.title || snapshot.id || source.id,
          summary: 'SOP document snapshot for visual review and editing.',
          audience: 'procedure operators',
          tags: ['sop'],
        },
        source,
        layout: {
          strategy: 'layered',
          direction: 'left_to_right',
          grouping: 'stage',
          preserve_existing_positions: true,
        },
        items,
        relations: items.slice(1).map((item, index) => ({
          key: `sequence.${index + 1}`,
          from: item.key,
          to: items[index].key,
          relation: 'depends_on',
        })),
      };
    },
  };
}
