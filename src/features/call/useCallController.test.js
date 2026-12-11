import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import {
  availabilityHangup,
  callRouteErrorIsTerminal, callRouteErrorIsUnavailable,
  startCallRouteDiscovery, startCallRouteSettlement, useCallController,
} from './useCallController.js';

test('F27 unknown availability never hangs up an established call; only an explicit disable does', () => {
  assert.equal(availabilityHangup(null), null);
  assert.equal(availabilityHangup(undefined), null);
  assert.equal(availabilityHangup(true), null);
  assert.equal(availabilityHangup(false), 'availability_disabled');
});

const flush = () => new Promise(resolve => setImmediate(resolve));

test('a confirmed direct hangup rechecks a briefly stale busy route and then stops', async () => {
  const replies = [{ busy: true }, { busy: true }, { busy: false }];
  const published = [], timers = [];
  const stop = startCallRouteSettlement({
    read: async () => replies.shift(),
    publish: value => published.push(value),
    schedule: (callback, delay) => { timers.push({ callback, delay }); return timers.length; },
    cancel: () => {},
  });
  await flush();
  assert.deepEqual(published, [{ busy: true }]);
  const first = timers.shift();
  assert.equal(first.delay, 700);
  first.callback(); await flush();
  assert.deepEqual(published, [{ busy: true }, { busy: true }]);
  const second = timers.shift();
  assert.equal(second.delay, 1800);
  second.callback(); await flush();
  assert.deepEqual(published, [{ busy: true }, { busy: true }, { busy: false }]);
  assert.equal(timers.length, 0);
  stop();
});

test('idle Call route discovery resumes when a reload starts in the background', async () => {
  const listeners=new Map();
  const environment={
    document:{
      visibilityState:'hidden',
      addEventListener:(name,listener)=>listeners.set(name,listener),
      removeEventListener:(name,listener)=>{if(listeners.get(name)===listener)listeners.delete(name);},
    },
    addEventListener:(name,listener)=>listeners.set(name,listener),
    removeEventListener:(name,listener)=>{if(listeners.get(name)===listener)listeners.delete(name);},
    setTimeout:()=>1,
    clearTimeout:()=>{},
  };
  let refreshes=0;
  const stop=startCallRouteDiscovery(()=>{refreshes++;},{environment});
  await flush();
  assert.equal(refreshes,0,'a hidden reload must not issue a route request');
  environment.document.visibilityState='visible';
  listeners.get('visibilitychange')();
  await flush();
  assert.equal(refreshes,1,'the first foreground transition must discover the route');
  stop();
  environment.document.visibilityState='hidden';
  environment.document.visibilityState='visible';
  assert.equal(listeners.has('visibilitychange'),false);
});

test('idle Call route discovery retries a transient HASHI outage without a reload', async () => {
  const listeners = new Map(), timers = [];
  const environment = {
    document: {
      visibilityState: 'visible',
      addEventListener: (name, listener) => listeners.set(name, listener),
      removeEventListener: (name, listener) => { if (listeners.get(name) === listener) listeners.delete(name); },
    },
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name, listener) => { if (listeners.get(name) === listener) listeners.delete(name); },
    setTimeout: (callback, delay) => { const timer = { callback, delay }; timers.push(timer); return timer; },
    clearTimeout: timer => { const index = timers.indexOf(timer); if (index >= 0) timers.splice(index, 1); },
  };
  let attempts = 0;
  const stop = startCallRouteDiscovery(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('hashi_restarting');
    return true;
  }, { environment, interval: 5_000 });
  await flush();
  assert.equal(attempts, 1);
  assert.equal(timers.length, 1, 'a failed route read must schedule recovery');
  assert.equal(timers[0].delay, 5_000);
  timers.shift().callback();
  await flush();
  assert.equal(attempts, 2, 'the route must recover without visibility or reload events');
  stop();
});

