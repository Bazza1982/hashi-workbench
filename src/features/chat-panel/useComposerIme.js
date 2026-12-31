import { useEffect, useMemo, useState } from 'react';
import { beginComposerDraftComposition } from './composerDraftSync.js';
import { recordComposerImeDiagnostic as diagnose, observeComposerImeDom } from './composerImeDiagnostics.js';

// iOS removes the pinyin syllable separators when the field loses focus
// ("zhi qi" becomes "zhiqi"). A value that is exactly the marked text with
// separators dropped is still that unfinished composition. Text that gained an
// apostrophe or a word space is a real confirmation ("I don't" out of "I dont")
// and must confirm even when blur follows the compositionend.
const MARKED_SEPARATOR_CHAR = /[\s'\u2019\u02bb\u02bc]/;
function markedWithSeparatorsDropped(value, marked) {
  if (typeof value !== 'string' || typeof marked !== 'string') return false;
  let i = 0;
  for (let j = 0; j < marked.length; j += 1) {
    if (i < value.length && value[i] === marked[j]) {
      i += 1;
      continue;
    }
    if (MARKED_SEPARATOR_CHAR.test(marked[j])) continue;
    return false;
  }
  return i === value.length;
}

// iOS raises the software keyboard asynchronously after focus. Layout writes in
// that window can abort the native input session before compositionstart ever
// fires, so the same deferral that protects an active composition also covers a
// short grace period right after focus.
export const COMPOSER_FOCUS_GRACE_MS = 400;

const documents = new WeakMap();
function documentState(doc) {
  if (!documents.has(doc)) {
    documents.set(doc, { active: new Set(), listeners: new Set(), graceUntil: 0, graceNode: null });
  }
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
  if (!node?.ownerDocument) return;
  const state = documentState(node.ownerDocument);
  state.graceUntil = Date.now() + COMPOSER_FOCUS_GRACE_MS;
  state.graceNode = node;
}
// A field that lost focus is no longer waiting for the keyboard: leaving the
// grace armed made a focus/blur pair (2ms apart) label the next out-of-focus
// field write as a keyboard-rise write. Only the field that owns the grace may
// end it, so a delayed blur from the previous field cannot disarm the field
// that just took focus.
export function clearComposerFocus(node) {
  if (!node?.ownerDocument) return;
  const state = documentState(node.ownerDocument);
  if (state.graceNode !== node) return;
  state.graceUntil = 0;
  state.graceNode = null;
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
      released: false, endInFlight: false, markedInput: null, endData: null,
      nativeInputTurn: null, finalInputObserved: false, blurredDuringEnd: false,
      confirmedText: '', readCommittedText: null, commit: null, timer: null, release: null,
      detachDom: null };
    const describe = node => describeState(current, node);
    const finish = (recover = false, unmount = false, confirmNative = true) => {
      if (!current.active && !current.unconfirmed) return;
      clearTimeout(current.timer);
      current.timer = null;
      const wasActive = current.active;
      current.active = false;
      current.ending = false;
      current.markedInput = null;
      current.endData = null;
      current.nativeInputTurn = null;
      current.finalInputObserved = false;
      current.blurredDuringEnd = false;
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
      if (current.ending) return;
      current.ending = true;
      clearTimeout(current.timer);
      // WebKit can send its final input after compositionend. Read the native
      // value after that event train, without assigning it or restoring a caret.
      current.timer = setTimeout(() => {
        const node = current.ref.current;
        const marked = current.markedInput;
        // Focus loss can end composition with the same data and value as the
        // last marked input. Keep both tentative until a final edit is observed.
        const sameMarked = node?.value === marked?.value
          || (current.blurredDuringEnd && markedWithSeparatorsDropped(node?.value, marked?.value));
        const stillMarked = marked && sameMarked
          && ((current.endData && marked.data !== current.endData)
            || (current.blurredDuringEnd && !current.finalInputObserved));
        finish(recover, false, Boolean(node && !node.readOnly && !stillMarked));
      }, 0);
    };
    const start = node => {
      current.ending = false;
      current.endData = null;
      current.finalInputObserved = false;
      // A marked update that arrives after the field lost focus belongs to the
      // composition we already released; re-arming the fence must not also
      // re-arm confirmation for it.
      if (node?.ownerDocument?.activeElement === node) {
        current.released = false;
        current.blurredDuringEnd = false;
      }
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
        current.detachDom?.();
        current.detachDom = null;
      }
      current.ref.current = node;
      current.released = false;
      if (node) {
        diagnose(node, 'textarea_mount');
        // 被动观察输入框属性与视口变化，只在组合/聚焦期间留痕。
        current.detachDom = observeComposerImeDom(node);
      }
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
        current.markedInput = { value: node.value, data: native?.data };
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
      if (current.active && native?.isComposing === false) {
        const pendingMarked = current.markedInput;
        // Dropping the pinyin separators is not a selection: the field still
        // holds the marked text, so it cannot confirm the composition.
        const separatorsOnly = Boolean(pendingMarked) && node.value !== pendingMarked.value
          && markedWithSeparatorsDropped(node.value, pendingMarked.value);
        if (!current.blurredDuringEnd && !separatorsOnly) current.finalInputObserved = true;
        settle(true);
      } else if (native) current.confirmEdit();
      return false;
    };
    current.start = event => {
      current.nativeInputTurn = null;
      start(event.currentTarget);
    };
    current.update = event => { start(event.currentTarget); diagnose(event.currentTarget, 'composition_update', 'observed', describe(event.currentTarget)); };
    current.end = event => {
      const node = event.currentTarget;
      const focused = Boolean(node?.ownerDocument && node.ownerDocument.activeElement === node);
      current.endInFlight = false;
      if (current.released && !focused) {
        // A standalone blur may cause WebKit to emit a late compositionend
        // for unselected Pinyin. That event cannot reopen confirmation.
        diagnose(node, 'composition_end_late', 'observed', describe(node));
        // A late update may have re-opened the fence; close it again without
        // confirming anything so ordinary edits start from the confirmed draft.
        if (current.active) finish(true, false, false);
        return;
      }
      if (!current.active && !current.unconfirmed) return;
      diagnose(node, 'composition_end', 'observed', describe(node));
      // A cancelled composition can end with empty data. Keep the confirmed
      // draft unless the final input was already observed before this end.
      if (node.readOnly || (!event.data && !current.ending)) {
        finish(true, false, false);
        return;
      }
      current.endData = event.data;
      current.finalInputObserved ||= current.nativeInputTurn !== null && !current.nativeInputTurn.separatorOnly;
      settle();
    };
    current.focus = event => {
      noteComposerFocus(event.currentTarget);
      diagnose(event.currentTarget, 'focus', 'observed', describe(event.currentTarget));
    };
    current.blur = event => {
      const node = event.currentTarget;
      diagnose(node, 'blur', 'observed', describe(node));
      // The field no longer holds the keyboard, so the rise grace ends here.
      clearComposerFocus(node);
      if (!current.active) return;
      // A final input or an end already in flight still owns this edit.
      // Let its settling task read the textarea even after Send moves focus.
      if (!node.readOnly && (current.ending || current.endInFlight)) {
        current.blurredDuringEnd = true;
        return;
      }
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
    const compositionCaptured = event => {
      if (event.target === guard.ref.current) guard.endInFlight = true;
    };
    const inputCaptured = event => {
      // Chromium delivers the final native input before compositionend, even
      // when the selected value is unchanged and React skips onChange.
      if (!guard.active || !event.isTrusted || event.target !== guard.ref.current) return;
      const marked = guard.markedInput;
      const value = event.target.value;
      // A commit such as "data base" -> "database" also lands on a subsequence
      // of the marked text, but its input event carries new composition data
      // while the field still has focus. Only a turn that repeats the marked
      // data, or lands after focus was lost, is a stripped separator.
      const focused = event.target.ownerDocument?.activeElement === event.target;
      const sameCompositionData = event.data == null || event.data === '' || event.data === marked?.data;
      const turn = {
        separatorOnly: Boolean(marked) && value !== marked.value
          && (sameCompositionData || !focused)
          && markedWithSeparatorsDropped(value, marked.value),
      };
      guard.nativeInputTurn = turn;
      setTimeout(() => {
        if (guard.nativeInputTurn === turn) guard.nativeInputTurn = null;
      }, 0);
    };
    const focusGesture = event => {
      // A tap outside or Tab can end the old composition before blur fires.
      if (event.target !== guard.ref.current || event.key === 'Tab') guard.nativeInputTurn = null;
    };
    doc?.addEventListener('visibilitychange', visibility);
    doc?.addEventListener('compositionend', compositionCaptured, true);
    doc?.addEventListener('input', inputCaptured, true);
    doc?.addEventListener('pointerdown', focusGesture, true);
    doc?.addEventListener('keydown', focusGesture, true);
    doc?.defaultView?.addEventListener('pagehide', pagehide);
    return () => {
      doc?.removeEventListener('visibilitychange', visibility);
      doc?.removeEventListener('compositionend', compositionCaptured, true);
      doc?.removeEventListener('input', inputCaptured, true);
      doc?.removeEventListener('pointerdown', focusGesture, true);
      doc?.removeEventListener('keydown', focusGesture, true);
      doc?.defaultView?.removeEventListener('pagehide', pagehide);
      guard.finish(true, true, false);
      guard.detachDom?.();
      guard.detachDom = null;
      clearTimeout(guard.timer);
    };
  }, [guard]);
  return { guard, epoch };
}
