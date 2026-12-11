/**
 * Command-governance Stage 4: read the backend's authoritative command catalog
 * and turn it into the model the two panels render.
 *
 * The rule this module exists to enforce is that Workbench never keeps a second
 * hard-coded command list. Every name, scope, category, dependency flag and
 * danger flag here comes from HASHI's `/api/commands/catalog`; this module only
 * validates it, isolates one panel's actions, and drops anything malformed.
 */

import { normalizeCommandTerm, rankAndSort, rankCommandMatch } from './commandMatchRanking.js';

export const COMMAND_CATALOG_CONTRACT = Object.freeze({ type: 'hashi.command-catalog', version: 1 });

/**
 * What the connected instance must guarantee before a panel may run anything.
 *
 * Publishing a catalog and enforcing the panel a command was declared for are
 * two different facts, and the catalog contract alone cannot tell them apart:
 * an instance can describe every scope perfectly and still execute a global
 * variant that an Agent panel declared. Only the instance that actually judges
 * the declared panel advertises this capability, so the panels open on that
 * evidence rather than on hope.
 */
export const COMMAND_PANEL_SCOPE_CAPABILITY = 'command_panel_scope';

export const CATALOG_PANELS = Object.freeze(['agent', 'global']);

const PANEL_SET = new Set(CATALOG_PANELS);
const NAME = /^[a-z0-9][a-z0-9_.:-]{0,63}$/u;
const ACTION_ID = /^[a-z0-9][a-z0-9_.:-]{0,63}$/u;
const AGENT_ID = /^[A-Za-z0-9._-]{1,160}$/u;
const AGENT_TARGET_PLACEHOLDER = '{agent}';

/**
 * Categories whose earliest actions are the ones a user reaches for first.
 * These are stable backend category ids, not command names, so the shortcut
 * row still follows the catalog rather than a second list here.
 */
const QUICK_CATEGORY_ORDER = Object.freeze([
  'models', 'session', 'execution', 'lifecycle', 'scheduling', 'workspace', 'input',
]);
const QUICK_LIMIT = 8;

function text(value, limit = 240) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function categoryLabels(value) {
  const labels = new Map();
  for (const entry of Array.isArray(value?.categories) ? value.categories : []) {
    const id = text(entry?.id, 64);
    if (!id) continue;
    labels.set(id, text(entry?.label, 120) || id);
  }
  return labels;
}

function normalizeCounts(value) {
  const counts = value?.counts && typeof value.counts === 'object' ? value.counts : {};
  const read = (key) => (Number.isSafeInteger(counts[key]) && counts[key] >= 0 ? counts[key] : null);
  return { agent: read('agent'), global: read('global'), both: read('both'), total: read('total') };
}

function normalizeAction(raw, { panel, agentId, commandName, commandDescription, danger }) {
  const actionId = text(raw?.action_id, 64);
  const template = text(raw?.command_template, 400);
  if (!actionId || !ACTION_ID.test(actionId)) return null;
  if (!template.startsWith('/')) return null;
  if (/[\u0000-\u001f]/u.test(template)) return null;
  let command = template.trim();
  if (command.includes(AGENT_TARGET_PLACEHOLDER)) {
    // A per-Agent action bound to "the Agent this panel shows". Without a valid
    // Agent the substitution would send a literal placeholder, so refuse it.
    if (panel !== 'agent' || !AGENT_ID.test(String(agentId || ''))) return null;
    command = command.split(AGENT_TARGET_PLACEHOLDER).join(agentId);
  }
  return {
    key: `${commandName}:${actionId}`,
    commandName,
    actionId,
    command,
    label: text(raw?.label, 200) || text(raw?.label_key, 120) || command,
    description: commandDescription,
    requiresInput: raw?.requires_input === true,
    danger: danger || raw?.danger_confirm === true,
  };
}

/**
 * Validate one catalog payload for one panel.
 *
 * Returns `{ ok: true, ... }` with only the actions that belong to that panel,
 * or `{ ok: false, reason }` where `reason` is `unsupported` (the instance
 * cannot answer this contract) or `invalid` (an answer that does not match it).
 */