test('Call route discovery distinguishes terminal Session failures from transient outages', () => {
  assert.equal(callRouteErrorIsTerminal(Object.assign(new Error('call_failed'), { status: 403 })), true);
  assert.equal(callRouteErrorIsTerminal(new Error('call_auth_required')), true);
  assert.equal(callRouteErrorIsTerminal(new Error('call_generation_changed')), true);
  assert.equal(callRouteErrorIsTerminal(new Error('hashi_restarting')), false);
  assert.equal(callRouteErrorIsTerminal(Object.assign(new Error('call_failed'), { status: 503 })), false);
  // A missing server-side target is recoverable: HASHI can start offering it
  // with no local change, so the controller re-probes it a bounded number of
  // times instead of treating the scope as dead. Other conflicts ask for a new
  // scope and stay terminal.
  assert.equal(callRouteErrorIsTerminal(Object.assign(new Error('call_target_unavailable'), { status: 409 })), false);
  assert.equal(callRouteErrorIsTerminal(Object.assign(new Error('call_scope_changed'), { status: 409 })), true);
  assert.equal(callRouteErrorIsTerminal(Object.assign(new Error('call_configuration_changed'), { status: 409 })), true);
  assert.equal(callRouteErrorIsTerminal(Object.assign(new Error('call_failed'), { status: 409 })), true);
  assert.equal(callRouteErrorIsUnavailable(
    Object.assign(new Error('call_target_unavailable'), { status: 409 }),
  ), true);
  assert.equal(callRouteErrorIsUnavailable(Object.assign(new Error('call_failed'), { status: 503 })), false);
});

test('a terminal idle route rejection stops retrying until the Session scope changes', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test', pretendToBeVisual: true });
  const timers = new Map(), requests = [];
  let timerId = 0;
  const nativeSetTimeout = globalThis.setTimeout;
  const changes = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true,
    setTimeout: (callback, interval) => {
      const id = ++timerId;
      timers.set(id, { callback: () => { timers.delete(id); return callback(); }, interval });
      return id;
    },
    clearTimeout: id => timers.delete(id),
    fetch: async (path, init = {}) => {
      requests.push(path);
      if (String(path).startsWith('/api/call/availability')) return Response.json({ enabled: true });
      return new Response(JSON.stringify({ ok:false, error_code:'call_auth_required' }), {
        status:403, headers:{ 'content-type':'application/json' },
      });
    },
  };
  const saved = Object.fromEntries(Object.keys(changes).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(changes)) Object.defineProperty(globalThis, key, { value, configurable:true, writable:true });
  const props = { connectionId:'local', connectionScope:'scope-a', activeAgentId:'a', agents:[{ id:'a' }],
    states:{ a:{ sessionId:'session-a', contextGeneration:1 } }, readOnly:false, refreshMode:'normal' };
  function Probe() { useCallController(props); return null; }
  const root = createRoot(document.getElementById('root'));
  try {
    await act(async () => root.render(React.createElement(Probe)));
    await act(async () => { await new Promise(resolve => nativeSetTimeout(resolve, 30)); });
    assert.equal(requests.filter(path => path === '/api/call/operation').length, 1);
    // Other owners may also schedule a 5s timer (for example telemetry).
    // Execute those timers and verify the observable route request is not repeated.
    const dueTimers = [...timers.values()].filter(value => value.interval === 5_000);
    await act(async () => { for (const timer of dueTimers) timer.callback(); });
    await act(async () => { await new Promise(resolve => nativeSetTimeout(resolve, 30)); });
    assert.equal(requests.filter(path => path === '/api/call/operation').length, 1,
      'terminal route discovery does not retry');
  } finally {
    await act(async () => root.unmount());
    for (const key of Object.keys(changes)) {
      if (saved[key]) Object.defineProperty(globalThis, key, saved[key]); else delete globalThis[key];
    }
    dom.window.close();
  }
});

