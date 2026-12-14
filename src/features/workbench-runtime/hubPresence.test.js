import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { watchHubPresence } from './hubPresence.js';
import { hubPresenceText } from '../workbench-shell/hubPresenceText.js';

function fixture(t) {
  const win = new EventTarget(), doc = new EventTarget(), requests = [], states = [];
  const stop = watchHubPresence({
    win, doc, onState: value => states.push(value), home: () => states.push('home'),
    fetcher(url, {signal}) {
      const response = Promise.withResolvers();
      requests.push({url, signal, ...response});
      return response.promise;
    },
  });
  t.after(stop);
  return {win, doc, requests, states, async reply(state, generation = 1) {
    requests.at(-1).resolve(Response.json({state, generation}));
    await turn();
  }};
}

test('a network error does not claim pause, a confirmed pause returns home once', async t => {
  const f = fixture(t);
  f.requests[0].reject(new Error('offline'));
  await turn();
  assert.deepEqual(f.states, ['reconnecting']);
  f.win.dispatchEvent(new Event('online'));
  await f.reply('pausing');
  assert.equal(f.states.at(-1), 'pausing');
  f.doc.dispatchEvent(new Event('visibilitychange'));
  await f.reply('paused');
  f.win.dispatchEvent(new Event('online'));
  assert.deepEqual(f.states.slice(-2), ['paused', 'home']);
  assert.equal(f.requests.length, 3);
});

test('foreground rechecks invalidate stale replies and fence replacement runs', async t => {
  const f = fixture(t);
  await f.reply('running');
  f.win.dispatchEvent(new Event('online'));
  const stale = f.requests.at(-1);
  f.doc.hidden = true;
  f.doc.dispatchEvent(new Event('visibilitychange'));
  assert.ok(stale.signal.aborted);
  f.doc.hidden = false;
  f.doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(f.states.at(-1), 'checking');
  await f.reply('running', 2);
  stale.resolve(Response.json({state:'running',generation:1}));
  await turn();
  assert.equal(f.states.at(-1), 'changed');
});

test('temporary unavailability, empty credit and expired session remain distinct', async t => {
  for (const state of ['empty','signed-out','unavailable']) {
    const f = fixture(t);
    await f.reply(state);
    assert.deepEqual(f.states,[state]);
    assert.ok(hubPresenceText('zh-CN')[state]);
    assert.notEqual(hubPresenceText('zh-CN')[state],hubPresenceText('en')[state]);
  }
});

test('old gateways leave standalone behavior in place and unmount cancels pending checks', async t => {
  const f = fixture(t);
  f.requests[0].resolve(new Response(null,{status:404}));
  await turn();
  f.win.dispatchEvent(new Event('offline'));
  assert.deepEqual(f.states,[null]);
  const live = fixture(t);
  live.win.dispatchEvent(new Event('pagehide'));
  assert.equal(live.requests[0].signal.aborted,true);
  live.win.dispatchEvent(Object.assign(new Event('pageshow'),{persisted:true}));
  await live.reply('running');
  assert.equal(live.states.at(-1),null);
});
