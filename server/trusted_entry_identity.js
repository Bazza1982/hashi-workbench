/**
 * Verified operator identity for the remote diagnostics switch.
 *
 * Why this exists
 * ---------------
 * Workbench has exactly one login boundary: the protected ingress it is
 * published behind. A workspace tunnel sits behind Cloudflare Access, which
 * authenticates the operator and forwards the signed result to the origin as
 * `Cf-Access-Jwt-Assertion`. Nothing in the request address can stand in for
 * that identity: a Windows `netsh interface portproxy` relays a LAN caller to
 * 127.0.0.1 with no forwarding header, so the socket address, the Host header
 * and any self-declared "I am the local page" claim are all things the client
 * writes about itself.
 *
 * The diagnostics switch therefore asks this module who the operator is, and
 * accepts only a signature-verified answer:
 *
 *   - the assertion is verified against the team's published JWKS (RS256 only,
 *     so an `alg: none`/HS256 substitution cannot pass);
 *   - `aud` must contain the configured application audience, `iss` must be the
 *     configured team, and `exp`/`nbf` must hold against the server clock;
 *   - the identity is the token's `email`/`sub`.
 *
 * Anything else — no header, no configuration, an unverifiable token, a JWKS
 * that cannot be fetched — is `verified: false` with a reason. The caller keeps
 * the switch closed; it never falls back to an address-based guess.
 */
import crypto from 'node:crypto';

export const ACCESS_JWT_HEADER = 'cf-access-jwt-assertion';
export const ACCESS_TEAM_DOMAIN_ENV = 'WORKBENCH_ACCESS_TEAM_DOMAIN';
export const ACCESS_AUD_ENV = 'WORKBENCH_ACCESS_AUD';

const JWKS_PATH = '/cdn-cgi/access/certs';
const JWKS_TTL_MS = 10 * 60 * 1000;
const JWKS_TIMEOUT_MS = 5000;
const CLOCK_SKEW_SECONDS = 60;

/** An identity result every caller can render without guessing. */
export function unverifiedIdentity(reason) {
  return {
    verified: false,
    method: '',
    subject: '',
    email: '',
    reason: String(reason || 'trusted_entry_identity_missing'),
  };
}

/**
 * A verified operator identity.
 *
 * `method` names *which* trusted entry proved it: the Cloudflare Access
 * assertion (`cloudflare_access`) or the direct-LAN sign-in
 * (`operator_login`). Only the label differs — the switch treats both the same,
 * because both are a signature the server checked, not an address.
 */
export function verifiedIdentity({ subject = '', email = '', method = 'cloudflare_access' } = {}) {
  return {
    verified: true,
    method: String(method || 'cloudflare_access'),
    subject: String(subject || ''),
    email: String(email || ''),
    reason: '',
  };
}

function decodeSegment(value) {
  const raw = String(value || '');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeTeamDomain(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    return url.host.toLowerCase();
  } catch {
    return '';
  }
}

function audienceClaimMatches(claim, expected) {
  if (Array.isArray(claim)) return claim.some((entry) => String(entry) === expected);
  if (typeof claim === 'string') return claim === expected;
  return false;
}

/**
 * Verify Cloudflare Access assertions for one deployment.
 *
 * `fetchImpl` and `now` are injectable so tests can drive a real signature
 * check with a local key pair instead of reaching the network.
 */
export class AccessJwtVerifier {
  constructor({
    teamDomain = '',
    audience = '',
    fetchImpl = globalThis.fetch,
    now = () => Date.now(),
    jwksTtlMs = JWKS_TTL_MS,
  } = {}) {
    this.teamDomain = normalizeTeamDomain(teamDomain);
    this.audience = String(audience || '').trim();
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.jwksTtlMs = jwksTtlMs;
    this.keys = new Map();
    this.fetchedAt = 0;
    this.inflight = null;
  }

  get configured() {
    return Boolean(this.teamDomain && this.audience);
  }

  get issuer() {
    return this.teamDomain ? `https://${this.teamDomain}` : '';
  }

