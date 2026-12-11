import { useEffect, useMemo, useState } from 'react';
import { beginComposerDraftComposition } from './composerDraftSync.js';
import { recordComposerImeDiagnostic as diagnose } from './composerImeDiagnostics.js';

// iOS raises the software keyboard asynchronously after focus. Layout writes in
// that window can abort the native input session before compositionstart ever
// fires, so the same deferral that protects an active composition also covers a
// short grace period right after focus.
export const COMPOSER_FOCUS_GRACE_MS = 400;

const documents = new WeakMap();
function documentState(doc) {
  if (!documents.has(doc)) documents.set(doc, { active: new Set(), listeners: new Set(), graceUntil: 0 });
  return documents.get(doc);
}
export function hasComposerComposition(root) {
  if (!root?.ownerDocument) return false;
  return [...documentState(root.ownerDocument).active].some(node => node === root || root.contains(node));
}
export function composerFocusGraceRemaining(root, now = Date.now()) {
  if (!root?.ownerDocument) return 0;
  return Math.max(0, documentState(root.ownerDocument).graceUntil - now);
}
/**
 * True while writing layout, scroll or field values could disturb the native
 * input session: during composition, or while the keyboard is still rising.
 */
export function isComposerInputProtected(root) {
  return hasComposerComposition(root) || composerFocusGraceRemaining(root) > 0;
}
/**
 * Existing composition/focus state for diagnostic call sites that only hold a
 * container or a textarea, so their events carry the same bounded fields as the
 * composer's own events. Numbers and enums only.
 */
export function composerInputState(node) {
  if (!node?.ownerDocument) return {};
  const composing = hasComposerComposition(node);
  const grace = composerFocusGraceRemaining(node);
  return {
    composing,
    field_state: composing ? 'composing' : grace > 0 ? 'focus_grace' : 'idle',
  };
}
export function noteComposerFocus(node) {
  if (node?.ownerDocument) documentState(node.ownerDocument).graceUntil = Date.now() + COMPOSER_FOCUS_GRACE_MS;
}
export function subscribeComposerSettled(doc, listener) {
  if (!doc) return () => {};
  const state = documentState(doc);
  state.listeners.add(listener);
  return () => state.listeners.delete(listener);
}

function describeState(current, node) {
  const doc = node?.ownerDocument;
  const grace = doc ? Math.max(0, documentState(doc).graceUntil - Date.now()) : 0;
  const value = typeof node?.value === 'string' ? node.value : '';
  return {
    composing: Boolean(current.active),
    field_state: current.active ? 'composing'
      : current.released ? 'released'
        : grace > 0 ? 'focus_grace' : 'idle',
    value_length: value.length,
    confirmed_length: typeof current.confirmedText === 'string' ? current.confirmedText.length : 0,
    selection_start: Number(node?.selectionStart) || 0,
    selection_end: Number(node?.selectionEnd) || 0,
  };
}

