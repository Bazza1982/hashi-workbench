import { useEffect, useMemo } from 'react';
import { beginComposerDraftComposition } from './composerDraftSync.js';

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

const documents = new WeakMap();
function documentState(doc) {
  if (!documents.has(doc)) {
    documents.set(doc, { active: new Set(), listeners: new Set() });
  }
  return documents.get(doc);
}
export function hasComposerComposition(root) {
  if (!root?.ownerDocument) return false;
  return [...documentState(root.ownerDocument).active].some(node => node === root || root.contains(node));
}
export function isComposerInputProtected(root) {
  return hasComposerComposition(root);
}
export function subscribeComposerSettled(doc, listener) {
  if (!doc) return () => {};
  const state = documentState(doc);
  state.listeners.add(listener);
  return () => state.listeners.delete(listener);
}

// The browser owns marked text, caret, selection and focus.
// This guard only decides which native text is confirmed for draft/send use.
export function useComposerIme(scope, key) {
  const guard = useMemo(() => {
    const current = {
      ref: { current: null }, active: false, ending: false, unconfirmed: false, suspended: false,
      released: false, endInFlight: false, markedInput: null, endData: null,
      nativeInputTurn: null, finalInputObserved: false, blurredDuringEnd: false,
      confirmedText: '', readCommittedText: null, commit: null, timer: null, release: null,
    };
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
      current.release?.();
      current.release = null;
      const node = current.ref.current;
      current.commit?.(node, confirmNative);
      if (node) {
        const state = documentState(node.ownerDocument);
        state.active.delete(node);
        for (const listener of state.listeners) listener();
      }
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
    };
    current.attach = node => {
      if (node === current.ref.current) return;
      if (current.ref.current) finish(true, true, false);
      current.ref.current = node;
      current.released = false;
    };
    current.confirmEdit = () => {
      if (current.active || !current.unconfirmed) return;
      current.unconfirmed = false;
      current.released = false;
      current.ending = false;
      clearTimeout(current.timer);
    };
    current.change = event => {
      const node = event.currentTarget || event.target;
      const native = event.nativeEvent;
      const focused = Boolean(node?.ownerDocument && node.ownerDocument.activeElement === node);
      const marked = native?.inputType === 'insertCompositionText' && !current.ending;
      if (native?.isComposing || marked) {
        start(node);
        current.markedInput = { value: node.value, data: native?.data };
        return false;
      }
      if (current.released && !focused) {
        if (current.active) finish(true, false, false);
        return true;
      }
      if (current.active && native?.isComposing === false) {
        const pendingMarked = current.markedInput;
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
    current.update = event => { start(event.currentTarget); };
    current.end = event => {
      const node = event.currentTarget;
      const focused = Boolean(node?.ownerDocument && node.ownerDocument.activeElement === node);
      current.endInFlight = false;
      if (current.released && !focused) {
        if (current.active) finish(true, false, false);
        return;
      }
      if (!current.active && !current.unconfirmed) return;
      if (node.readOnly || (!event.data && !current.ending)) {
        finish(true, false, false);
        return;
      }
      current.endData = event.data;
      current.finalInputObserved ||= current.nativeInputTurn !== null && !current.nativeInputTurn.separatorOnly;
      settle();
    };
    current.blur = event => {
      const node = event.currentTarget;
      if (!current.active) return;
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
      if (doc.visibilityState === 'hidden' && guard.active) guard.suspended = true;
      if (doc.visibilityState === 'visible' && guard.suspended && !guard.ending) {
        guard.finish(true, false, false);
      }
    };
    const pagehide = () => guard.finish(true, false, false);
    const compositionCaptured = event => {
      if (event.target === guard.ref.current) guard.endInFlight = true;
    };
    const inputCaptured = event => {
      if (!guard.active || !event.isTrusted || event.target !== guard.ref.current) return;
      const marked = guard.markedInput;
      const value = event.target.value;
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
      clearTimeout(guard.timer);
    };
  }, [guard]);
  return { guard };
}
