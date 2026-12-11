import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserCorrelationId, createBrowserUuid, createCompactBrowserId } from './browserId.js';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test('browser UUID prefers native randomUUID and preserves its receiver', () => {
  const cryptoApi = {
    randomUUID() {
      assert.equal(this, cryptoApi);
      return 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';
    },
  };
  assert.equal(createBrowserUuid({ cryptoApi }), 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
});

test('LAN HTTP browser UUID uses getRandomValues when randomUUID is absent', () => {
  let seed = 0;
  const cryptoApi = {
    getRandomValues(bytes) {
      for (let index = 0; index < bytes.length; index += 1) bytes[index] = seed++;
      return bytes;
    },
  };
  const first = createBrowserUuid({ cryptoApi });
  const second = createBrowserUuid({ cryptoApi });
  assert.match(first, UUID_V4);
  assert.match(second, UUID_V4);
  assert.notEqual(first, second);
  assert.match(createCompactBrowserId({ cryptoApi }), /^[0-9a-f]{32}$/);
});

test('legacy fallback remains unique and is explicitly correlation-only', () => {
  const options = { cryptoApi: undefined, now: () => 1_700_000_000_000, random: () => 0.25 };
  const first = createBrowserUuid(options);
  const second = createBrowserUuid(options);
  assert.match(first, UUID_V4);
  assert.match(second, UUID_V4);
  assert.notEqual(first, second);
  assert.match(createBrowserCorrelationId('desktop client', options), /^desktop-client-[0-9a-f-]{36}$/);
});