test('disabled calls do no short route polling; power/visibility changes preserve idle state', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test', pretendToBeVisual: true });
  const timers = new Map();
  const requests = [];
  let timerId = 0, current, renders = 0;
  const nativeSetTimeout = globalThis.setTimeout;
  const changes = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true,
    setTimeout: (callback, interval) => {
      const id = ++timerId;
      timers.set(id, { callback: () => { timers.delete(id); return callback(); }, interval });
      return id;
    },
    clearTimeout: id => timers.delete(id),
    fetch: async path => { requests.push(path); return Response.json({ enabled: false }); },
  };
  const saved = Object.fromEntries(Object.keys(changes).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(changes)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const props = { connectionId: 'local', connectionScope: 'scope-a', activeAgentId: 'a', agents: [{ id: 'a' }],
    states: { a: { sessionId: 'session-a', contextGeneration: 1 } }, readOnly: false };
  function Probe({ refreshMode }) { renders++; current = useCallController({ ...props, refreshMode }); return null; }
  const root = createRoot(document.getElementById('root'));
  const settle = () => act(async () => { await new Promise(resolve => nativeSetTimeout(resolve, 15)); });
  const visibility = state => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    document.dispatchEvent(new dom.window.Event('visibilitychange'));
  };
  try {
    await act(async () => root.render(React.createElement(Probe, { refreshMode: 'normal' }))); await settle();
    assert.equal(current.enabled, false);
    assert.deepEqual([...timers.values()].map(value => value.interval), [120_000]);
    const before = renders, route = current.route;
    await act(async () => { for (const timer of timers.values()) await timer.callback(); }); await settle();
    assert.equal(current.route, route); assert.equal(renders, before);
    assert.ok(requests.every(path => {
      const url = new URL(path, 'https://workbench.test');
      return url.pathname === '/api/call/availability' && url.searchParams.get('connection_id') === 'local';
    }));
    await act(async () => root.render(React.createElement(Probe, { refreshMode: 'power' }))); await settle();
    assert.deepEqual([...timers.values()].map(value => value.interval), [300_000]);
    await act(async () => visibility('hidden'));
    assert.equal(timers.size, 0);
    const hiddenCount = requests.length;
    await settle(); assert.equal(requests.length, hiddenCount);
    await act(async () => visibility('visible')); await settle();
    assert.equal(requests.length, hiddenCount + 1);
  } finally {
    await act(async () => root.unmount());
    for (const key of Object.keys(changes)) {
      if (saved[key]) Object.defineProperty(globalThis, key, saved[key]); else delete globalThis[key];
    }
    dom.window.close();
  }
});

test('W20: failed /api/call/availability poll marks verified state stale instead of swallowing error silently', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://workbench.test', pretendToBeVisual: true });
  const nativeSetTimeout = globalThis.setTimeout;
  let failProbe = false;
  let current = null;
  let timerId = 0;
  const timers = new Map();
  const changes = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true,
    setTimeout: (callback, interval) => {
      const id = ++timerId;
      timers.set(id, { callback: () => { timers.delete(id); return callback(); }, interval });
      return id;
    },
    clearTimeout: id => timers.delete(id),
    fetch: async (url) => {
      if (String(url).includes('/api/call/availability') && failProbe) throw new Error('network_down');
      if (String(url).includes('/api/call/availability')) return Response.json({ enabled: true });
      return Response.json({ route: 'phone', camera_available: false });
    },
  };
  const saved = Object.fromEntries(Object.keys(changes).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, v] of Object.entries(changes)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  const props = { connectionId: 'local', connectionScope: 'scope-a', activeAgentId: 'a', agents: [{ id: 'a' }],
    states: { a: { sessionId: 'session-a', contextGeneration: 1 } }, readOnly: false };
  function Probe() { current = useCallController(props); return null; }
  const root = createRoot(document.getElementById('root'));
  try {
    await act(async () => root.render(React.createElement(Probe)));
    await act(async () => { await new Promise(r => nativeSetTimeout(r, 15)); });
    assert.equal(current.enabled, true);
    assert.equal(current.availabilityState.status, 'verified');
    assert.equal(current.availabilityState.error, null);

    failProbe = true;
    await act(async () => { for (const timer of timers.values()) await timer.callback(); });
    await act(async () => { await new Promise(r => nativeSetTimeout(r, 15)); });
    assert.equal(current.availabilityState.status, 'stale');
    assert.equal(current.availabilityState.error, 'network_down');
  } finally {
    await act(async () => root.unmount());
    for (const k of Object.keys(changes)) {
      if (saved[k]) Object.defineProperty(globalThis, k, saved[k]); else delete globalThis[k];
    }
    dom.window.close();
  }
});

// A 409 `call_target_unavailable` can clear on the server alone, so the scope
// gets a bounded number of re-probes and then falls silent instead of probing
// on a timer; a terminal conflict or Session failure keeps one probe, and
// transient outages keep the ordinary retry. Returning to the tab re-arms an
// exhausted budget.
const probeProps = agentId => ({
  connectionId: 'local', connectionScope: 'scope-a', activeAgentId: agentId,
  agents: [{ id: 'a' }, { id: 'b' }],
  states: { a: { sessionId: 'session-a', contextGeneration: 1 },
    b: { sessionId: 'session-b', contextGeneration: 1 } },
  readOnly: false, refreshMode: 'normal',
});

