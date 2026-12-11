import assert from 'node:assert/strict';
import test from 'node:test';

import {
  OPERATOR_LOGIN_ENV,
  OPERATOR_SESSION_COOKIE,
  OperatorSessions,
  clearedOperatorSessionCookie,
  operatorSessionCookie,
  operatorSessionsFromEnv,
  requestIsSecure,
} from './operator_session.js';
import { composeIdentifiers, unverifiedIdentity, verifiedIdentity } from './trusted_entry_identity.js';

const SECRET = 'correct-horse-battery-staple';

function cookieRequest(value, encrypted = true) {
  return { socket: { encrypted }, headers: value == null ? {} : { cookie: value } };
}

function sessionsWith(overrides = {}) {
  return new OperatorSessions({ secret: SECRET, ...overrides });
}

test('without a passphrase there is no LAN sign-in at all', () => {
  const sessions = new OperatorSessions({ secret: '' });
  assert.equal(sessions.configured, false);
  assert.equal(sessions.verifyCredential(''), false, 'an unset passphrase must not be satisfied by an empty one');
  const identity = sessions.identify(cookieRequest());
  assert.equal(identity.verified, false);
  assert.equal(identity.reason, 'trusted_entry_identity_not_configured');
});

test('the passphrase is compared exactly and in constant time', () => {
  const sessions = sessionsWith();
  assert.equal(sessions.verifyCredential(SECRET), true);
  assert.equal(sessions.verifyCredential(`${SECRET} `), false);
  assert.equal(sessions.verifyCredential(SECRET.toUpperCase()), false);
  assert.equal(sessions.verifyCredential(''), false);
  assert.equal(sessions.verifyCredential(undefined), false);
  // Different lengths must not throw (timingSafeEqual rejects unequal buffers),
  // so the comparison digests both sides first.
  assert.equal(sessions.verifyCredential('x'.repeat(4096)), false);
});

test('a signed session identifies the operator and is not the passphrase', () => {
  const sessions = sessionsWith();
  const issued = sessions.issue();
  assert.ok(!issued.token.includes(SECRET), 'the session must not carry the passphrase');
  const identity = sessions.identify(cookieRequest(`${OPERATOR_SESSION_COOKIE}=${issued.token}`));
  assert.equal(identity.verified, true);
  assert.equal(identity.method, 'operator_login');
  assert.equal(identity.subject, issued.subject);
  assert.equal(identity.email, '');
  assert.equal(sessions.identify(cookieRequest(`${OPERATOR_SESSION_COOKIE}=${issued.token}`, false)).verified, false);
});

test('a tampered, foreign or expired session is refused', () => {
  let now = 1_800_000_000_000;
  const sessions = sessionsWith({ now: () => now });
  const { token } = sessions.issue();
  const [payload, signature] = token.split('.');

  const flipped = Buffer.from(signature, 'base64url');
  flipped[0] ^= 0xff;
  const tampered = sessions.identify(cookieRequest(`${OPERATOR_SESSION_COOKIE}=${payload}.${flipped.toString('base64url')}`));
  assert.equal(tampered.verified, false);
  assert.equal(tampered.reason, 'trusted_entry_identity_invalid');

  const forgedPayload = Buffer.from(JSON.stringify({ sub: 'intruder', exp: 9_999_999_999 }), 'utf8').toString('base64url');
  const forged = sessions.identify(cookieRequest(`${OPERATOR_SESSION_COOKIE}=${forgedPayload}.${signature}`));
  assert.equal(forged.verified, false, 'a payload the server did not sign cannot pass');

  // A session signed under a different deployment passphrase is not this one's.
  const otherSessions = new OperatorSessions({ secret: 'a-completely-different-passphrase', now: () => now });
  assert.equal(otherSessions.identify(cookieRequest(`${OPERATOR_SESSION_COOKIE}=${token}`)).verified, false);

  // Rotating the passphrase ends every session issued under the old one.
  const rotated = new OperatorSessions({ secret: `${SECRET}-rotated`, now: () => now });
  assert.equal(rotated.identify(cookieRequest(`${OPERATOR_SESSION_COOKIE}=${token}`)).verified, false);

  now += (24 * 60 * 60 * 1000);
  assert.equal(sessions.identify(cookieRequest(`${OPERATOR_SESSION_COOKIE}=${token}`)).verified, false,
    'the session does not outlive its TTL');
});

