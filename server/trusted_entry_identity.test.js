import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

import express from 'express';

import { createDiagLogsGate, createDiagLogsRouter } from './diag_logs.js';
import {
  ACCESS_AUD_ENV,
  ACCESS_JWT_HEADER,
  ACCESS_TEAM_DOMAIN_ENV,
  AccessJwtVerifier,
  accessJwtVerifierFromEnv,
} from './trusted_entry_identity.js';

const TEAM = 'example.cloudflareaccess.com';
const AUD = 'aud-tag-1234';

function base64url(value) {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function signToken({ privateKey, kid = 'key-1', claims = {} }) {
  const header = base64url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
  const payload = base64url(JSON.stringify({
    iss: `https://${TEAM}`,
    aud: [AUD],
    sub: 'user-123',
    email: 'boss@example.com',
    iat: Math.floor(Date.now() / 1000) - 10,
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...claims,
  }));
  const data = `${header}.${payload}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url');
  return `${data}.${signature}`;
}

function keyPair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid: 'key-1', alg: 'RS256', use: 'sig' } };
}

function requestWith(token) {
  const headers = token ? { [ACCESS_JWT_HEADER]: token } : {};
  return {
    headers,
    get(name) { return headers[String(name).toLowerCase()]; },
  };
}

function jwksFetch(keys, { fail = false } = {}) {
  return async (url) => {
    assert.equal(url, `https://${TEAM}/cdn-cgi/access/certs`);
    if (fail) throw Object.assign(new Error('offline'), { code: 'ENETUNREACH' });
    return { ok: true, async json() { return { keys }; } };
  };
}

function verifier(fetchImpl, { teamDomain = TEAM, audience = AUD } = {}) {
  return new AccessJwtVerifier({ teamDomain, audience, fetchImpl });
}

test('an unconfigured deployment never claims an identity', async () => {
  const { privateKey } = keyPair();
  const unconfigured = accessJwtVerifierFromEnv({});
  assert.equal(unconfigured.configured, false);
  const result = await unconfigured.identify(requestWith(signToken({ privateKey })));
  assert.equal(result.verified, false);
  assert.equal(result.reason, 'trusted_entry_identity_not_configured');

  const envVerifier = accessJwtVerifierFromEnv({
    [ACCESS_TEAM_DOMAIN_ENV]: TEAM,
    [ACCESS_AUD_ENV]: AUD,
  });
  assert.equal(envVerifier.configured, true);
  assert.equal(envVerifier.issuer, `https://${TEAM}`);
});

test('a request without an assertion is unverified, not trusted', async () => {
  const { jwk } = keyPair();
  const identity = await verifier(jwksFetch([jwk])).identify(requestWith(''));
  assert.equal(identity.verified, false);
  assert.equal(identity.reason, 'trusted_entry_identity_missing');
});

test('a correctly signed assertion yields the verified operator', async () => {
  const { privateKey, jwk } = keyPair();
  const identity = await verifier(jwksFetch([jwk])).identify(requestWith(signToken({ privateKey })));
  assert.equal(identity.verified, true);
  assert.equal(identity.method, 'cloudflare_access');
  assert.equal(identity.email, 'boss@example.com');
  assert.equal(identity.subject, 'user-123');
});

