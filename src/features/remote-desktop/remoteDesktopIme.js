import { desktopKey } from './remoteDesktopPolicy.js';

/**
 * How physical keys reach the remote desktop.
 *
 * `passthrough` (default) sends every key as a real key_down/key_up so the
 * remote machine's own keyboard layout and input method do the composing; the
 * candidate window appears inside the remote picture.
 *
 * `local` keeps the local input method alive with a hidden editable carrier and
 * sends only the text it commits. Keys pressed mid-composition are never
 * forwarded, so no partial pinyin can leak into the remote.
 */
export const IME_PASSTHROUGH = 'passthrough';
export const IME_LOCAL = 'local';

/** The mode actually in force. A locked target desktop has no input method to drive. */
export function resolveImeMode(stored, { blocked = false } = {}) {
  if (blocked) return IME_PASSTHROUGH;
  return stored === IME_LOCAL ? IME_LOCAL : IME_PASSTHROUGH;
}

/** True when a keystroke is a plain character, i.e. something a layout or IME turns into text. */
export function isCharacterKey(event) {
  if (!event) return false;
  if (typeof event.key !== 'string' || event.key.length !== 1) return false;
  return !event.ctrlKey && !event.altKey && !event.metaKey;
}

/**
 * Decide what one keydown/keyup should send.
 *
 * Returns `{ kind: 'key', code }` for a physical key the host can press,
 * `{ kind: 'text', text }` as a last resort for a character key whose code the
 * host cannot inject (exotic layouts), or `null` to send nothing.
 */
export function keyPlan(event, mode = IME_PASSTHROUGH) {
  if (!event || event.isComposing) return null; // the input method owns this keystroke
  if (mode === IME_LOCAL && isCharacterKey(event)) return null; // carrier sends committed text
  if (desktopKey(event.code)) return { kind: 'key', code: event.code };
  if (isCharacterKey(event)) return { kind: 'text', text: event.key };
  return null;
}

/** Text an input method actually committed. Empty selections are not text. */
export function committedText(data) {
  return typeof data === 'string' && data.length > 0 ? data : null;
}

/**
 * What one carrier `input` event should do with what it holds.
 *
 * Mid-composition events carry the preedit the input method is still building.
 * Emptying the carrier on one of those throws that composition away, and the
 * text the user finally commits never arrives. The preedit therefore stays in
 * the carrier until a commit or a cancel decides what it becomes.
 */
export function carrierInput(value, native, composing) {
  if (composing || native?.isComposing) return { send: null, clear: false };
  return { send: committedText(value), clear: true };
}
