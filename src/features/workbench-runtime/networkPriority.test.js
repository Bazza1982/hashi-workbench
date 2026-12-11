import assert from 'node:assert/strict';
import test from 'node:test';

import { RequestPriorityScheduler } from './networkPriority.js';

test('foreground preempts and resumes a safe background read without losing its result', async () => {
  let reads = 0, aborted = 0;
  const events = [];
  const scheduler = new RequestPriorityScheduler((input, init) => {
    if (input === 'foreground') {
      events.push('foreground');
      return Promise.resolve(new Response('{}'));
    }
    reads += 1;
    events.push('read-' + reads);
    if (reads > 1) return Promise.resolve(new Response('{}'));
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        aborted += 1;
        reject(init.signal.reason);
      }, { once: true });
    });
  });
  const background = scheduler.background('background');
  await Promise.resolve();
  await scheduler.foreground('foreground');
  await background;
  assert.equal(aborted, 1);
  assert.equal(reads, 2);
  assert.deepEqual(events, ['read-1', 'foreground', 'read-2']);
  scheduler.dispose();
});

test('a foreground request never aborts or replays an in-flight background write', async () => {
  const events = [];
  let releaseBg;
  let aborted = false;
  const scheduler = new RequestPriorityScheduler((input, init) => {
    events.push(`${input}:start:${init.priority}`);
    if (input === 'foreground') {
      events.push('foreground:finish');
      return Promise.resolve(new Response('{}'));
    }
    if (input === 'background-1') {
      init.signal.addEventListener('abort', () => { aborted = true; }, { once: true });
      return new Promise((resolve) => {
        releaseBg = () => {
          events.push('background-1:finish');
          resolve(new Response('{}'));
        };
      });
    }
    events.push(`${input}:finish`);
    return Promise.resolve(new Response('{}'));
  });

  const bg1 = scheduler.background('background-1', { method: 'POST', body: 'update' });
  await Promise.resolve();
  await scheduler.foreground('foreground');
  assert.equal(aborted, false, 'foreground must not abort an already in-flight background transfer');
  releaseBg();
  await bg1;
  assert.deepEqual(events, [
    'background-1:start:low',
    'foreground:start:high',
    'foreground:finish',
    'background-1:finish',
  ]);
});

test('cancelling a preempted read removes it from the queue instead of replaying it', async () => {
  let readStarts = 0, releaseForeground;
  const scheduler = new RequestPriorityScheduler((input, init) => {
    if (input === 'foreground') return new Promise(resolve => { releaseForeground = resolve; });
    readStarts += 1;
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
    });
  });
  const controller = new AbortController();
  const background = scheduler.background('background', { signal: controller.signal });
  const rejected = assert.rejects(background);
  await Promise.resolve();
  const foreground = scheduler.foreground('foreground');
  controller.abort(new Error('cancelled by caller'));
  await rejected;
  releaseForeground(new Response('{}'));
  await foreground;
  await Promise.resolve();
  assert.equal(readStarts, 1);
  scheduler.dispose();
});

test('queued background work waits until all foreground requests finish', async () => {
  const events = [];
  let release;
  const scheduler = new RequestPriorityScheduler((input) => {
    events.push(input);
    if (input === 'foreground') return new Promise(resolve => { release = resolve; });
    return Promise.resolve(new Response('{}'));
  });

  const foreground = scheduler.foreground('foreground');
  const background = scheduler.background('background');
  await Promise.resolve();
  assert.deepEqual(events, ['foreground']);
  release(new Response('{}'));
  await foreground;
  await background;
  assert.deepEqual(events, ['foreground', 'background']);
});

test('background scheduler permits bounded concurrent background fetches instead of single-file blocking', async () => {
  const started = [];
  const resolvers = [];
  const scheduler = new RequestPriorityScheduler((input) => {
    started.push(input);
    return new Promise((resolve) => resolvers.push(() => resolve(new Response('{}'))));
  }, { maxBackgroundConcurrency: 2 });

  const a = scheduler.background('bg-a');
  const b = scheduler.background('bg-b');
  const c = scheduler.background('bg-c');
  await Promise.resolve();
  assert.deepEqual(started, ['bg-a', 'bg-b']);
  resolvers[0]();
  await a;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ['bg-a', 'bg-b', 'bg-c']);
  resolvers[1]();
  resolvers[2]();
  await Promise.all([b, c]);
});
