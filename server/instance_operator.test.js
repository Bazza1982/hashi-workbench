import test from 'node:test';
import assert from 'node:assert/strict';
import { createInstanceOperator } from './instance_operator.js';
import { unverifiedIdentity, verifiedIdentity } from './trusted_entry_identity.js';

function request(address, { secure = false, headers = {} } = {}) {
  return {
    socket: { remoteAddress: address, encrypted: secure },
    headers,
    get: name => headers[String(name).toLowerCase()],
  };
}

test('a verified operator identity is enough, from either entry', async () => {
  const isOperator = createInstanceOperator({
    trustedEntry: () => verifiedIdentity({ subject: 'operator' }),
  });
  assert.equal(await isOperator(request('192.168.77.9')), true);
});

test('a same-origin page alone is not an identity', async () => {
  // A relayed LAN caller reaches 127.0.0.1 with no forwarding header, so nothing
  // but a verified identity may count on a write path.
  const isOperator = createInstanceOperator({
    trustedEntry: () => unverifiedIdentity('trusted_entry_identity_missing'),
    operatorSessions: {
      configured: true,
      identify: () => unverifiedIdentity('trusted_entry_identity_missing'),
    },
  });
  assert.equal(await isOperator(request('192.168.77.9', { secure: true })), false);
  assert.equal(await isOperator(request('127.0.0.1')), false);
});

test('a signed LAN operator session is accepted on a direct HTTPS page', async () => {
  const seen = [];
  const isOperator = createInstanceOperator({
    trustedEntry: () => unverifiedIdentity('trusted_entry_identity_missing'),
    operatorSessions: {
      configured: true,
      identify: (request_) => {
        seen.push(request_.socket.remoteAddress);
        return verifiedIdentity({ subject: 'lan-operator', method: 'operator_login' });
      },
    },
  });
  assert.equal(await isOperator(request('192.168.77.9', { secure: true })), true);
  // A plain-HTTP caller is never handed the operator session path.
  assert.equal(await isOperator(request('192.168.77.9', { secure: false })), false);
  assert.deepEqual(seen, ['192.168.77.9']);
});

test('an identity check that throws is a refusal, not an exception', async () => {
  const isOperator = createInstanceOperator({
    trustedEntry: () => { throw new Error('jwks unreachable'); },
  });
  assert.equal(await isOperator(request('127.0.0.1')), false);
});

test('an old operator-ticket header on a page request buys nothing', async () => {
  // The retired proof: a page request that would have been accepted by the
  // switch must not be accepted here, no matter what it carries.
  const isOperator = createInstanceOperator({
    trustedEntry: () => unverifiedIdentity('trusted_entry_identity_missing'),
  });
  const presented = request('127.0.0.1', { headers: { 'x-workbench-operator-ticket': '1790000000.signature' } });
  assert.equal(await isOperator(presented), false);
});