export function normalizeCommandCatalog(value, { panel, agentId = '', locale = '' } = {}) {
  const selected = text(panel, 16).toLowerCase();
  if (!PANEL_SET.has(selected)) return { ok: false, reason: 'invalid', detail: 'panel' };
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, reason: 'invalid', detail: 'payload' };
  }
  if (value.ok === false) {
    return { ok: false, reason: 'unavailable', detail: text(value.error_code, 64) };
  }
  const contract = value.contract;
  if (!contract || contract.type !== COMMAND_CATALOG_CONTRACT.type
      || contract.version !== COMMAND_CATALOG_CONTRACT.version) {
    // An older instance answers with a different shape (or not at all); the
    // panel degrades instead of guessing a command list of its own.
    return { ok: false, reason: 'unsupported', detail: 'contract' };
  }
  const capabilities = Array.isArray(value.capabilities) ? value.capabilities : [];
  if (!capabilities.includes(COMMAND_PANEL_SCOPE_CAPABILITY)) {
    // A remote that publishes scopes but does not judge them would accept a
    // declaration it never checks. Offering an executable panel here would
    // promise a boundary that does not exist on that instance.
    return { ok: false, reason: 'unenforced', detail: COMMAND_PANEL_SCOPE_CAPABILITY };
  }
  if (!Array.isArray(value.commands)) {
    return { ok: false, reason: 'invalid', detail: 'commands' };
  }
  const labels = categoryLabels(value);
  const byCategory = new Map();
  const seen = new Set();
  let total = 0;
  for (const entry of value.commands) {
    const name = text(entry?.name, 64).toLowerCase();
    if (!name || !NAME.test(name) || seen.has(name)) continue;
    const scope = text(entry?.scope, 16).toLowerCase();
    const visible = entry?.panel_visible !== false;
    if (!visible) continue;
    // Scope isolation is judged on both facts the backend publishes: the row's
    // scope and the panel membership it computed for this command.
    const inPanel = entry?.panels?.[selected] === true;
    if (!inPanel) continue;
    if (selected === 'agent' && !(scope === 'agent' || scope === 'both')) continue;
    if (selected === 'global' && !(scope === 'global' || scope === 'both')) continue;
    const categoryId = text(entry?.panel_category, 64) || 'instance';
    const description = text(entry?.description, 400);
    const danger = entry?.danger_confirm === true;
    const actions = [];
    const rawActions = Array.isArray(entry?.actions?.[selected]) ? entry.actions[selected] : [];
    for (const raw of rawActions) {
      if (raw?.panel !== undefined && String(raw.panel) !== selected) continue;
      const action = normalizeAction(raw, {
        panel: selected, agentId, commandName: name, commandDescription: description, danger,
      });
      if (action) actions.push(action);
    }
    if (!actions.length) continue;
    seen.add(name);
    total += actions.length;
    if (!byCategory.has(categoryId)) byCategory.set(categoryId, []);
    byCategory.get(categoryId).push(...actions);
  }
  const order = [...labels.keys(), ...[...byCategory.keys()].filter((id) => !labels.has(id))];
  const categories = [];
  for (const id of order) {
    const actions = byCategory.get(id);
    if (!actions || !actions.length) continue;
    categories.push({ id, label: labels.get(id) || id, actions });
  }
  const quick = [];
  for (const id of QUICK_CATEGORY_ORDER) {
    const category = categories.find((item) => item.id === id);
    if (!category) continue;
    for (const action of category.actions) {
      if (quick.length >= QUICK_LIMIT) break;
      if (!quick.includes(action)) quick.push(action);
    }
  }
  return {
    ok: true,
    panel: selected,
    locale: text(value.locale, 24) || text(locale, 24),
    counts: normalizeCounts(value),
    categories,
    quick,
    total,
  };
}

/**
 * The single group a search renders. A search is one ranked list: name hits
 * first, description-only hits last. Keeping the backend's category sections
 * would put a description hit inside an earlier section above a name hit inside
 * a later one, which is exactly the ordering this panel must not show.
 */
export const COMMAND_MATCH_GROUP_ID = 'matches';

/**
 * The fields that actually name one action.
 *
 * The catalog name (`clone`, `move`) always counts. The localized label counts
 * only when it is a real label — when it fell back to the composed line, that
 * line is the argument carrier, not a name. Anything else (`/clone terry`, a
 * bound Agent id) is left to the fallback tier so a parameter can never
 * outrank a command whose own name matches.
 */
function nameFieldsOf(action) {
  const fields = [action.commandName];
  if (action.label && action.label !== action.command) fields.push(action.label);
  return fields;
}

/**
 * Filter a normalized model by a user's search term.
 *
 * With no term the model's categories are returned untouched, so the default
 * list keeps the backend order it has always had. With a term the matches are
 * ranked by {@link rankCommandMatch} — name hits before description hits, both
 * panels sharing the rule — and returned as one ordered group. Both panels call
 * this function, so a fragment produces the same order in each of them.
 */
export function filterCommandPanel(model, query) {
  if (!model || model.ok !== true) return [];
  const normalized = normalizeCommandTerm(query);
  if (!normalized.term) return model.categories;
  const entries = [];
  for (const category of model.categories) {
    const categoryLabel = String(category.label || '');
    for (const action of category.actions) entries.push({ action, categoryLabel });
  }
  const ranked = rankAndSort(entries, (entry) => rankCommandMatch({
    // What names a command is its catalog name and the label the panel shows.
    // The composed line is NOT a name: `/clone terry` carries a bound Agent id
    // in its tail, and ranking that tail as a name let `/clone terry` outrank
    // `/usecomputer` for the fragment `ter`. The line stays searchable, but a
    // hit that only lands on its arguments is a fallback hit.
    nameFields: nameFieldsOf(entry.action),
    detailFields: [entry.action.command, entry.action.description, entry.categoryLabel],
  }, normalized));
  return ranked.length
    ? [{ id: COMMAND_MATCH_GROUP_ID, label: '', actions: ranked.map((entry) => entry.action) }]
    : [];
}

/** Compose the exact command line one action runs, including typed input. */
export function commandActionLine(action, input = '') {
  if (!action || typeof action.command !== 'string' || !action.command.startsWith('/')) return null;
  const extra = String(input || '').trim();
  if (/[\u0000-\u001f]/u.test(extra)) return null;
  if (!extra) return action.requiresInput ? null : action.command;
  return `${action.command} ${extra}`;
}

/** The command name a dispatch needs, without arguments. */
export function commandNameOf(command) {
  const match = /^\s*\/([A-Za-z0-9_.:-]{1,64})/u.exec(String(command || ''));
  return match ? match[1].toLowerCase() : '';
}
