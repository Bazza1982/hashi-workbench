import crypto from 'node:crypto';

export const CANVAS_HISTORY_LIMIT = 100;
export const CANVAS_HISTORY_BYTE_BUDGET = 6 * 1024 * 1024;

export function emptyCanvasHistory() {
  return { schema_version: 1, undo: [], redo: [], truncated: false };
}

function safeEntry(value, normalizeDocument) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  try {
    const type = String(value.command_type || '').slice(0, 80);
    if (!type) return null;
    return {
      history_id: String(value.history_id || crypto.randomUUID()).slice(0, 160),
      command_type: type,
      at: String(value.at || '').slice(0, 80),
      document: normalizeDocument(value.document),
    };
  } catch {
    // Edit history is recoverable auxiliary state. One damaged entry must not
    // make the current Canvas unreadable.
    return null;
  }
}

export function normalizeCanvasHistory(value, normalizeDocument) {
  if (!value || Number(value.schema_version) !== 1) return emptyCanvasHistory();
  const normalizeEntries = (entries) => (Array.isArray(entries) ? entries : [])
    .slice(-CANVAS_HISTORY_LIMIT)
    .map((entry) => safeEntry(entry, normalizeDocument))
    .filter(Boolean);
  return trimCanvasHistory({
    schema_version: 1,
    // F71: the persisted truncation marker must survive normalization.
    truncated: value.truncated === true,
    undo: normalizeEntries(value.undo),
    redo: normalizeEntries(value.redo),
  });
}

function historyBytes(history) {
  return Buffer.byteLength(JSON.stringify(history), 'utf8');
}

export function trimCanvasHistory(value) {
  const history = {
    schema_version: 1,
    undo: [...(value?.undo || [])],
    redo: [...(value?.redo || [])],
    // F71: a full-snapshot history can exceed its byte budget when the Canvas
    // document itself is large (8 MiB document vs a 6 MiB history budget).
    // Entries are evicted oldest-first, but the loss is recorded so clients
    // can surface it instead of silently losing undo.
    truncated: value?.truncated === true,
  };
  while (history.undo.length + history.redo.length > CANVAS_HISTORY_LIMIT) {
    if (history.undo.length) history.undo.shift();
    else history.redo.shift();
    history.truncated = true;
  }
  while (historyBytes(history) > CANVAS_HISTORY_BYTE_BUDGET) {
    if (history.undo.length) history.undo.shift();
    else if (history.redo.length) history.redo.shift();
    else break;
    history.truncated = true;
  }
  return history;
}

export function publicCanvasHistory(history) {
  const normalized = history || emptyCanvasHistory();
  const undo = normalized.undo || [];
  const redo = normalized.redo || [];
  return {
    schema_version: 1,
    undo_available: undo.length > 0,
    redo_available: redo.length > 0,
    undo_count: undo.length,
    redo_count: redo.length,
    undo_action: undo.at(-1)?.command_type || null,
    redo_action: redo.at(-1)?.command_type || null,
    maximum_steps: CANVAS_HISTORY_LIMIT,
    // F71: true when older snapshots were evicted for the byte budget.
    truncated: normalized.truncated === true,
  };
}

export function recordCanvasHistory(history, document, commandType, at) {
  return trimCanvasHistory({
    schema_version: 1,
    truncated: history?.truncated === true,
    undo: [
      ...(history?.undo || []),
      {
        history_id: `canvas-history-${crypto.randomUUID()}`,
        command_type: String(commandType || 'canvas_edit').slice(0, 80),
        at: String(at || '').slice(0, 80),
        document,
      },
    ],
    redo: [],
  });
}

export function clearCanvasHistory() {
  return emptyCanvasHistory();
}

/**
 * Move one snapshot between stacks. The caller validates and re-revisions the
 * target document before persistence.
 */
export function stepCanvasHistory(history, direction, currentDocument, at) {
  const sourceKey = direction === 'redo' ? 'redo' : 'undo';
  const targetKey = direction === 'redo' ? 'undo' : 'redo';
  const source = [...(history?.[sourceKey] || [])];
  const entry = source.pop();
  if (!entry) return null;
  const target = [
    ...(history?.[targetKey] || []),
    {
      history_id: entry.history_id,
      command_type: entry.command_type,
      at: String(at || '').slice(0, 80),
      document: currentDocument,
    },
  ];
  return {
    entry,
    history: trimCanvasHistory({
      schema_version: 1,
      truncated: history?.truncated === true,
      [sourceKey]: source,
      [targetKey]: target,
    }),
  };
}
