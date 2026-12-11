/**
 * Reading a reboot status from the Remote must not depend on the Remote being
 * healthy enough to answer in JSON.
 *
 * During a restart window the proxy in front of it answers with a plain-text or
 * empty body, and parsing that threw a SyntaxError nobody had caught: the route
 * turned an expected "not available yet" into an internal 500.
 */
export async function readRebootStatusBody(response) {
  let text = '';
  try {
    text = await response.text();
  } catch {
    return { readable: false, payload: null };
  }
  if (typeof text !== 'string' || !text.trim()) return { readable: false, payload: null };
  try {
    const payload = JSON.parse(text);
    // A reboot status is always an object; anything else is not an answer.
    return payload && typeof payload === 'object' && !Array.isArray(payload)
      ? { readable: true, payload }
      : { readable: false, payload: null };
  } catch {
    return { readable: false, payload: null };
  }
}

const UNAVAILABLE_MESSAGES = Object.freeze({
  unreadable: 'The HASHI Remote did not return a readable reboot status; it may be restarting.',
  upstream_unavailable: 'The HASHI Remote reported an upstream failure; it may be restarting.',
  query_timeout: 'The HASHI Remote did not answer the reboot status query in time; it may be restarting.',
});

/**
 * The controlled answer when the Remote could not be read at all.
 *
 * The reason names which of the three "not available yet" cases applied, so an
 * operator is not left guessing whether the Remote was gone, broken, or slow.
 */
export function rebootStatusUnavailableBody(reason = 'unreadable', extra = {}) {
  const typed = Object.hasOwn(UNAVAILABLE_MESSAGES, reason) ? reason : 'unreadable';
  return {
    ok: false,
    error_code: 'reboot_status_unavailable',
    reason: typed,
    error: UNAVAILABLE_MESSAGES[typed],
    ...extra,
  };
}

/**
 * One budget for one reboot status answer.
 *
 * The answer is not a single read. A completed cutover receipt is followed by a
 * health reading, and both belong to the same query: a receipt that arrived and
 * was then left waiting for a health body the Remote never finished sent the
 * caller past its configured deadline with no answer at all. One deadline
 * covers everything the entry does before it answers.
 */
export function startQueryBudget(timeoutMs = 30_000) {
  const controller = new AbortController();
  const budget = Math.max(1, Number(timeoutMs) || 30_000);
  const startedAt = Date.now();
  const timer = setTimeout(() => controller.abort(), budget);
  timer.unref?.();
  return {
    signal: controller.signal,
    remaining: () => Math.max(1, budget - (Date.now() - startedAt)),
    stop: () => clearTimeout(timer),
  };
}

/**
 * Read a JSON body inside an already-running budget.
 *
 * `response.json()` waits for the whole body, so a deadline that ends at the
 * response headers cannot bound it. Racing the read against the abort keeps the
 * caller on the deadline even when the transport ignores the signal; a body
 * that never finished is "not known", never an answer.
 */
export async function readJsonWithin(response, signal = null) {
  const read = (async () => {
    try {
      return await response.json();
    } catch {
      return null;
    }
  })();
  // The losing side of the race must not surface as an unhandled rejection.
  read.catch(() => {});
  if (!signal) return read;
  if (signal.aborted) return null;
  let onAbort = null;
  const aborted = new Promise((resolve) => {
    onAbort = () => resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([read, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Read one reboot status under a single deadline that covers the response
 * headers *and* the body.
 *
 * The gateway's own deadline ends when the headers arrive: a Remote that sent
 * headers and then stalled mid-body left the read hanging for as long as the
 * socket lived, so a restart window could freeze the caller with no answer at
 * all. The deadline is enforced as a race rather than by the abort alone, so a
 * transport that ignores the abort still cannot hold the caller.
 *
 * Outcome kinds:
 *   answer               a real answer (2xx, or a business 4xx) to pass through
 *   unreadable           a body that is not a reboot status
 *   upstream_unavailable the Remote answered 5xx: it is not serving yet
 *   query_timeout        no answer inside the deadline
 *   failed               the transport itself failed; the caller maps it
 */
export async function readRebootStatus(send, { timeoutMs = 30_000 } = {}) {
  if (typeof send !== 'function') throw new TypeError('readRebootStatus needs a send function.');
  const controller = new AbortController();
  const budget = Math.max(1, Number(timeoutMs) || 30_000);
  let timer = null;
  const expired = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ kind: 'timeout', status: null, payload: null, error: null });
    }, budget);
    timer.unref?.();
  });
  const work = (async () => {
    let response;
    try {
      response = await send(controller.signal);
    } catch (error) {
      if (controller.signal.aborted || String(error?.code || '') === 'hashi_gateway_timeout') {
        return { kind: 'timeout', status: null, payload: null, error };
      }
      return { kind: 'failed', status: null, payload: null, error };
    }
    const status = Number.isInteger(response?.status) ? response.status : 0;
    const { readable, payload } = await readRebootStatusBody(response);
    if (controller.signal.aborted) return { kind: 'timeout', status, payload: null, error: null };
    if (!readable) return { kind: 'unreadable', status, payload: null, error: null };
    if (status >= 500) return { kind: 'upstream_unavailable', status, payload, error: null };
    return { kind: 'answer', status, payload, error: null, ok: response.ok === true };
  })();
  // The losing side of the race may settle after the deadline; it must not
  // surface as an unhandled rejection.
  work.catch(() => {});
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}
