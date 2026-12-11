/**
 * Who may change Workbench-wide state that outlives one browser tab.
 *
 * The Agent group source and the one-shot group sync change state that every
 * page of this Workbench reads, and (for "HASHI groups") state the instance
 * shares with other Workbenches. A self-declared "local page" is not an
 * identity: a `netsh portproxy` relays a LAN caller to 127.0.0.1 with no
 * forwarding header, so Host, Origin and the socket address are things the
 * client writes about itself.
 *
 * One way to qualify, answered by the server rather than by the caller: a
 * verified identity from either entry Workbench publishes (the tunnel's Access
 * assertion, or a signed LAN operator session).
 *
 * Page provenance is deliberately *not* a way in. "This request came from a
 * page I served" answers the cross-site question, not the identity one, so it is
 * enough to flip the diagnostics switch (which only reads logs) and not enough
 * to change state every Workbench shares.
 *
 * Anything else is refused, and the refusal is rendered by the caller.
 */
import { classifyClientAddress } from './diag_logs.js';
import { unverifiedIdentity } from './trusted_entry_identity.js';

function firstHeader(request, name) {
  if (typeof request.get === 'function') return request.get(name);
  return request.headers?.[name];
}

function requestIsSecure(request) {
  if (request.socket?.encrypted === true) return true;
  return String(firstHeader(request, 'x-forwarded-proto') ?? '').split(',')[0].trim().toLowerCase() === 'https';
}

/**
 * Mirror of the diagnostics sign-in rule: only a direct (non-forwarded) HTTPS
 * caller on the LAN may present a signed operator session. A tunnel page is
 * identified by its Access assertion instead.
 */
function operatorLoginClient(request) {
  if (!requestIsSecure(request)) return '';
  const address = String(request.socket?.remoteAddress || '').replace(/^::ffff:/iu, '');
  return classifyClientAddress(address) === 'lan' ? address : '';
}

/**
 * Build the predicate `isInstanceOperator(request) => Promise<boolean>`.
 *
 * `trustedEntry` and `operatorSessions` are the same objects the rest of the
 * server is wired with, so every switch that changes machine-wide state answers
 * the same question the same way.
 */
export function createInstanceOperator({
  trustedEntry = null,
  operatorSessions = null,
} = {}) {
  const identify = async (request) => {
    const entry = trustedEntry
      ? await trustedEntry(request)
      : unverifiedIdentity('trusted_entry_identity_missing');
    if (entry?.verified === true) return entry;
    if (!operatorSessions?.configured) {
      return entry || unverifiedIdentity('trusted_entry_identity_not_configured');
    }
    if (!operatorLoginClient(request)) return unverifiedIdentity('trusted_entry_identity_missing');
    return operatorSessions.identify(request);
  };

  return async function isInstanceOperator(request) {
    try {
      const identity = await identify(request);
      return identity?.verified === true;
    } catch {
      return false;
    }
  };
}
