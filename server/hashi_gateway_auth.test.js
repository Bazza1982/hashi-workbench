import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildHashiAuthHeaders,
  canonicalRequestTarget,
} from './hashi_gateway_auth.js';

test('canonical target matches HASHI Python query ordering and encoding', () => {
  assert.equal(
    canonicalRequestTarget('/workbench/v1/proxy/api/chat?z=2&a=hello%20world&x=b&x=a'),
    '/workbench/v1/proxy/api/chat?a=hello+world&x=a&x=b&z=2',
  );
  assert.equal(
    canonicalRequestTarget("/health?x=~!*'()%20/+"),
    '/health?x=~%21%2A%27%28%29+%2F+',
  );
});

test('HMAC vector matches HASHI remote shared-token implementation', () => {
  const headers = buildHashiAuthHeaders({
    sharedToken: 'shared-secret',
    method: 'POST',
    target: '/workbench/v1/proxy/api/chat?z=2&a=hello+world',
    fromInstance: 'workbench',
    body: Buffer.from('{"agent":"lily","text":"hello"}'),
    timestamp: 1_700_000_000,
    nonce: '0123456789abcdef',
  });

  assert.deepEqual(headers, {
    'X-Hashi-Auth-Scheme': 'hashi-shared-hmac-v1',
    'X-Hashi-Timestamp': '1700000000',
    'X-Hashi-Nonce': '0123456789abcdef',
    'X-Hashi-Digest': '307a897a13368a680d37e5bc701ace7ef3be9d2e5e76012ce37e4b0ac0967f4a',
    'X-Hashi-From-Instance': 'WORKBENCH',
  });
});
