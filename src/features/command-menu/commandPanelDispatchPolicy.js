/**
 * Command-governance Stage 4: dispatch and receipt policy for the two panels.
 *
 * Both panels submit through the same audited command path. Two things still
 * need to be decided here, and both are pure decisions worth testing without a
 * browser:
 *
 * * which Agent carries an instance command — chosen from the Agents that are
 *   actually able to run it, using the catalogue the backend publishes, never a
 *   second list of command names kept here;
 * * what the global panel shows back — the instance-wide panel has no chat of
 *   its own, so the receipt has to be rendered where the user pressed the
 *   button.
 */

import { isAgentActive, orderSystemRestartAgents } from '../workbench-runtime/runtimePolicy.js';
import { normalizeCommandMessages } from '../chat-panel/messagePolicy.js';

/** The scope a panel declares to the backend with every command it sends. */
export const PANEL_SCOPE = Object.freeze({ agent: 'agent', global: 'global' });

function entryName(entry) {
  return String(typeof entry === 'string'
    ? entry : entry?.name ?? entry?.command ?? entry?.id ?? '')
    .trim().replace(/^\/+/u, '').split(/\s+/u)[0].toLowerCase();
}

/**
 * Keep only the commands the instance's policy still allows for one Agent.
 *
 * `available` is HASHI's own policy-evaluated answer for that Agent, which is a
 * different fact from the handler registry the chat menu uses: an Agent
 * registers a command its policy may then refuse. Choosing such an Agent to
 * carry an instance command looks like a working panel and ends in a refusal,
 * so the registry list is narrowed before it is used to pick a carrier.
 *
 * A null or absent list means the instance said nothing authoritative, and the
 * registry list stands unchanged rather than every Agent appearing to refuse.
 */
export function policyEligibleCatalogue(commands, available) {
  const list = Array.isArray(commands) ? commands : [];
  if (!Array.isArray(available)) return list;
  const allowed = new Set(available.map((value) => entryName(value)).filter(Boolean));
  return list.filter((entry) => allowed.has(entryName(entry)));
}

/**
 * Order the Agents that may carry `command`, best first.
 *
 * `catalogues` is a map of Agent id → the same command catalogue the chat view
 * loads, so an Agent that does not offer the command is never asked to run it.
 * `availability` is HASHI's policy-evaluated list per Agent, which narrows that
 * catalogue further. The result is empty when nothing can run it — the caller
 * reports that instead of guessing a carrier.
 */
export function commandDispatchOrder(agents, catalogues, command, {
  activeId = '', selectedIds = [], availability = null,
} = {}) {
  const name = String(command || '').trim().replace(/^\/+/u, '').split(/\s+/u)[0].toLowerCase();
  if (!name) return [];
  const eligible = (Array.isArray(agents) ? agents : []).filter((agent) => {
    if (!agent || !isAgentActive(agent)) return false;
    const catalogue = policyEligibleCatalogue(catalogues?.[agent.id], availability?.[agent.id]);
    return catalogue.some((entry) => entryName(entry) === name && entry?.enabled !== false);
  });
  return orderSystemRestartAgents(eligible, {
    activeId: activeId || '', selectedIds: Array.isArray(selectedIds) ? selectedIds : [],
  });
}

/**
 * The text lines to show for one instance command, in the panel that ran it.
 *
 * Chat receipts are bounded: this is a summary of what the command answered,
 * not a transcript, so a chatty answer cannot push the panel buttons off
 * screen.
 */
export function commandReceiptLines(result, { limit = 6, maxChars = 400 } = {}) {
  const raw = result?.messages ?? result?.result?.messages ?? [];
  const lines = [];
  for (const message of normalizeCommandMessages(Array.isArray(raw) ? raw : [])) {
    const text = String(message.plainContent || '').trim();
    if (!text) continue;
    lines.push(text.length > maxChars ? `${text.slice(0, maxChars)}…` : text);
    if (lines.length >= limit) break;
  }
  return lines;
}

/** Panel-boundary refusals the backend may return for a declared scope. */
const PANEL_REFUSAL_TEXT = Object.freeze({
  command_not_in_panel: 'commandPanelNotInPanel',
  action_requires_global_panel: 'commandPanelRequiresGlobal',
  action_requires_agent_panel: 'commandPanelRequiresAgent',
  action_target_must_be_current_agent: 'commandPanelTargetLocked',
  command_panel_scope_invalid: 'commandPanelScopeInvalid',
  // The instance answered and refused the caller. That is not "the command
  // failed" for an unknown reason: one credential is missing, and the panel can
  // say which one and where to put it.
  command_admin_auth_required: 'commandPanelAdminTokenRequired',
  command_admin_token_transport_refused: 'commandPanelAdminTokenTransportRefused',
  command_remote_auth_required: 'commandPanelRemoteAuthRequired',
  command_menu_auth_rejected: 'commandPanelUpstreamRefused',
});

/** The reason to show for one failed command, as a key into the panel text. */
export function commandPanelFailureText(code) {
  return PANEL_REFUSAL_TEXT[String(code || '')] || '';
}
