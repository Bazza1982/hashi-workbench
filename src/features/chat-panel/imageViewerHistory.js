// Each viewer owns its own temporary history entry. Retained pinned panels can
// have more than one viewer open at once.
const active = [];
const retired = new Set();
let listeningWindow = null;
let counter = 0;
let historySession = null;
let currentPosition = null;

function position(state) {
  const value = state?.workbenchImageHistory;
  return value?.session === historySession && Number.isSafeInteger(value.position)
    ? value.position : null;
}

function withPosition(state, index) {
  return { ...(state && typeof state === 'object' ? state : {}),
    workbenchImageHistory: { session: historySession, position: index } };
}

function ensureCurrentPosition(windowObject) {
  const known = position(windowObject.history.state);
  if (known !== null) return known;
  const index = currentPosition ?? 0;
  windowObject.history.replaceState(withPosition(windowObject.history.state, index), '');
  return index;
}

// Route and search entries are distinct from viewer entries even when a
// pinned viewer remains open while the user interacts with the background.
export function writeWorkbenchHistoryEntry(windowObject, state, url, { replace = false } = {}) {
  const routeState = { ...state };
  delete routeState.workbenchImageViewer;
  let nextState = routeState;
  let nextPosition = null;
  if (listeningWindow === windowObject) {
    const index = ensureCurrentPosition(windowObject);
    nextPosition = replace ? index : index + 1;
    nextState = withPosition(routeState, nextPosition);
  }
  windowObject.history[replace ? 'replaceState' : 'pushState'](nextState, '', url);
  if (nextPosition !== null) currentPosition = nextPosition;
}

function marker(state) {
  return typeof state?.workbenchImageViewer === 'string' ? state.workbenchImageViewer : null;
}

function retire(token) {
  retired.add(token);
  // Closed entries can remain in forward history; keep the registry bounded.
  while (retired.size > 128) retired.delete(retired.values().next().value);
}

function onPopState(event) {
  const token = marker(event.state);
  const nextPosition = position(event.state);
  const previousPosition = currentPosition;
  currentPosition = nextPosition;
  if (token && retired.has(token)) {
    if (previousPosition !== null && nextPosition !== null && previousPosition !== nextPosition) {
      listeningWindow?.history.go(nextPosition > previousPosition ? 1 : -1);
      return;
    }
    // An entry created outside the tracked Workbench history has no reliable
    // direction. Leave it in place rather than sending the user the wrong way.
    const state = { ...event.state };
    delete state.workbenchImageViewer;
    listeningWindow?.history.replaceState(state, '');
  }
  const closed = active.filter(owner => nextPosition === null || owner.position > nextPosition);
  for (const owner of closed.reverse()) {
    active.splice(active.indexOf(owner), 1);
    retire(owner.token);
    owner.onBack();
  }
}

export function openImageViewerHistory(windowObject, onBack) {
  if (!windowObject?.history) return () => {};
  if (listeningWindow !== windowObject) {
    listeningWindow?.removeEventListener('popstate', onPopState);
    listeningWindow = windowObject;
    active.length = 0;
    retired.clear();
    historySession = 'image-history-' + Date.now().toString(36) + '-' + (++counter).toString(36);
    currentPosition = null;
    windowObject.addEventListener('popstate', onPopState);
  }
  const token = 'image-viewer-' + Date.now().toString(36) + '-' + (++counter).toString(36);
  const nextPosition = ensureCurrentPosition(windowObject) + 1;
  const state = withPosition(windowObject.history.state, nextPosition);
  windowObject.history.pushState({ ...state, workbenchImageViewer: token }, '');
  currentPosition = nextPosition;
  const owner = { token, onBack, position: nextPosition };
  active.push(owner);
  return () => {
    const index = active.indexOf(owner);
    if (index < 0) return;
    active.splice(index, 1);
    retire(token);
    if (marker(windowObject.history.state) === token) windowObject.history.back();
  };
}