test('the cooling-off window applies to each client and expires', () => {
  let now = 1_900_000_000_000;
  const sessions = sessionsWith({ now: () => now, maxFailures: 3, lockoutMs: 60_000 });
  const first = '192.168.77.101';
  const second = '192.168.77.102';
  sessions.registerFailure(first);
  sessions.registerFailure(first);
  assert.equal(sessions.lockedForMs(first), 0);
  sessions.registerFailure(first);
  assert.equal(sessions.lockedForMs(first), 60_000);
  assert.equal(sessions.lockedForMs(second), 0);
  sessions.registerFailure(second);
  sessions.resetFailures(second);
  assert.equal(sessions.lockedForMs(first), 60_000);
  now += 60_001;
  assert.equal(sessions.lockedForMs(first), 0);
});

test('the operator cookie is always Secure, HttpOnly and SameSite', () => {
  const strict = operatorSessionCookie('token-value', { maxAgeSeconds: 600 });
  assert.match(strict, new RegExp(`${OPERATOR_SESSION_COOKIE}=token-value`));
  assert.match(strict, /HttpOnly/);
  assert.match(strict, /SameSite=Strict/);
  assert.match(strict, /Max-Age=600/);
  assert.match(strict, /Secure/);
  assert.match(clearedOperatorSessionCookie(), /Secure; Max-Age=0/);

  assert.equal(requestIsSecure({ socket: { encrypted: true } }), true);
  assert.equal(requestIsSecure({ headers: { 'x-forwarded-proto': 'https' } }), false);
  assert.equal(requestIsSecure({ headers: {} }), false);
});

test('short passphrases are flagged for the start-up warning', () => {
  assert.equal(sessionsWith({ secret: 'short' }).shortSecret, true);
  assert.equal(sessionsWith().shortSecret, false);
  assert.equal(new OperatorSessions({ secret: '' }).shortSecret, false);
});

test('the store is built from the deployment environment', () => {
  const fromEnv = operatorSessionsFromEnv({ [OPERATOR_LOGIN_ENV]: SECRET });
  assert.equal(fromEnv.configured, true);
  assert.equal(fromEnv.verifyCredential(SECRET), true);
  assert.equal(operatorSessionsFromEnv({}).configured, false);
});

test('either trusted entry may prove the operator, and the reason stays useful', async () => {
  const sessions = sessionsWith();
  const { token } = sessions.issue();
  const compose = composeIdentifiers([
    async () => unverifiedIdentity('trusted_entry_identity_missing'),
    async (request) => sessions.identify(request),
  ]);

  const verified = await compose(cookieRequest(`${OPERATOR_SESSION_COOKIE}=${token}`));
  assert.equal(verified.verified, true);
  assert.equal(verified.method, 'operator_login');

  const anonymous = await compose(cookieRequest());
  assert.equal(anonymous.verified, false);
  assert.equal(anonymous.reason, 'trusted_entry_identity_missing');

  // "Nothing is configured" is only reported when no entry is configured at all.
  const nothingConfigured = composeIdentifiers([
    async () => unverifiedIdentity('trusted_entry_identity_not_configured'),
    async () => unverifiedIdentity('trusted_entry_identity_not_configured'),
  ]);
  assert.equal((await nothingConfigured(cookieRequest())).reason, 'trusted_entry_identity_not_configured');

  // A Cloudflare Access identity still wins when both are present.
  const both = composeIdentifiers([
    async () => verifiedIdentity({ subject: 'user-123', email: 'boss@example.com' }),
    async (request) => sessions.identify(request),
  ]);
  const access = await both(cookieRequest(`${OPERATOR_SESSION_COOKIE}=${token}`));
  assert.equal(access.method, 'cloudflare_access');
  assert.equal(access.email, 'boss@example.com');
});