const json = (status, body) => new Response(JSON.stringify(body),
  { status, headers: { 'content-type': 'application/json' } });

async function withCallProbe(respond, body) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test', pretendToBeVisual: true });
  const timers = new Map(), requests = [];
  let timerId = 0, current = null, clock = 0;
  const nativeSetTimeout = globalThis.setTimeout;
  const changes = {
    window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true,
    setTimeout: (callback, interval) => {
      const id = ++timerId;
      timers.set(id, { due: clock + Number(interval || 0), interval,
        callback: () => { timers.delete(id); return callback(); } });
      return id;
    },
    clearTimeout: id => timers.delete(id),
    fetch: async (path, init = {}) => {
      requests.push({ path, body: init.body ? JSON.parse(init.body) : null, at: clock });
      if (String(path).startsWith('/api/call/availability')) return Response.json({ enabled: true });
      return respond(init.body ? JSON.parse(init.body) : null);
    },
  };
  const saved = Object.fromEntries(Object.keys(changes).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(changes)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const root = createRoot(dom.window.document.getElementById('root'));
  const settle = () => act(async () => { await new Promise(resolve => nativeSetTimeout(resolve, 30)); });
  // Every pending timer, repeatedly: 120s availability ticks make each round
  // two simulated minutes, so a handful of rounds covers the five-minute window.
  const drain = async rounds => {
    for (let round = 0; round < rounds; round += 1) {
      await act(async () => { for (const timer of [...timers.values()]) await timer.callback(); });
      await settle();
    }
  };
  // Fire the single earliest-due timer, advancing the fake clock to its due
  // time: expiry order, not "every pending timer at once".
  const tickNext = async () => {
    let nextId = null, nextDue = Infinity;
    for (const [id, timer] of timers) if (timer.due < nextDue) { nextDue = timer.due; nextId = id; }
    if (nextId === null) return false;
    clock = nextDue;
    const timer = timers.get(nextId);
    await act(async () => { await timer.callback(); });
    await settle();
    return true;
  };
  const render = async props => {
    function Probe() { current = useCallController(props); return null; }
    await act(async () => root.render(React.createElement(Probe)));
    await settle();
  };
  const visibility = state => {
    Object.defineProperty(dom.window.document, 'visibilityState', { value: state, configurable: true });
    dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'));
  };
  const routeProbes = () => requests.filter(request => request.path === '/api/call/operation');
  const routeProbeTimes = () => routeProbes().map(request => Math.round(request.at / 1_000));
  try {
    await body({ render, drain, tickNext, settle, routeProbes, routeProbeTimes, timers, visibility, window: dom.window,
      get current() { return current; } });
  } finally {
    await act(async () => root.unmount());
    for (const key of Object.keys(changes)) {
      if (saved[key]) Object.defineProperty(globalThis, key, saved[key]); else delete globalThis[key];
    }
    dom.window.close();
  }
}

test('a target the server does not offer is re-probed a bounded number of times, then falls silent', async () => {
  await withCallProbe(() => json(409, { ok: false, error_code: 'call_target_unavailable' }),
    async ctx => {
      await ctx.render(probeProps('a'));
      assert.equal(ctx.routeProbes().length, 1, 'the first probe is the only route request');
      const sent = ctx.routeProbes()[0].body;
      assert.equal(sent.operation, 'route');
      assert.equal(sent.agent_id, 'a');
      assert.equal(sent.session_id, 'session-a');
      assert.equal(ctx.current.route, null);
      await ctx.drain(3); // the 5s, 30s and 2m re-probes, one per round
      assert.equal(ctx.routeProbes().length, 4, 'the recoverable conflict is re-probed, then the budget expires');
      await ctx.drain(6); // another ten simulated minutes of every pending timer
      assert.equal(ctx.routeProbes().length, 4, 'an unresolvable scope never becomes a permanent probe');
    });
});

test('a target HASHI has not configured yet recovers in the same scope without a remount', async () => {
  let probes = 0;
  await withCallProbe(() => {
    probes += 1;
    return probes === 1
      ? json(409, { ok: false, error_code: 'call_target_unavailable' })
      : json(200, { ok: true, route: 'call', call_ready: true, camera_available: false });
  }, async ctx => {
    await ctx.render(probeProps('a'));
    assert.equal(ctx.routeProbes().length, 1);
    assert.equal(ctx.current.route, null);
    await ctx.drain(1); // the first bounded re-probe answers route=call
    assert.equal(ctx.routeProbes().length, 2, 'the same Agent and Session re-probe the recovered target');
    assert.equal(ctx.current.route?.route, 'call');
    await ctx.drain(1);
    assert.equal(ctx.current.route?.route, 'call', 'a resolved route keeps the ordinary idle reconcile');
  });
});

