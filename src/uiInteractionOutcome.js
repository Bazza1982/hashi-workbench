import { emitDebugUiEvent, summarizeUiElement } from './uiObservability.js';

let installed = false;

function visible(selector) {
  const element = document.querySelector(selector);
  if (!element) return false;
  const style = globalThis.getComputedStyle?.(element);
  return !style || (style.display !== 'none' && style.visibility !== 'hidden');
}

function composerHints(target) {
  const element = target instanceof Element ? target : null;
  const composer = element?.closest?.('.composer, .chat-composer, .message-composer, form') || null;
  return {
    in_composer: Boolean(composer),
    command_picker_visible: visible('.command-picker'),
    command_menu_visible: visible('.command-menu'),
    send_disabled: Boolean(document.querySelector('button[type="submit"]:disabled, .send-btn:disabled, .chat-send-button:disabled')),
  };
}

export function installUiInteractionOutcomes() {
  if (installed || typeof window === 'undefined' || typeof document === 'undefined') return false;
  installed = true;

  window.addEventListener('keydown', (event) => {
    if (!['Enter', 'Escape', 'Tab'].includes(event.key)) return;
    let reasonHint = 'handler_allowed';
    if (event.isComposing || event.keyCode === 229) reasonHint = 'ime_composition';
    else if (visible('.command-picker')) reasonHint = 'command_picker_visible';
    else if (visible('.command-menu')) reasonHint = 'command_menu_visible';
    else if (event.defaultPrevented) reasonHint = 'prevented_by_handler';
    emitDebugUiEvent('interaction.keydown_outcome', {
      ...summarizeUiElement(event.target),
      key: event.key,
      default_prevented: event.defaultPrevented,
      reason_hint: reasonHint,
      ...composerHints(event.target),
    });
  }, false);

  window.addEventListener('submit', (event) => {
    emitDebugUiEvent('interaction.form_submit_outcome', {
      ...summarizeUiElement(event.target),
      default_prevented: event.defaultPrevented,
      ...composerHints(event.target),
    });
  }, false);

  window.addEventListener('drop', (event) => {
    emitDebugUiEvent('interaction.drop_outcome', {
      ...summarizeUiElement(event.target),
      default_prevented: event.defaultPrevented,
      file_count: Number(event.dataTransfer?.files?.length || 0),
      item_count: Number(event.dataTransfer?.items?.length || 0),
      ...composerHints(event.target),
    });
  }, false);

  return true;
}
