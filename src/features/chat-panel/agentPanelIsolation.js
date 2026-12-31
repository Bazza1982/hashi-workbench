// Render isolation inputs for the chat panel.
//
// A background conversation commit replaces the top-level stateMap, so App and
// ChatMode re-render and hand every AgentPanel a fresh props object even when
// nothing this panel shows has changed. During a native IME composition those
// renders are logged as `composer_render` and can interrupt the input session.
//
// The panel therefore re-renders only when one of its *inputs* changed. Handler
// props are always re-bound to the newest closure by the boundary, so only data
// props are compared here: identical references pass straight through, and two
// values whose content is the same (plain numbers, strings, enums and nested
// data, with functions ignored) keep the previous identity.

// Deep enough for the panel's data props (state slice, agent, session, ui,
// catalogue entries); anything deeper is treated as changed.
const MAX_DEPTH = 6;

export function samePanelValue(previous, next, depth = 0) {
  if (Object.is(previous, next)) return true;
  if (typeof previous === 'function' && typeof next === 'function') return true;
  if (!previous || !next) return false;
  if (typeof previous !== 'object' || typeof next !== 'object') return false;
  if (Array.isArray(previous) !== Array.isArray(next)) return false;
  if (depth >= MAX_DEPTH) return false;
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

/**
 * One stable dispatcher per handler prop. Its identity never changes, and it
 * always calls the newest closure the parent rendered, so memoising the panel
 * never freezes a stale handler.
 */
export function panelHandlerDispatchers(latest) {
  const dispatchers = new Map();
  return key => {
    let dispatcher = dispatchers.get(key);
    if (!dispatcher) {
      dispatcher = (...args) => latest.current?.[key]?.(...args);
      dispatchers.set(key, dispatcher);
    }
    return dispatcher;
  };
}
