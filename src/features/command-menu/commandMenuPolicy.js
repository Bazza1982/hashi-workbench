const ID = /^[A-Za-z0-9_-]{16,96}$/;
export function commandMenuUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\u0000-\u001f]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
export function normalizeCommandMenu(value) {
  if (!value || ![1, 2].includes(value.version) || !ID.test(String(value.menu_id || ''))
      || !Number.isSafeInteger(value.revision) || value.revision < 1
      || !Number.isSafeInteger(value.expires_at) || !Array.isArray(value.rows)) return null;
  let count = 0;
  const rows = [];
  for (const row of value.rows) {
    if (!Array.isArray(row)) return null;
    const items = [];
    for (const button of row) {
      if (count >= 100) break;
      const text = String(button?.text || '').slice(0, 256);
      const id = ID.test(String(button?.button_id || '')) ? button.button_id : null;
      const url = commandMenuUrl(button?.url);
      const input = button?.text_input;
      const declaredMax = input && Number.isSafeInteger(input.max_length) && input.max_length > 0 ? input.max_length : null;
      const text_input = input && typeof input.label === 'string' ? {
        label: input.label.slice(0, 100),
        value: String(input.value || ''),
        max_length: declaredMax || 500,
      } : null;
      items.push({ text, button_id: id, url, text_input,
        disabled: button?.disabled !== false || !text || Boolean(id) === Boolean(url),
        reason: typeof button?.reason === 'string' ? button.reason.slice(0, 100) : null });
      count += 1;
    }
    if (items.length) rows.push(items);
    if (count >= 100) break;
  }
  return { version: value.version, menu_id: value.menu_id, revision: value.revision,
    expires_at: value.expires_at, closed: value.closed === true,
    connection_key: typeof value.connection_key === 'string' ? value.connection_key : '',
    rows: value.closed === true ? [] : rows };
}

/** Apply edits by stable identity, retaining original time and list position. */
export function mergeCommandMenuMessages(existing, incoming) {
  const result = [...existing];
  for (const message of incoming) {
    const index = message.messageRef ? result.findIndex((item) => item.messageRef === message.messageRef) : -1;
    if (index < 0) {
      if (!message.commandDeleted) result.push(message);
      continue;
    }
    const previous = result[index];
    if (previous.commandUI && message.commandUI
        && previous.commandUI.revision > message.commandUI.revision) continue;
    result[index] = { ...previous, ...message, timestamp: previous.timestamp || message.timestamp,
      ...(previous.timestamp ? { createdAt: previous.createdAt, timeKind: previous.timeKind, receivedAt: previous.receivedAt } : {}) };
  }
  return retainChatMessages(result);
}

/** Preserve the reading window but reflect edits/deletions of its menu cards. */
export function refreshReadingMenus(reading, live) {
  if (!reading) return live;
  const updates = new Map(live.filter((item) => item.commandUI).map((item) => [item.messageRef, item]));
  let changed = false;
  const refreshed = reading.map((item) => {
    const next = item.commandUI ? (updates.get(item.messageRef) || item) : item;
    if (next !== item) changed = true;
    return next;
  });
  return changed ? refreshed : reading;
}

export function slashMenuQuery(value) {
  const match = /^\/([A-Za-z0-9_-]*)$/.exec(String(value || ''));
  return match ? match[1].toLowerCase() : null;
}
/**
 * Filter the slash-command picker with the same ranking the command panels use:
 * name hits before description-only hits, catalog order kept inside a tier.
 * With no fragment the catalog order is returned untouched.
 */
export function filterCommandMenu(commands, query) {
  const normalized = normalizeCommandTerm(query);
  const usable = (Array.isArray(commands) ? commands : []).filter((command) => command
    && typeof command.name === 'string' && /^[a-z0-9_]{1,64}$/.test(command.name));
  if (!normalized.term) return usable;
  return rankAndSort(usable, (command) => rankCommandMatch({
    nameFields: [command.name],
    detailFields: [String(command.description || '')],
  }, normalized));
}

/** Project interface commands while retaining backend descriptions and denials. */
export function mergeLocalCommandCatalogue(commands, ...localCommands) {
  const list = Array.isArray(commands) ? commands : [];
  const names = new Set(list.map(command => String(command?.name || '').toLowerCase()));
  const additions = [];
  for (const command of localCommands) {
    const name = String(command?.name || '').toLowerCase();
    if (!/^[a-z0-9_]{1,64}$/.test(name) || names.has(name)) continue;
    names.add(name); additions.push(command);
  }
  return additions.length ? [...list, ...additions] : list;
}

/** A slash line that carries an attachment is ordinary chat (it goes out with
 *  its files), so the command picker must neither open for it nor take the
 *  Enter key away from the send path. */
export function commandPickerVisibleFor(input, attachments = 0, {
  open = false, dismissed = '',
} = {}) {
  if (attachments > 0) return false;
  return open || (slashMenuQuery(input) !== null && dismissed !== input);
}

export function selectCommandText(input, name, attachments = 0) {
  if (typeof name !== 'string' || !/^[a-z0-9_]{1,64}$/.test(name)) return null;
  if (attachments || (String(input).trim() && slashMenuQuery(input) === null)) return null;
  return `/${name} `; // Insert only; selecting a command NEVER executes it.
}
import { retainChatMessages } from '../workbench-runtime/chatRetentionPolicy.js';
import { normalizeCommandTerm, rankAndSort, rankCommandMatch } from './commandMatchRanking.js';
