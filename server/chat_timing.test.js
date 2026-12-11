import assert from 'node:assert/strict';
import test from 'node:test';

import { createChatTiming } from './chat_timing.js';

function countingClock() {
  let value = 1_000;
  return { now: () => value, advance: ms => { value += ms; } };
}

test('the identity read, the status probe and the forwarded request stay separable rows', () => {
  const clock = countingClock();
  const timing = createChatTiming({ now: clock.now });
  const runPath = '/api/v1/sessions/abcd1234-0000-4000-8000-000000000000/runs';

  const done = timing.begin(runPath, 'POST');
  timing.stage({ stage: 'instance_identity', apiPath: runPath, method: 'POST', ms: 12 });
  clock.advance(12);
  timing.stage({ stage: 'status_probe', apiPath: runPath, method: 'POST', ms: 240 });
  clock.advance(240);
  timing.stage({ stage: 'forward', apiPath: runPath, method: 'POST', ms: 310 });
  clock.advance(310);
  done();

  assert.deepEqual(timing.calls.map(call => call.stage),
    ['instance_identity', 'status_probe', 'forward', 'total']);
  assert.deepEqual(timing.calls.map(call => call.ms), [12, 240, 310, 562]);
  assert.equal(timing.calls[0].path, '/api/v1/sessions/:id/runs');
  assert.equal(timing.calls[0].method, 'POST');
  // The wrapper row would otherwise count the receipts' time twice.
  assert.equal(timing.calls.at(-1).includes_stages, true);
  assert.equal(timing.gatewayMs(), 562);
});

test('a call without measured hops keeps its own total as the only evidence', () => {
  const clock = countingClock();
  const timing = createChatTiming({ now: clock.now });
  const done = timing.begin('/api/v1/capabilities', undefined);
  clock.advance(42);
  done();

  assert.deepEqual(timing.calls, [
    { path: '/api/v1/capabilities', method: 'GET', stage: 'total', ms: 42 },
  ]);
  assert.equal(timing.gatewayMs(), 42);
});

test('a hop from an earlier call is never attributed to the next one', () => {
  const timing = createChatTiming({ now: () => 0 });
  timing.stage({ stage: 'leftover', apiPath: '/api/v1/agents/kqs/runs', method: 'POST', ms: 900 });
  const done = timing.begin('/api/v1/capabilities', 'GET');
  done();

  const second = timing.calls.at(-1);
  assert.equal(second.includes_stages, undefined);
  // Both rows survive: the stray hop is evidence of its own, not this call's.
  assert.equal(timing.calls.length, 2);
  assert.equal(timing.gatewayMs(), 900);
});

test('an unnamed hop and a negative duration cannot corrupt the record', () => {
  const timing = createChatTiming({ now: () => 0 });
  timing.stage({ stage: '', apiPath: '/runs', method: 'POST', ms: 5 });
  timing.stage({ stage: 'forward', apiPath: '/runs', method: 'POST', ms: -20 });
  timing.stage();

  assert.deepEqual(timing.calls, [
    { path: '/runs', method: 'POST', stage: 'forward', ms: 0 },
  ]);
});
