// A settings request that never answers must not freeze the panel. Every read,
// save and clear runs against a deadline, and the deadline is enforced even when
// a fetch implementation ignores the abort signal: the panel has to come back
// with "read failed, retry" instead of spinning for ever.
export const SETTINGS_READ_TIMEOUT_MS = 8000;
export const SETTINGS_WRITE_TIMEOUT_MS = 20000;
export const SETTINGS_TIMEOUT_CODE = 'settings_request_timeout';

/** Abort the socket when the platform can, so a well-behaved fetch stops too. */
export function requestSignal(ms) {
  try {
    return typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(ms) : undefined;
  } catch {
    return undefined;
  }
}

export async function withDeadline(run, ms, code = SETTINGS_TIMEOUT_CODE) {
  let timer = null;
  const guard = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error('The settings request did not answer in time.');
      error.code = code;
      reject(error);
    }, ms);
  });
  try {
    return await Promise.race([Promise.resolve().then(run), guard]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * True when the request failed before the server said anything: no answer at
 * all, a timeout, or a transport error. Such a write may or may not have
 * landed, so the caller must read the value back before reporting an outcome.
 */
export function hasUnknownWriteOutcome(error) {
  const code = String(error?.code || '');
  if (!code) return true;
  if (code === SETTINGS_TIMEOUT_CODE) return true;
  return ['AbortError', 'TimeoutError', 'TypeError'].includes(String(error?.name || ''));
}