test('regaining the tab re-arms the budget once the target appears', async () => {
  let available = false;
  await withCallProbe(() => (available
    ? json(200, { ok: true, route: 'call', call_ready: true, camera_available: false })
    : json(409, { ok: false, error_code: 'call_target_unavailable' })),
  async ctx => {
    await ctx.render(probeProps('a'));
    await ctx.drain(3);
    assert.equal(ctx.routeProbes().length, 4, 'the bounded budget is spent');
    await ctx.drain(4);
    assert.equal(ctx.routeProbes().length, 4, 'the quiet scope issues no further timed probe');
    available = true;
    await act(async () => { ctx.window.dispatchEvent(new ctx.window.Event('focus')); });
    await ctx.settle();
    assert.equal(ctx.routeProbes().length, 5, 'regaining the tab re-arms one probe');
    assert.equal(ctx.current.route?.route, 'call');
    await ctx.drain(1);
    assert.equal(ctx.routeProbes().length, 6, 'polling resumes once the scope recovers');
    assert.equal(ctx.current.route?.route, 'call');
  });
});

test('switching to an Agent that supports /call probes again and restores the route', async () => {
  await withCallProbe(request => (request?.agent_id === 'b'
    ? json(200, { ok: true, route: 'call', call_ready: true, camera_available: false })
    : json(409, { ok: false, error_code: 'call_target_unavailable' })),
  async ctx => {
    await ctx.render(probeProps('a'));
    assert.equal(ctx.routeProbes().length, 1);
    await ctx.drain(2);
    const retried = ctx.routeProbes();
    assert.ok(retried.length > 1, 'the missing target is re-probed before the budget expires');
    assert.ok(retried.every(probe => probe.body.agent_id === 'a'),
      're-probes stay on the rejected Agent scope');
    assert.equal(ctx.current.route, null);
    await ctx.render(probeProps('b'));
    const switched = ctx.routeProbes();
    assert.equal(switched[switched.length - 1].body.agent_id, 'b', 'a new Agent scope probes for itself');
    assert.equal(ctx.current.route?.route, 'call');
    // A resolved route keeps the ordinary idle reconcile (it must notice calls
    // started by another client); only rejected scopes go quiet.
    await ctx.drain(1);
    assert.equal(ctx.current.route?.route, 'call');
  });
});

test('a transient route failure still retries until the route answers', async () => {
  let attempts = 0;
  await withCallProbe(() => {
    attempts += 1;
    return attempts === 1
      ? json(503, { ok: false, error_code: 'hashi_restarting' })
      : json(200, { ok: true, route: 'call', call_ready: true, camera_available: false });
  }, async ctx => {
    await ctx.render(probeProps('a'));
    assert.equal(ctx.routeProbes().length, 1);
    assert.equal(ctx.current.route, null);
    await ctx.drain(1); // the normal-mode 5s route retry
    assert.equal(ctx.routeProbes().length, 2, 'a transient outage still recovers by polling');
    assert.equal(ctx.current.route?.route, 'call');
  });
});

// Review round 2: fire timers in expiry order, so an ordinary poll that lands on
// the same tick cannot top up the bounded re-probe budget.
test('a pending re-probe silences the cadence poll instead of adding a fifth 409', async () => {
  await withCallProbe(() => json(409, { ok: false, error_code: 'call_target_unavailable' }),
    async ctx => {
      await ctx.render(probeProps('a'));
      for (let step = 0; step < 40; step += 1) if (!(await ctx.tickNext())) break;
      assert.deepEqual(ctx.routeProbeTimes(), [0, 5, 35, 155],
        'exactly the first probe plus the three backoff steps, never a second probe on one poll tick');
      assert.equal(ctx.routeProbes().length, 4);
      assert.equal(ctx.current.route, null);
    });
});

