// Workbench-side visibility helpers for the server-authoritative /telegram command.
// The HASHI1 server (commit dae9c56f) handles POST /api/chat with text=/telegram
// or text=/telegram on|off and replies with ok/command/telegram_mirror/owner_id/
// revision; invalid arguments return ok:false plus usage. The Workbench frontend
// only recognises the command, offers a menu entry, and renders the mirror state.
// It never declares a delivery policy or parameter on the client.

const TELEGRAM_COMMAND_PATTERN = /^\/telegram(?:\s|$)/iu;

/** True when the text is the server-side /telegram chat command. */
export function isTelegramMirrorCommand(value) {
  return TELEGRAM_COMMAND_PATTERN.test(String(value || '').trim());
}

/** 'query' | 'on' | 'off' | 'invalid' | null (null when not a telegram command). */
export function telegramMirrorArgument(value) {
  const source = String(value || '').trim();
  if (!TELEGRAM_COMMAND_PATTERN.test(source)) return null;
  const argument = source.replace(/^\/telegram/iu, '').trim().toLowerCase();
  if (!argument) return 'query';
  return argument === 'on' || argument === 'off' ? argument : 'invalid';
}

/** 'on' | 'off' | null extracted from a /api/chat telegram delivery. */
export function telegramMirrorState(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const value = payload.telegram_mirror ?? payload.result?.telegram_mirror;
  if (value === true || value === 'on' || value === 1) return 'on';
  if (value === false || value === 'off' || value === 0) return 'off';
  return null;
}

/** Local catalogue entry; used only when the server catalogue lacks telegram. */
export function telegramMirrorLocalCommand(ui, mirrorState) {
  const status = mirrorState === 'on' ? ui.telegramMirrorStatusOn
    : mirrorState === 'off' ? ui.telegramMirrorStatusOff : '';
  return {
    name: 'telegram',
    usage: '/telegram on|off',
    description: status ? `${ui.telegramMirrorDescription} \u2014 ${status}` : ui.telegramMirrorDescription,
    enabled: true,
    local: true,
  };
}

export { mergeLocalCommandCatalogue } from './commandMenuPolicy.js';
