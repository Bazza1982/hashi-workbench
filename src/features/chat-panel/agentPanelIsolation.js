// Render isolation inputs for the chat panel.
//
// A background conversation commit replaces the top-level stateMap, so App and
// ChatMode re-render and hand every AgentPanel a fresh props object even when
// nothing this panel shows has changed. During a native IME composition those
// renders are logged as `composer_render` and can interrupt the input session.
//
// The panel therefore re-renders only when one of its *inputs* changed. Handler
// props — including the callbacks nested in a plain-object prop such as
// `liveCall.openEntry` or `historyNavigation.onNext` — become stable
// dispatchers that always call the newest committed closure, so only data props
// are compared here: identical references pass straight through, and two plain
// values whose content is the same keep the previous identity.

// Deep enough for the panel's data props (state slice, agent, session, ui,
// catalogue entries); anything deeper is treated as changed.
const MAX_DEPTH = 6;

// Only plain records and arrays compare by content. Anything else — a Date, Map,
// Set, RegExp, class instance or React element — is a single value: two of them
// are equal only when they are the very same object, so a fresh one always
// re-renders the panel. Functions are never equal to each other either; the
// boundary replaces them with stable dispatchers before this comparison runs.
function isPlainObject(value) {
  if (!value || typeof value !== 'object' || value.$$typeof) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function samePanelValue(previous, next, depth = 0) {
  if (Object.is(previous, next)) return true;
  if (depth >= MAX_DEPTH) return false;
  const arrays = Array.isArray(previous) && Array.isArray(next);
  const plains = isPlainObject(previous) && isPlainObject(next);
  if (!arrays && !plains) return false;
  const previousKeys = Object.keys(previous);
  const nextKeys = Object.keys(next);
  if (previousKeys.length !== nextKeys.length) return false;
  return previousKeys.every(key => Object.hasOwn(next, key)
    && samePanelValue(previous[key], next[key], depth + 1));
}

/**
 * Props for the isolated panel: the previous value is kept whenever its content
 * did not change, so the identity comparison inside React sees the same inputs.
 */
export function retainPanelInputs(previous, next) {
  const retained = {};
  for (const [key, value] of Object.entries(next)) {
    const held = previous ? previous[key] : undefined;
    retained[key] = samePanelValue(held, value) ? held : value;
  }
  return retained;
}

function readPanelPath(source, path) {
  let value = source;
  for (const segment of path.split('.')) {
    if (value === null || value === undefined) return undefined;
    value = value[segment];
  }
  return value;
}

/**
 * One stable dispatcher per handler path. Its identity never changes, and it
 * always calls the newest committed closure, so memoising the panel never
 * freezes a stale handler — not even one that arrived inside a callback object.
 */
export function panelHandlerDispatchers(latest) {
  const dispatchers = new Map();
  return path => {
    let dispatcher = dispatchers.get(path);
    if (!dispatcher) {
      dispatcher = (...args) => readPanelPath(latest.current, path)?.(...args);
      dispatchers.set(path, dispatcher);
    }
    return dispatcher;
  };
}

function stabilizePanelValue(value, dispatch, path, depth) {
  if (typeof value === 'function') return dispatch(path);
  if (depth >= MAX_DEPTH || !value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    let copy = value;
    value.forEach((item, index) => {
      const next = stabilizePanelValue(item, dispatch, `${path}.${index}`, depth + 1);
      if (next === item) return;
      if (copy === value) copy = value.slice();
      copy[index] = next;
    });
    return copy;
  }
  if (!isPlainObject(value)) return value;
  let copy = value;
  for (const [key, item] of Object.entries(value)) {
    const next = stabilizePanelValue(item, dispatch, `${path}.${key}`, depth + 1);
    if (next === item) continue;
    if (copy === value) copy = { ...value };
    copy[key] = next;
  }
  return copy;
}

/**
 * Handler props for the boundary: top-level handlers and the callbacks inside a
 * plain-object prop are swapped for stable dispatchers. A prop without any
 * function inside keeps its own reference, so data props cost nothing here.
 */
export function stabilizePanelInputs(props, dispatch) {
  const inputs = {};
  for (const [key, value] of Object.entries(props)) {
    inputs[key] = stabilizePanelValue(value, dispatch, key, 0);
  }
  return inputs;
}