test('a tampered assertion is refused', async () => {
  const { privateKey, jwk } = keyPair();
  const verifierInstance = verifier(jwksFetch([jwk]));
  const token = signToken({ privateKey });
  const [header, , signature] = token.split('.');
  const forged = `${header}.${base64url(JSON.stringify({
    iss: `https://${TEAM}`, aud: [AUD], sub: 'attacker', email: 'attacker@example.com',
    exp: Math.floor(Date.now() / 1000) + 3600,
  }))}.${signature}`;
  const identity = await verifierInstance.identify(requestWith(forged));
  assert.equal(identity.verified, false);
  assert.equal(identity.reason, 'trusted_entry_identity_invalid');
});

test('wrong audience, wrong issuer, expiry and a foreign key are all refused', async () => {
  const { privateKey, jwk } = keyPair();
  const other = keyPair();
  const verifierInstance = verifier(jwksFetch([jwk]));
  const now = Math.floor(Date.now() / 1000);

  const cases = [
    signToken({ privateKey, claims: { aud: ['someone-else'] } }),
    signToken({ privateKey, claims: { iss: 'https://evil.cloudflareaccess.com' } }),
    signToken({ privateKey, claims: { exp: now - 3600 } }),
    signToken({ privateKey: other.privateKey }),
  ];
  for (const token of cases) {
    const identity = await verifierInstance.identify(requestWith(token));
    assert.equal(identity.verified, false, 'no forged claim may pass');
    assert.equal(identity.reason, 'trusted_entry_identity_invalid');
  }
});

test('an unsigned or HS256 token is refused without ever using the public key as a secret', async () => {
  const { jwk } = keyPair();
  const verifierInstance = verifier(jwksFetch([jwk]));
  const claims = base64url(JSON.stringify({
    iss: `https://${TEAM}`, aud: [AUD], exp: Math.floor(Date.now() / 1000) + 600,
  }));
  const noneToken = `${base64url(JSON.stringify({ alg: 'none', kid: 'key-1' }))}.${claims}.`;
  assert.equal((await verifierInstance.identify(requestWith(noneToken))).reason, 'trusted_entry_identity_invalid');

  const header = base64url(JSON.stringify({ alg: 'HS256', kid: 'key-1' }));
  const data = `${header}.${claims}`;
  const hs = crypto.createHmac('sha256', 'public').update(data).digest('base64url');
  assert.equal((await verifierInstance.identify(requestWith(`${data}.${hs}`))).reason,
    'trusted_entry_identity_invalid');
});

test('an unknown key id triggers exactly one refetch, then verifies', async () => {
  const rotated = keyPair();
  const calls = { count: 0 };
  const firstSet = [{ ...rotated.jwk, kid: 'old-key' }];
  const fetchImpl = async () => {
    calls.count += 1;
    const keys = calls.count === 1 ? firstSet : [rotated.jwk];
    return { ok: true, async json() { return { keys }; } };
  };
  const identity = await verifier(fetchImpl).identify(requestWith(
    signToken({ privateKey: rotated.privateKey, kid: 'key-1' }),
  ));
  // The first key set does not contain the token's key id, so exactly one
  // forced refresh happens - and the signature then verifies against it.
  assert.equal(calls.count, 2);
  assert.equal(identity.verified, true);
  assert.equal(identity.email, 'boss@example.com');
});

test('an unreachable key set keeps the switch closed instead of guessing', async () => {
  const { privateKey } = keyPair();
  const identity = await verifier(jwksFetch([], { fail: true })).identify(requestWith(signToken({ privateKey })));
  assert.equal(identity.verified, false);
  assert.equal(identity.reason, 'trusted_entry_identity_unavailable');
});

test('the diagnostics switch follows the page, not an identity', async (t) => {
  const gate = createDiagLogsGate({ roots: [process.cwd()], instanceId: 'WB-TEST' });
  const app = express();
  // No verifier at all: the switch does not consult one.
  app.use('/api/diag', createDiagLogsRouter({ gate, workbenchPage: () => true }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const flipped = await fetch(`${base}/api/diag/gate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(flipped.status, 200);
  assert.equal(gate.isOpen(), true);

  // A caller that is not the page is refused, and the switch does not move.
  const other = express();
  other.use('/api/diag', createDiagLogsRouter({ gate, workbenchPage: () => false }));
  const otherServer = other.listen(0, '127.0.0.1');
  await new Promise((resolve) => otherServer.once('listening', resolve));
  t.after(() => new Promise((resolve) => otherServer.close(resolve)));
  const otherBase = `http://127.0.0.1:${otherServer.address().port}`;
  const refused = await fetch(`${otherBase}/api/diag/gate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).error, 'workbench_page_required');
  assert.equal(gate.isOpen(), true);
});
