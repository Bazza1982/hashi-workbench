// Where Blackboard mode is told to open, and how a `/blackboard/...` anchor
// anywhere in the app (chat message, markdown link) gets routed in-app instead
// of opening a new tab. A tiny external store keeps the chat/canvas code free of
// any Blackboard import — they only emit links.

import { blackboardTargetFromHref, parseBlackboardPath } from './blackboardPolicy.js';

const listeners = new Set();
let current = null;

export function currentBlackboardEntry() {
  return current;
}

export function requestBlackboardNavigation(target) {
  const entry = typeof target === 'string' ? blackboardTargetFromHref(target) : target;
  if (!entry || !entry.instance || !entry.blackboardId) return false;
  current = { instance: entry.instance, blackboardId: entry.blackboardId };
  for (const listener of [...listeners]) {
    try {
      listener(current);
    } catch {
      /* one bad subscriber must not stop the others */
    }
  }
  return true;
}

export function clearBlackboardEntry() {
  current = null;
}

export function subscribeBlackboardNavigation(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function readBlackboardEntryFromLocation(pathname) {
  return parseBlackboardPath(pathname);
}

/**
 * Intercept ordinary clicks on in-app Blackboard links during the capture
 * phase: no changed markup, no per-message props, works for markdown anchors
 * and autolinked text alike. Modified clicks (new tab, download) pass through.
 */
/**
 * Choosing another top-level mode leaves the Blackboard — including a board
 * that was opened straight from a `/blackboard/<instance>/<id>` deep link.
 */
export function layoutLeavesBlackboard(entry, nextLayout) {
  return Boolean(entry) && nextLayout !== 'blackboard';
}

/**
 * The one rule every top-level switch goes through: choosing another mode
 * leaves an open Blackboard, entry and URL alike, however it was opened.
 */
export function applyLayoutSwitch({ entry, exit, setLayout, next }) {
  if (layoutLeavesBlackboard(entry, next)) exit();
  setLayout(next);
}

export function installBlackboardLinkInterception(doc = globalThis.document) {
  if (!doc || typeof doc.addEventListener !== 'function') return () => {};
  const onClick = (event) => {
    if (!event || event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const node = event.target;
    const anchor = node && typeof node.closest === 'function' ? node.closest('a[href]') : null;
    if (!anchor) return;
    const entry = blackboardTargetFromHref(anchor.getAttribute('href') || '');
    if (!entry) return;
    event.preventDefault();
    requestBlackboardNavigation(entry);
  };
  doc.addEventListener('click', onClick, true);
  return () => doc.removeEventListener('click', onClick, true);
}
