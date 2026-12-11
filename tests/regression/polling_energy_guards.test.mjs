import assert from 'node:assert/strict';
import test from 'node:test';

import { startVisibleTaskPolling } from '../../src/features/workbench-runtime/visiblePolling.js';

function fakePage() {
  const document = new EventTarget();
  document.visibilityState = 'visible';
  const events = new EventTarget();
  const timers = new Map();
  let nextId = 0;

  return {
    document,
    timers,
    setTimeout(callback, delay) {
      assert.ok(Number.isFinite(delay) && delay > 0, 'polling must not schedule a zero-delay spin');
      const id = ++nextId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    visibility(state) {
      document.visibilityState = state;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    event(name) { events.dispatchEvent(new Event(name)); },
    fireOne() {
      const first = timers.entries().next().value;
      assert.ok(first, 'expected exactly one scheduled fallback');
      const [id, timer] = first;
      timers.delete(id);
      timer.callback();
      return timer.delay;
    },
  };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('visibility/page lifecycle storms cannot start overlapping polls or run while hidden', async () => {
  const page = fakePage();
  let releaseFirst;
  const first = new Promise(resolve => { releaseFirst = resolve; });
  let calls = 0, inFlight = 0, maximumInFlight = 0;
  const stop = startVisibleTaskPolling(async () => {
    calls += 1;
    inFlight += 1;
    maximumInFlight = Math.max(maximumInFlight, inFlight);
    if (calls === 1) await first;
    inFlight -= 1;
  }, 60_000, { environment: page, immediate: true });

  try {
    assert.equal(calls, 1);
    assert.equal(page.timers.size, 0, 'in-flight work must not accumulate timers');
    for (let i = 0; i < 30; i += 1) {
      page.visibility('hidden');
      page.event('pagehide');
      assert.equal(page.timers.size, 0, 'hidden page must have zero active poll timers');
      page.event('pageshow');
      page.visibility('visible');
      assert.equal(calls, 1, 'a pending slow read must not be duplicated');
      assert.equal(page.timers.size, 0);
    }

    releaseFirst();
    await flush();
    assert.equal(calls, 2, 'all resume events must coalesce into one reconciliation');
    assert.equal(maximumInFlight, 1);
    assert.equal(page.timers.size, 1, 'exactly one fallback remains after reconciliation');
    assert.equal([...page.timers.values()][0].delay, 60_000);

    page.visibility('hidden');
    assert.equal(page.timers.size, 0);
    const before = calls;
    await flush();
    assert.equal(calls, before);
    stop();
    page.visibility('visible');
    page.event('pageshow');
    assert.equal(page.timers.size, 0);
    assert.equal(calls, before, 'disposed poller must never restart');
  } finally {
    releaseFirst();
    stop();
  }
});

test('failed idle reads back off at the configured cadence instead of spinning', async () => {
  const page = fakePage();
  let calls = 0;
  const stop = startVisibleTaskPolling(async () => {
    calls += 1;
    throw new Error('simulated offline endpoint');
  }, 30_000, { environment: page, immediate: true });
  try {
    await flush();
    assert.equal(calls, 1);
    for (let i = 0; i < 12; i += 1) {
      assert.equal(page.timers.size, 1, 'failure must leave only one timer');
      assert.equal(page.fireOne(), 30_000, 'failure must not trigger an immediate busy retry');
      await flush();
      assert.equal(calls, i + 2);
    }
    page.visibility('hidden');
    assert.equal(page.timers.size, 0);
    const before = calls;
    await flush();
    assert.equal(calls, before, 'hidden offline polling must stop');
  } finally {
    stop();
  }
});