// The browser owns marked text. Only confirmed input reaches the draft journal.
export function useComposerIme(scope, key) {
  const [epoch, setEpoch] = useState(0);
  const guard = useMemo(() => {
    const current = { ref: { current: null }, active: false, ending: false, unconfirmed: false, suspended: false,
      released: false, endInFlight: false, blurDuringEnd: false,
      confirmedText: '', readCommittedText: null, commit: null, timer: null, release: null };
    const describe = node => describeState(current, node);
    const finish = (recover = false, unmount = false, confirmNative = true) => {
      if (!current.active && !current.unconfirmed) return;
      clearTimeout(current.timer);
      current.timer = null;
      const wasActive = current.active;
      current.active = false;
      current.ending = false;
      current.suspended = false;
      current.unconfirmed = !confirmNative;
      // `released` marks that we gave up an in-flight composition without
      // confirming it. A compositionend that arrives afterwards while the field
      // is unfocused is a consequence of that release, not a user selection.
      current.released = confirmNative ? false : (current.released || wasActive);
      // Release synchronously. A real commit is journaled in this same task;
      // visibility-only recovery lets replies read the last confirmed text.
      current.release?.();
      current.release = null;
      const node = current.ref.current;
      // The OS may also have changed the DOM while its input/end events were
      // lost. Mirror that native value without journaling a visibility event.
      current.commit?.(node, confirmNative);
      if (node) {
        const state = documentState(node.ownerDocument);
        state.active.delete(node);
        diagnose(node, recover ? 'composition_recover' : 'composition_end', 'settled', describe(node));
        for (const listener of state.listeners) listener();
      }
      if (!unmount) setEpoch(value => value + 1);
    };
    const settle = (recover = false) => {
      current.ending = true;
      clearTimeout(current.timer);
      // WebKit can send its final input after compositionend. Read the native
      // value after that event train, without assigning it or restoring a caret.
      current.timer = setTimeout(() => finish(recover), 0);
    };
    const start = node => {
      current.ending = false;
      current.blurDuringEnd = false;
      // A marked update that arrives after the field lost focus belongs to the
      // composition we already released; re-arming the fence must not also
      // re-arm confirmation for it.
      if (node?.ownerDocument?.activeElement === node) current.released = false;
      clearTimeout(current.timer);
      current.suspended = node.ownerDocument.visibilityState === 'hidden';
      if (current.active) return;
      if (!current.unconfirmed) current.confirmedText = current.readCommittedText?.() ?? node.value;
      current.unconfirmed = false;
      current.active = true;
      current.release = beginComposerDraftComposition(scope, key);
      documentState(node.ownerDocument).active.add(node);
      diagnose(node, 'composition_start', 'observed', describe(node));
    };
    current.describe = describe;
    current.attach = node => {
      if (node === current.ref.current) return;
      if (current.ref.current) {
        diagnose(current.ref.current, 'textarea_unmount');
        finish(true, true, false);
      }
      current.ref.current = node;
      current.released = false;
      if (node) diagnose(node, 'textarea_mount');
    };
    current.confirmEdit = () => {
      if (current.active || !current.unconfirmed) return;
      current.unconfirmed = false;
      current.released = false;
      current.ending = false;
      clearTimeout(current.timer);
      setEpoch(value => value + 1);
    };
    current.change = event => {
      const node = event.currentTarget || event.target;
      const native = event.nativeEvent;
      const focused = Boolean(node?.ownerDocument && node.ownerDocument.activeElement === node);
      // Some keyboards label a marked update correctly but clear isComposing.
      const marked = native?.inputType === 'insertCompositionText' && !current.ending;
      // Only record inputs around IME activity; ordinary typing stays out of the
      // ring so a 120-entry buffer still covers a whole Chinese input session.
      if (current.active || current.unconfirmed || native?.isComposing || marked) {
        diagnose(node, 'input_observed', 'observed', {
          ...describe(node),
          input_type: String(native?.inputType || ''),
        });
      }
      if (native?.isComposing || marked) {
        start(node);
        return false;
      }
      // Inputs that trail a composition we already released (the field lost
      // focus) still belong to that composition. Confirming or journaling them
      // would persist unselected Pinyin. A real new edit only happens once the
      // field has focus again, and candidate selection ends while focused.
      if (current.released && !focused) {
        // A late update may have re-armed the fence; close it without confirming.
        if (current.active) finish(true, false, false);
        return true;
      }
      if (current.active && native?.isComposing === false) settle(true); // recover a missing end after interruption
      else if (native) current.confirmEdit();
      return false;
    };
    current.start = event => start(event.currentTarget);
    current.update = event => { start(event.currentTarget); diagnose(event.currentTarget, 'composition_update'); };
    current.end = event => {
      const node = event.currentTarget;
      const focused = Boolean(node?.ownerDocument && node.ownerDocument.activeElement === node);
      const sameEventTrain = current.blurDuringEnd;
      current.blurDuringEnd = false;
      current.endInFlight = false;
      if (current.released && !focused && !sameEventTrain) {
        // WebKit emits compositionend as a consequence of losing focus. After we
        // released the field, confirming here would journal unselected Pinyin.
        // A blur raised *by this same compositionend* means the browser already
        // committed the text, so that case keeps its normal confirmation.
        diagnose(node, 'composition_end_late', 'observed', describe(node));
        // A late update may have re-opened the fence; close it again without
        // confirming anything so ordinary edits start from the confirmed draft.
        if (current.active) finish(true, false, false);
        return;
      }
      diagnose(node, 'composition_end', 'observed', describe(node));
      // Hiding a read-only editor can end composition without selecting a candidate.
      if (node.readOnly) finish(true, false, false);
      else settle();
    };
    current.focus = event => {
      current.blurDuringEnd = false;
      noteComposerFocus(event.currentTarget);
      diagnose(event.currentTarget, 'focus', 'observed', describe(event.currentTarget));
    };
    current.blur = event => {
      // Record whether this blur is part of a compositionend that is being
      // dispatched right now (browser commit) or a standalone focus loss.
      current.blurDuringEnd = current.endInFlight === true;
      current.endInFlight = false;
      diagnose(event.currentTarget, 'blur', 'observed', describe(event.currentTarget));
      if (!current.active) return;
      // Browsers can emit compositionend as a consequence of losing focus.
      // Cancel that pending commit and leave the last confirmed draft in place.
      finish(true, false, false);
    };
    current.finish = finish;
    return current;
  }, [scope, key]);
  useEffect(() => {
    const doc = guard.ref.current?.ownerDocument;
    const visibility = () => {
      // Carry the same bounded composition/focus fields as the composer events so
      // "composing while backgrounded" can be judged from this entry alone.
      diagnose(guard.ref.current, 'visibility', 'observed', guard.describe(guard.ref.current));
      if (doc.visibilityState === 'hidden' && guard.active) guard.suspended = true;
      if (doc.visibilityState === 'visible' && guard.suspended && !guard.ending) {
        // The OS may have dropped composition without an end/blur. Release its
        // old fence, but keep native marked text tentative until a real edit/end.
        // An observed end keeps its existing bounded final-input settling task.
        guard.finish(true, false, false);
      }
    };
    const pagehide = () => guard.finish(true, false, false);
    // Capture runs before any element-level listener, so a blur raised by this
    // very compositionend can be told apart from a standalone focus loss.
    const compositionCaptured = () => { guard.endInFlight = true; };
    doc?.addEventListener('visibilitychange', visibility);
    doc?.addEventListener('compositionend', compositionCaptured, true);
    doc?.defaultView?.addEventListener('pagehide', pagehide);
    return () => {
      doc?.removeEventListener('visibilitychange', visibility);
      doc?.removeEventListener('compositionend', compositionCaptured, true);
      doc?.defaultView?.removeEventListener('pagehide', pagehide);
      guard.finish(true, true, false);
      clearTimeout(guard.timer);
    };
  }, [guard]);
  return { guard, epoch };
}
