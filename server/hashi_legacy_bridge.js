import { HashiConnectionError } from './hashi_connections.js';

/**
 * The unscoped legacy bridge (`BRIDGE_U_API`).
 *
 * It is the fallback the per-operation reboot route has always allowed when the
 * request selects no connection, and it talks to the proxy directly rather than
 * through the gateway. A dropped socket therefore arrived as a bare transport
 * error, and the entry answered 500 with `hashi_connection_failed`: an internal
 * defect reported during exactly the restart window operators were watching.
 *
 * The gateway path already treats that case as "temporarily unavailable". This
 * one does too, and responses pass through untouched, so business 4xx stay
 * business 4xx instead of being rewritten into an outage.
 */
export async function legacyBridgeRequest({
  baseUrl, apiPath, options = {}, fetchImpl = fetch,
} = {}) {
  try {
    return await fetchImpl(`${baseUrl}${apiPath}`, options);
  } catch (error) {
    // A caller that cancelled its own request is reporting its own decision,
    // not an upstream failure, so it travels unchanged.
    if (options?.signal?.aborted) throw error;
    const code = String(error?.code || error?.cause?.code || '');
    const wrapped = new HashiConnectionError(
      'hashi_gateway_unreachable',
      'The HASHI Remote did not answer; it may be restarting or unreachable.',
      503,
    );
    wrapped.cause = error;
    if (/^[A-Z0-9_]{1,40}$/u.test(code)) wrapped.upstream_code = code;
    throw wrapped;
  }
}
