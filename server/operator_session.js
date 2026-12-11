/** Signed operator sessions for Workbench's direct LAN HTTPS entry. */
import crypto from 'node:crypto';

import { unverifiedIdentity, verifiedIdentity } from './trusted_entry_identity.js';

export const OPERATOR_LOGIN_ENV = 'WORKBENCH_OPERATOR_LOGIN_SECRET';
export const OPERATOR_LOGIN_METHOD = 'operator_login';
export const OPERATOR_LOGIN_SUBJECT = 'lan-operator';
export const OPERATOR_SESSION_COOKIE = 'wb_operator_session';
export const OPERATOR_SESSION_TTL_SECONDS = 12 * 60 * 60;
export const OPERATOR_LOGIN_MAX_FAILURES = 5;
export const OPERATOR_LOGIN_LOCKOUT_MS = 5 * 60 * 1000;
const MAX_TRACKED_CLIENTS = 4096;

/** Below this a passphrase is worth telling the operator about at start-up. */
export const OPERATOR_LOGIN_RECOMMENDED_LENGTH = 16;

function readCookie(request, name) {
  const header = typeof request?.get === 'function' ? request.get('cookie') : request?.headers?.cookie;
  const raw = String(header ?? '');
  if (!raw) return '';
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    return part.slice(index + 1).trim();
  }
  return '';
}

// Cloudflare Access has its own verified identity. A forwarded protocol header
// says nothing about the transport that carried a LAN passphrase.
export function requestIsSecure(request) {
  return request?.socket?.encrypted === true;
}

export function operatorSessionCookie(token, { maxAgeSeconds = OPERATOR_SESSION_TTL_SECONDS } = {}) {
  return [
    `${OPERATOR_SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Secure',
    `Max-Age=${Math.max(1, Math.floor(maxAgeSeconds))}`,
  ].join('; ');
}

export function clearedOperatorSessionCookie() {
  return `${OPERATOR_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0`;
}

/**
 * The deployment's operator sign-in, with a signing key derived from the
 * configured passphrase.
 *
 * `now` is injectable so expiry and lockout are testable without waiting.
 */
export class OperatorSessions {
  constructor({
    secret = '',
    now = () => Date.now(),
    ttlSeconds = OPERATOR_SESSION_TTL_SECONDS,
    maxFailures = OPERATOR_LOGIN_MAX_FAILURES,
    lockoutMs = OPERATOR_LOGIN_LOCKOUT_MS,
  } = {}) {
    this.secret = String(secret ?? '');
    this.now = now;
    this.ttlSeconds = ttlSeconds;
    this.maxFailures = maxFailures;
    this.lockoutMs = lockoutMs;
    this.attempts = new Map();
  }

  /** Without a passphrase there is no LAN sign-in, and the switch stays shut. */
  get configured() {
    return this.secret.trim().length > 0;
  }

  /** True when the configured passphrase is short enough to mention at start-up. */
  get shortSecret() {
    return this.configured && this.secret.trim().length < OPERATOR_LOGIN_RECOMMENDED_LENGTH;
  }

  _signingKey() {
    // Retire sessions that may have been issued over the previous HTTP entry.
    return crypto.createHmac('sha256', this.secret).update('workbench.operator.session.https.v1').digest();
  }

  /**
   * Constant-time passphrase comparison.
   *
   * Both sides are digested first so `timingSafeEqual` never sees inputs of
   * different lengths (it throws, and its early length check leaks the answer).
   */
  verifyCredential(candidate) {
    if (!this.configured) return false;
    const presented = crypto.createHash('sha256').update(String(candidate ?? ''), 'utf8').digest();
    const expected = crypto.createHash('sha256').update(this.secret, 'utf8').digest();
    return crypto.timingSafeEqual(presented, expected);
  }

  lockedForMs(client) {
    return Math.max(0, (this.attempts.get(client)?.lockedUntil || 0) - this.now());
  }

  registerFailure(client) {
    const now = this.now();
    for (const [address, attempts] of this.attempts) {
      if (attempts.expiresAt <= now) this.attempts.delete(address);
    }
    const failures = (this.attempts.get(client)?.failures ?? [])
      .filter((at) => now - at < this.lockoutMs);
    failures.push(now);
    const expiresAt = now + this.lockoutMs;
    const lockedUntil = failures.length >= this.maxFailures ? expiresAt : 0;
    this.attempts.delete(client);
    if (this.attempts.size >= MAX_TRACKED_CLIENTS) {
      this.attempts.delete(this.attempts.keys().next().value);
    }
    this.attempts.set(client, { failures, expiresAt, lockedUntil });
  }

  resetFailures(client) {
    this.attempts.delete(client);
  }

  issue(subject = OPERATOR_LOGIN_SUBJECT) {
    const issuedAt = Math.floor(this.now() / 1000);
    const payload = Buffer.from(
      JSON.stringify({ sub: subject, iat: issuedAt, exp: issuedAt + this.ttlSeconds }),
      'utf8',
    ).toString('base64url');
    const signature = crypto.createHmac('sha256', this._signingKey()).update(payload).digest('base64url');
    return {
      token: `${payload}.${signature}`,
      subject,
      expires_at: new Date((issuedAt + this.ttlSeconds) * 1000).toISOString(),
    };
  }

  /** Verify one session token; never throws. */
  readToken(token) {
    const [payload, signature] = String(token ?? '').split('.');
    if (!payload || !signature) return { verified: false, reason: 'trusted_entry_identity_invalid' };
    const expected = crypto.createHmac('sha256', this._signingKey()).update(payload).digest();
    let presented = null;
    try {
      presented = Buffer.from(signature, 'base64url');
    } catch {
      return { verified: false, reason: 'trusted_entry_identity_invalid' };
    }
    if (!presented || presented.length !== expected.length || !crypto.timingSafeEqual(presented, expected)) {
      return { verified: false, reason: 'trusted_entry_identity_invalid' };
    }
    let claims = null;
    try {
      claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      claims = null;
    }
    if (!claims || typeof claims !== 'object' || Array.isArray(claims)) {
      return { verified: false, reason: 'trusted_entry_identity_invalid' };
    }
    const nowSeconds = Math.floor(this.now() / 1000);
    if (typeof claims.exp !== 'number' || claims.exp <= nowSeconds) {
      return { verified: false, reason: 'trusted_entry_identity_invalid' };
    }
    return { verified: true, subject: String(claims.sub || OPERATOR_LOGIN_SUBJECT) };
  }

  /**
   * Resolve the operator this request is signed in as.
   *
   * Never throws: every failure is a reason the panel can show, and the switch
   * stays exactly where it is.
   */
  identify(request) {
    if (!this.configured) return unverifiedIdentity('trusted_entry_identity_not_configured');
    if (!requestIsSecure(request)) return unverifiedIdentity('trusted_entry_identity_missing');
    const token = readCookie(request, OPERATOR_SESSION_COOKIE);
    if (!token) return unverifiedIdentity('trusted_entry_identity_missing');
    const result = this.readToken(token);
    if (!result.verified) return unverifiedIdentity(result.reason);
    return verifiedIdentity({ method: OPERATOR_LOGIN_METHOD, subject: result.subject });
  }
}

/** Build the store from the deployment environment. */
export function operatorSessionsFromEnv(env = process.env, options = {}) {
  return new OperatorSessions({ secret: env[OPERATOR_LOGIN_ENV] || '', ...options });
}