  async _loadKeys({ force = false } = {}) {
    const fresh = this.keys.size > 0 && (this.now() - this.fetchedAt) < this.jwksTtlMs;
    if (fresh && !force) return this.keys;
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      const response = await this.fetchImpl(`${this.issuer}${JWKS_PATH}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(JWKS_TIMEOUT_MS),
      });
      if (!response.ok) throw Object.assign(new Error('jwks_unavailable'), { code: 'jwks_unavailable' });
      const body = await response.json();
      const list = Array.isArray(body?.keys) ? body.keys : [];
      const next = new Map();
      for (const jwk of list) {
        if (!jwk || jwk.kty !== 'RSA' || typeof jwk.n !== 'string' || typeof jwk.e !== 'string') continue;
        try {
          next.set(String(jwk.kid || ''), crypto.createPublicKey({ key: jwk, format: 'jwk' }));
        } catch {
          // A key this runtime cannot parse is simply not usable.
        }
      }
      if (next.size === 0) throw Object.assign(new Error('jwks_empty'), { code: 'jwks_empty' });
      this.keys = next;
      this.fetchedAt = this.now();
      return next;
    })();
    try {
      return await this.inflight;
    } finally {
      this.inflight = null;
    }
  }

  /**
   * Resolve the operator identity carried by this request.
   *
   * Never throws: every failure is a reason the caller can show, and the switch
   * stays closed.
   */
  async identify(request) {
    if (!this.configured) return unverifiedIdentity('trusted_entry_identity_not_configured');
    const header = typeof request.get === 'function'
      ? request.get(ACCESS_JWT_HEADER)
      : request.headers?.[ACCESS_JWT_HEADER];
    const token = String(header ?? '').trim();
    if (!token) return unverifiedIdentity('trusted_entry_identity_missing');

    const segments = token.split('.');
    if (segments.length !== 3) return unverifiedIdentity('trusted_entry_identity_invalid');
    const headerJson = decodeSegment(segments[0]);
    const claims = decodeSegment(segments[1]);
    if (!headerJson || !claims) return unverifiedIdentity('trusted_entry_identity_invalid');
    // RS256 only: accepting the declared algorithm is how `alg: none` and
    // HS256-with-the-public-key forgeries get in.
    if (String(headerJson.alg || '') !== 'RS256') return unverifiedIdentity('trusted_entry_identity_invalid');
    if (String(claims.iss || '') !== this.issuer) return unverifiedIdentity('trusted_entry_identity_invalid');
    if (!audienceClaimMatches(claims.aud, this.audience)) return unverifiedIdentity('trusted_entry_identity_invalid');

    const nowSeconds = Math.floor(this.now() / 1000);
    if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS <= nowSeconds) {
      return unverifiedIdentity('trusted_entry_identity_invalid');
    }
    if (typeof claims.nbf === 'number' && claims.nbf - CLOCK_SKEW_SECONDS > nowSeconds) {
      return unverifiedIdentity('trusted_entry_identity_invalid');
    }

    const kid = String(headerJson.kid || '');
    let key = null;
    try {
      key = (await this._loadKeys()).get(kid) || null;
      if (!key) key = (await this._loadKeys({ force: true })).get(kid) || null;
    } catch {
      return unverifiedIdentity('trusted_entry_identity_unavailable');
    }
    if (!key) return unverifiedIdentity('trusted_entry_identity_invalid');

    const signature = Buffer.from(String(segments[2] || ''), 'base64url');
    const signed = Buffer.from(`${segments[0]}.${segments[1]}`, 'utf8');
    let ok = false;
    try {
      ok = crypto.verify('RSA-SHA256', signed, key, signature);
    } catch {
      ok = false;
    }
    if (!ok) return unverifiedIdentity('trusted_entry_identity_invalid');

    return verifiedIdentity({
      subject: String(claims.sub || ''),
      email: String(claims.email || ''),
    });
  }
}

/**
 * Try several identity resolvers in order and answer with the first verified
 * one.
 *
 * Workbench publishes two entries (README): a tunnel that forwards a Cloudflare
 * Access assertion, and a direct LAN address where the operator signs in to
 * Workbench itself (`operator_session.js`). They are alternative proofs of the
 * same thing, so the switch needs one rule, not two.
 *
 * When none verifies, the most informative refusal wins: "nothing is
 * configured" is only reported when *no* entry is configured, so the panel never
 * tells an operator to set up an entry that is already set up.
 */
export function composeIdentifiers(resolvers) {
  const list = (Array.isArray(resolvers) ? resolvers : []).filter((fn) => typeof fn === 'function');
  return async function identifyFromAnyTrustedEntry(request) {
    const results = [];
    for (const resolve of list) {
      const identity = await resolve(request);
      if (identity?.verified === true) return identity;
      if (identity) results.push(identity);
    }
    const informative = results.find(
      (identity) => identity.reason && identity.reason !== 'trusted_entry_identity_not_configured',
    );
    return informative || results[0] || unverifiedIdentity('trusted_entry_identity_not_configured');
  };
}

/**
 * Build the verifier from the deployment environment.
 *
 * `WORKBENCH_ACCESS_TEAM_DOMAIN` is the team host name
 * (`something.cloudflareaccess.com`) and `WORKBENCH_ACCESS_AUD` is the
 * application audience tag from Cloudflare Zero Trust. Without both, remote
 * switching stays closed instead of trusting an unverified header.
 */
export function accessJwtVerifierFromEnv(env = process.env, options = {}) {
  return new AccessJwtVerifier({
    teamDomain: env[ACCESS_TEAM_DOMAIN_ENV] || '',
    audience: env[ACCESS_AUD_ENV] || '',
    ...options,
  });
}