test('a terminal 409 keeps its single probe when the tab regains focus', async () => {
  await withCallProbe(() => json(409, { ok: false, error_code: 'call_scope_changed' }),
    async ctx => {
      await ctx.render(probeProps('a'));
      assert.equal(ctx.routeProbes().length, 1, 'a deterministic conflict is probed once');
      for (let step = 0; step < 4; step += 1) if (!(await ctx.tickNext())) break;
      assert.equal(ctx.routeProbes().length, 1, 'a terminal scope is never re-probed on a timer');
      await act(async () => { ctx.window.dispatchEvent(new ctx.window.Event('focus')); });
      await ctx.settle();
      assert.equal(ctx.routeProbes().length, 1, 'regaining the tab does not re-probe a terminal scope');
      await act(async () => {
        ctx.window.document.dispatchEvent(new ctx.window.Event('visibilitychange'));
      });
      await ctx.settle();
      assert.equal(ctx.routeProbes().length, 1, 'becoming visible again does not re-probe it either');
      assert.equal(ctx.current.route, null);
    });
});

test('a transient failure inside a re-probe is retried by the ordinary poll', async () => {
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  let attempts = 0;
  try {
    await withCallProbe(() => {
      attempts += 1;
      if (attempts === 1) return json(409, { ok: false, error_code: 'call_target_unavailable' });
      if (attempts === 2) return json(503, { ok: false, error_code: 'hashi_restarting' });
      return json(200, { ok: true, route: 'call', call_ready: true, camera_available: false });
    }, async ctx => {
      await ctx.render(probeProps('a'));
      assert.equal(ctx.routeProbes().length, 1);
      // Tick in expiry order until the recovered route lands: the 5s re-probe
      // answers 503, and the ordinary poll picks the retry up from there.
      let ticks = 0;
      while (ctx.current.route === null && ticks < 6) {
        if (!(await ctx.tickNext())) break;
        ticks += 1;
      }
      assert.deepEqual(unhandled, [], 'a transient re-probe failure never escapes as an unhandled rejection');
      assert.deepEqual(ctx.routeProbeTimes(), [0, 5, 5], 'the 503 re-probe is retried by the ordinary poll');
      assert.equal(ctx.current.route?.route, 'call');
    });
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});
// Review round 3: display work pauses hidden, so a hidden tab must not spend the
// bounded re-probe budget in the background. The owed step waits and is spent
// as soon as the tab is visible again; the budget stays bounded either way.
test('a hidden tab owes its re-probe instead of spending the budget in the background', async () => {
  await withCallProbe(() => json(409, { ok: false, error_code: 'call_target_unavailable' }),
    async ctx => {
      await ctx.render(probeProps('a'));
      assert.equal(ctx.routeProbes().length, 1, 'the first probe is the only route request');
      await act(async () => { ctx.visibility('hidden'); });
      await ctx.settle();
      for (let step = 0; step < 20; step += 1) if (!(await ctx.tickNext())) break;
      assert.equal(ctx.routeProbes().length, 1, 'a hidden tab issues no background route request');
      await act(async () => { ctx.visibility('visible'); });
      await ctx.settle();
      assert.equal(ctx.routeProbes().length, 2, 'becoming visible spends the owed step');
      // The 5s cadence ticks consume one step each; 80 steps reach the 150s mark.
      for (let step = 0; step < 80; step += 1) if (!(await ctx.tickNext())) break;
      assert.equal(ctx.routeProbes().length, 4, 'the budget stays bounded across the pause');
      assert.equal(ctx.current.route, null);
    });
});

test('a rejected probe that answers while the tab is hidden is spent on return', async () => {
  let release;
  const gate = new Promise(resolve => { release = () => resolve(); });
  let probes = 0;
  await withCallProbe(async () => {
    probes += 1;
    if (probes === 1) await gate;
    return json(409, { ok: false, error_code: 'call_target_unavailable' });
  }, async ctx => {
    await ctx.render(probeProps('a'));
    assert.equal(ctx.routeProbes().length, 1);
    await act(async () => { ctx.visibility('hidden'); });
    await ctx.settle();
    // The 409 lands while the tab is hidden: the step is owed, never armed.
    await act(async () => { release(); });
    await ctx.settle();
    for (let step = 0; step < 20; step += 1) if (!(await ctx.tickNext())) break;
    assert.equal(ctx.routeProbes().length, 1, 'the hidden answer does not schedule a background probe');
    await act(async () => { ctx.visibility('visible'); });
    await ctx.settle();
    assert.equal(ctx.routeProbes().length, 2, 'the owed step is spent on return');
  });
});
