import test from 'node:test';
import assert from 'node:assert/strict';
import { RequestPriorityScheduler } from './networkPriority.js';
import {
  MESSAGE_BACKGROUND_INTERVAL_FACTOR, MESSAGE_BACKGROUND_MIN_INTERVAL_MS, startMessagePolling,
} from './visiblePolling.js';
import { refreshModeTranscriptSchedulerInterval } from './refreshModePolicy.js';
import { installConnectionGraceFetch } from './connectionGraceFetch.js';

const EXPIRED = 'workbench_background_request_expired';
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
async function waitFor(predicate, message) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail(message);
}
function pageEnvironment() {
  const document = new EventTarget(), window = new EventTarget(), timers = new Map();
  document.visibilityState = 'visible';
  let clock = 0, sequence = 0, timerFires = 0;
  const page = {
    document, timers, location: { origin: 'http://localhost' }, now: () => clock,
    setTimeout(callback, delay) {
      const id = ++sequence;
      timers.set(id, { callback, at: clock + Number(delay), delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    change(state) {
      document.visibilityState = state;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    dispatch(event) { window.dispatchEvent(new Event(event)); },
    jump(ms) { clock += ms; },
    async advance(ms) {
      const end = clock + ms;
      for (let guard = 0; guard < 10000; guard++) {
        const entry = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!entry || entry[1].at > end) { clock = end; await flush(); return; }
        clock = entry[1].at; timers.delete(entry[0]); timerFires++;
        entry[1].callback(); await flush();
      }
      throw new Error('timer busy loop');
    },
    fired: () => timerFires,
  };
  return page;
}
function schedulerFor(page, fetchImpl) {
  return new RequestPriorityScheduler(fetchImpl, {
    environment: page, now: page.now, timeoutMs: 30000, maxBackgroundConcurrency: 1,
  });
}

for (const phase of ['headers', 'body']) {
  test(`foreground recovery escapes a hung ${phase} read and commits a fresh conversation once`, async () => {
    const page = pageEnvironment(), seen = [], commits = [], signals = [];
    let release;
    const scheduler = schedulerFor(page, (_url, init) => {
      signals.push(init.signal); seen.push(page.now());
      if (seen.length > 1) return Promise.resolve({ status: 200, json: async () => ({ message: 'new' }) });
      if (phase === 'headers') return new Promise(resolve => { release = resolve; });
      return Promise.resolve({ status: 200, json: () => new Promise(resolve => { release = resolve; }) });
    });
    const stop = startMessagePolling(async () => {
      const response = await scheduler.background('/api/transcript/current/poll');
      commits.push((await response.json()).message);
    }, 2000, { environment: page, immediate: true });
    try {
      await flush();
      assert.equal(seen.length, 1);
      page.change('hidden');
      page.jump(120000); // OS suspension: neither JS timers nor native abort callbacks run.
      page.change('visible');
      await flush();
      assert.deepEqual(commits, ['new'], 'returning to the page must not await the suspended operation');
      assert.equal(seen.length, 2, 'only one fresh catch-up is sent');
      assert.equal(signals[0].aborted, true);
      release(phase === 'headers' ? { status: 200, json: async () => ({ message: 'old' }) } : { message: 'old' });
      await flush();
      assert.deepEqual(commits, ['new'], 'a transport that ignores abort must not commit its late result');
      assert.equal(page.timers.size, 1, 'only the existing next poll remains after recovery');
    } finally { stop(); scheduler.dispose?.(); }
  });
}

test('a stalled transport expires while JS is active, purges stale queued reads and never replays a write', async () => {
  const page = pageEnvironment(), calls = [], failures = [];
  const scheduler = schedulerFor(page, (url) => { calls.push(url); return new Promise(() => {}); });
  const post = scheduler.background('/api/chat/unread-state/sync', { method: 'POST' })
    .catch(error => { failures.push(error); });
  const oldRead = scheduler.background('/api/runtime-summary').catch(error => { failures.push(error); });
  try {
    await flush();
    assert.deepEqual(calls, ['/api/chat/unread-state/sync']);
    await page.advance(30000);
    await flush();
    assert.equal(failures.length, 2);
    assert.ok(failures.every(error => error.code === EXPIRED));
    assert.equal(calls.length, 1, 'expired queued GETs must not fan out as old work is released');
    page.dispatch('online'); page.dispatch('pageshow'); await flush();
    assert.equal(calls.length, 1, 'a timeout must never transparently replay a POST');
    assert.equal(page.timers.size, 0, 'expiration has no recurring watchdog');
    await Promise.all([post, oldRead]);
  } finally { scheduler.dispose?.(); }
});

test('external cancellation removes a queued read without waiting for another transport', async () => {
  const page = pageEnvironment(), calls = [];
  const scheduler = schedulerFor(page, url => { calls.push(url); return new Promise(() => {}); });
  const blocking = scheduler.background('/api/runtime-summary').catch(() => {});
  const controller = new AbortController(); let rejected = false;
  const queued = scheduler.background('/api/transcript/current', { signal: controller.signal })
    .catch(() => { rejected = true; });
  try {
    await flush(); controller.abort(); await flush();
    assert.equal(rejected, true, 'unmount/connection switching must release the old polling lifetime immediately');
    assert.equal(calls.length, 1);
    await queued;
  } finally { scheduler.dispose?.(); void blocking; }
});

test('transport cancellation cannot mark a healthy connection offline or adopt a late identity', async () => {
  const page = pageEnvironment(); let release;
  const grace = installConnectionGraceFetch({
    target: page, now: page.now, origin: 'http://localhost',
    fetchImpl: async url => {
      if (url === '/api/system') return Response.json({ bridge: { online: true } });
      return { ok: true, status: 200, headers: new Headers(), clone: () => ({
        json: () => new Promise(resolve => { release = resolve; }),
      }) };
    },
  });
  const scheduler = schedulerFor(page, grace.fetch);
  await grace.fetch('/api/system');
  const initial = grace.getState();
  let failure;
  const request = scheduler.background('/api/runtime-summary').catch(error => { failure = error; });
  try {
    await waitFor(() => typeof release === 'function', 'response identity read must be in flight');
    page.change('hidden'); page.jump(120000); page.change('visible');
    await waitFor(() => failure?.code === EXPIRED, 'lifecycle recovery must expire the request');
    assert.equal(grace.getState().failureCount, initial.failureCount);
    release({ hashi: { active_connection: 'stale-connection' } }); await flush();
    assert.equal(grace.getState().activeConnectionId, initial.activeConnectionId,
      'a cancelled response body cannot change connection identity later');
    await request;
  } finally { scheduler.dispose?.(); grace.uninstall(); }
});

for (const mode of ['normal', 'high', 'power']) {
  test(`healthy ${mode} reception preserves the existing request/wakeup budget and has no idle deadline`, async () => {
    const page = pageEnvironment(); let requests = 0;
    const scheduler = schedulerFor(page, async () => {
      requests++; return { status: 200, json: async () => ({ messages: [] }) };
    });
    const interval = refreshModeTranscriptSchedulerInterval(mode);
    const stop = startMessagePolling(async () => (await scheduler.background('/api/transcript/current/poll')).json(),
      interval, { environment: page, immediate: true });
    try {
      await flush();
      assert.equal(page.timers.size, 1);
      await page.advance(600000);
      assert.equal(requests, 1 + 600000 / interval);
      assert.equal(page.fired(), 600000 / interval,
        'successful reads cancel their deadline without adding periodic wakes');
      page.change('hidden');
      const hiddenInterval = Math.max(
        MESSAGE_BACKGROUND_MIN_INTERVAL_MS, interval * MESSAGE_BACKGROUND_INTERVAL_FACTOR,
      );
      const hiddenRequests = requests, hiddenWakes = page.fired();
      await page.advance(600000);
      assert.equal(requests - hiddenRequests, 600000 / hiddenInterval);
      assert.equal(page.fired() - hiddenWakes, 600000 / hiddenInterval,
        'hidden reception drops to the background cadence without watchdog wakeups');
      assert.ok(hiddenInterval >= 30_000, 'a hidden phone is never woken faster than every 30s');
      page.dispatch('pagehide'); await flush();
      const before = requests;
      await page.advance(600000);
      assert.equal(requests, before, 'a suspended page sends no keepalive/probe traffic');
      assert.equal(page.timers.size, 0);
    } finally { stop(); scheduler.dispose?.(); }
  });
}

test('native completion checks wall time before a late lifecycle event can adopt connection identity', async () => {
  const page = pageEnvironment(); let release;
  const grace = installConnectionGraceFetch({
    target: page, now: page.now, origin: 'http://localhost',
    fetchImpl: async url => url === '/api/system'
      ? Response.json({ bridge: { online: true } })
      : { ok: true, status: 200, headers: new Headers(), clone: () => ({
        json: () => new Promise(resolve => { release = resolve; }),
      }) },
  });
  const scheduler = schedulerFor(page, grace.fetch);
  await grace.fetch('/api/system');
  const initial = grace.getState();
  let failure;
  const request = scheduler.background('/api/runtime-summary').catch(error => { failure = error; });
  try {
    await waitFor(() => typeof release === 'function', 'response identity read must be in flight');
    page.jump(120000); // Native completion runs before timers/visibility are delivered.
    release({ hashi: { active_connection: 'expired-native-completion' } });
    await waitFor(() => failure?.code === EXPIRED, 'native completion must observe wall-clock expiry');
    assert.equal(grace.getState().activeConnectionId, initial.activeConnectionId,
      'checking the budget only after the resilience wrapper returns is too late');
    assert.equal(grace.getState().failureCount, initial.failureCount);
    await request;
  } finally { scheduler.dispose?.(); grace.uninstall(); }
});
