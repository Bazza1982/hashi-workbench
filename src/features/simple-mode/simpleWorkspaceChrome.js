/**
 * Decisions for the Simple Mode workspace chrome.
 *
 * A host page that frames the workspace already supplies navigation, so the
 * drawer toggle must not appear a second time inside it (the "double
 * hamburger" seen on a hosted Guest Workbench).
 */
export function workspaceShowsOwnNavigation(scope) {
  if (!scope) return true;
  if (!scope.self || !scope.top) return true;
  return scope.self === scope.top;
}

/** Layouts reachable from Simple Mode without the desktop-only header picker. */
export const SIMPLE_ENTRY_LAYOUTS = ['telegram', 'canvas', 'minato'];
