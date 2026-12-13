import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ConversationPreviewCoordinator,
  ConversationPreviewStore,
} from './conversation_preview_index.js';

function temporaryStore(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-preview-index-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return new ConversationPreviewStore({ stateDir: root, ...options });
}

test('preview index persists admitted commentary across reopen and excludes disabled presentations', t => {
  const store = temporaryStore(t);
  const agent = {id:'agent-a',session_id:'session-a',context_generation:1};
  const projection = {session_id:'session-a',context_generation:1,offset:1,messages:[
    {role:'assistant',content:'💬 Public progress',presentation_enabled:true,presentation_only:true,channel:'commentary',
      timestamp:'2026-11-11T00:01:00Z'},
    {role:'assistant',content:'💬 Disabled progress',presentation_only:true,channel:'commentary',
      presentation_enabled:false,timestamp:'2026-11-11T00:02:00Z'},
  ]};
  store.observe('scope-a',agent,projection,{snapshot:true});
  assert.equal(store.read('scope-a').previews['agent-a'].preview,'Public progress');
  for (const [index, fields] of [
    {channel:'thinking'}, {channel:'control'}, {channel:'hidden'}, {kind:'thinking'},
    {channel:'commentary'}, {presentation_channel:'control'},
    {channel:'commentary',presentation_enabled:true,delivery_class:'internal'},
    {channel:'commentary',admitted_to_workbench:true,hidden:true},
    {channel:'commentary',presentation_enabled:true,admitted_to_workbench:false},
  ].entries()) {
    store.observe('scope-a',agent,{offset:index+2,messages:[{role:'assistant',content:'Private work',
      timestamp:'2026-11-11T00:03:00Z',...fields}]});
    assert.equal(store.read('scope-a').previews['agent-a'].preview,'Public progress',JSON.stringify(fields));
  }
  const reopened = new ConversationPreviewStore({filePath:store.filePath});
  assert.equal(reopened.read('scope-a').previews['agent-a'].timestamp,'2026-11-11T00:01:00.000Z');
  const legacy = JSON.parse(fs.readFileSync(store.filePath,'utf8'));
  legacy.schema_version = 1; // Previous versions silently defaulted absent admission to true.
  fs.writeFileSync(store.filePath,JSON.stringify(legacy));
  assert.deepEqual(new ConversationPreviewStore({filePath:store.filePath}).read('scope-a').previews,{});
  assert.deepEqual(reopened.read('other-scope').previews,{});
});

test('preview index persists only the latest useful conversation summary per Workbench scope', (t) => {
  let now = 1_800_000_000_000;
  const store = temporaryStore(t, { now: () => now });
  const agent = { id: 'agent-a', session_id: 'catalog-session-a', context_generation: 2,
    transcript_generation: 'transcript-a' };
  assert.equal(store.observe('scope-a', agent, {
    session_id: 'session-a', context_generation: 2, transcript_generation: 'transcript-a', offset: 42,
    messages: [
      { role: 'user', content: 'new question', request_id: 'request-a', session_id: 'session-a',
        context_generation: 2, timestamp: '2026-10-14T04:00:10Z' },
      { role: 'assistant', content: 'final answer', request_id: 'request-a', session_id: 'session-a',
        context_generation: 2, channel: 'final', kind: 'final', timestamp: '2026-10-14T04:00:00Z' },
    ],
  }, { snapshot: true }), true);
  assert.deepEqual(store.read('scope-a', ['agent-a']).previews['agent-a'], {
    indexed: true, receipt_only: false, receipt_sender: null, preview: 'final answer', role: 'assistant', timestamp: '2026-10-14T04:00:00.000Z',
    time: Date.parse('2026-10-14T04:00:00Z'), message_ref: null, session_id: 'session-a',
    context_generation: 2, transcript_generation: 'transcript-a',
  });
  assert.equal(store.matchesAgent('scope-a', agent), true);
  assert.equal(Object.hasOwn(store.read('scope-a').previews['agent-a'], 'agent_session_id'), false);

  const reopened = new ConversationPreviewStore({ filePath: store.filePath, now: () => now });
  assert.equal(reopened.read('scope-a').previews['agent-a'].preview, 'final answer');
  assert.deepEqual(reopened.read('scope-a', []).previews, {});
  assert.deepEqual(reopened.read('scope-b').previews, {});

  now += 1;
  reopened.observe('scope-a', agent, { offset: 54, messages: [
    { role: 'user', content: 'next request', request_id: 'request-b', session_id: 'session-a',
      context_generation: 2, timestamp: '2026-10-14T04:01:00Z' },
  ] });
  assert.equal(reopened.read('scope-a').previews['agent-a'].preview, 'next request');
  now += 1;
  reopened.observe('scope-a', agent, { session_id: 'session-a', context_generation: 2,
    transcript_generation: 'transcript-a', offset: 0, messages: [] }, { snapshot: true });
  assert.equal(reopened.read('scope-a').previews['agent-a'].preview, '');
});

test('normal preview discovery is serial, incremental and checks quiet conversations every five seconds', async (t) => {
  let now = 1_800_000_000_000;
  const store = temporaryStore(t, { now: () => now });
  let active = 0;
  let maximumActive = 0;
  const reads = [];
  const coordinator = new ConversationPreviewCoordinator({
    store,
    now: () => now,
    delay: async () => {},
    readProjection: async ({ agent, entry }) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      reads.push({ agent: agent.id, offset: entry?.offset ?? null });
      await Promise.resolve();
      active -= 1;
      return { snapshot: !entry, payload: {
        session_id: `projection-${agent.id}`, context_generation: agent.context_generation,
        transcript_generation: agent.transcript_generation, offset: 10,
        messages: entry ? [] : [{ role: 'assistant', content: `preview ${agent.id}`,
          timestamp: '2026-10-14T04:00:00Z' }],
      } };
    },
  });
  const agents = ['a', 'b', 'c'].map(id => ({ id, isActive: true, session_id: `session-${id}`,
    context_generation: 1, transcript_generation: `transcript-${id}` }));

  coordinator.request({ scopeKey: 'scope', agents, mode: 'power' });
  await coordinator.waitForIdle();
  assert.equal(reads.length, 0, 'power mode never reads upstream transcripts');

  coordinator.request({ scopeKey: 'scope', agents, mode: 'normal' });
  await coordinator.waitForIdle();
  assert.equal(maximumActive, 1);
  assert.equal(reads.length, 3);
  assert.equal(store.read('scope').previews.b.preview, 'preview b');

  coordinator.request({ scopeKey: 'scope', agents, mode: 'normal' });
  await coordinator.waitForIdle();
  assert.equal(reads.length, 3, 'fresh previews do not create another pass');

  now += 5_001;
  coordinator.request({ scopeKey: 'scope', agents, mode: 'normal' });
  await coordinator.waitForIdle();
  assert.equal(reads.length, 6);
  assert.deepEqual(reads.slice(3).map(read => read.offset), [10, 10, 10]);
});

test('switching to power mode aborts the current refresh and drops the remaining queue', async (t) => {
  const store = temporaryStore(t);
  let reads = 0;
  const coordinator = new ConversationPreviewCoordinator({
    store,
    delay: async () => {},
    readProjection: ({ signal }) => {
      reads += 1;
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), {
          name: 'AbortError',
        })), { once: true });
      });
    },
  });
  const agents = ['a', 'b', 'c'].map(id => ({ id, isActive: true }));
  coordinator.request({ scopeKey: 'scope', agents, mode: 'normal' });
  coordinator.request({ scopeKey: 'scope', agents, mode: 'power' });
  await coordinator.waitForIdle();
  assert.equal(reads, 1);
  assert.deepEqual(coordinator.status('scope'), { refreshing: false, pending: 0 });
});

test('a late preview read cannot write through a newer epoch for the same connection', async (t) => {
  const store = temporaryStore(t);
  let releaseOld;
  const oldRead = new Promise((resolve) => { releaseOld = resolve; });
  let oldStarted = false;
  const coordinator = new ConversationPreviewCoordinator({
    store,
    delay: async () => {},
    readProjection: async ({ scopeKey }) => {
      if (scopeKey === 'connection-a:epoch-1') {
        oldStarted = true;
        return oldRead;
      }
      return { snapshot: true, payload: {
        session_id: 'session-a', context_generation: 1, offset: 10,
        messages: [{ role: 'assistant', content: 'new epoch', timestamp: '2026-10-21T00:00:00Z' }],
      } };
    },
  });
  const agent = { id: 'agent-a', isActive: true, session_id: 'session-a', context_generation: 1 };

  coordinator.request({ scopeKey: 'connection-a:epoch-1', agents: [agent], mode: 'normal' });
  while (!oldStarted) await new Promise(resolve => setImmediate(resolve));
  coordinator.request({ scopeKey: 'connection-a:epoch-2', agents: [agent], mode: 'normal' });
  releaseOld({ snapshot: true, payload: {
    session_id: 'session-a', context_generation: 1, offset: 10,
    messages: [{ role: 'assistant', content: 'old epoch', timestamp: '2026-10-20T00:00:00Z' }],
  } });
  await coordinator.waitForIdle();

  assert.deepEqual(store.read('connection-a:epoch-1').previews, {});
  assert.equal(store.read('connection-a:epoch-2').previews['agent-a'].preview, 'new epoch');
});

for (const mode of ['normal', 'high']) {
  test(mode + ' previews follow a new canonical primary without an Engine session change', async (t) => {
    let now = 1_800_000_000_000;
    const store = temporaryStore(t, { now: () => now });
    const original = { id: 'a', isActive: true, session_id: 'engine-stable', context_generation: 1,
      frontend_session_id: 'primary-a', frontend_context_generation: 1 };
    store.observe('scope', original, {
      session_id: 'primary-a', context_generation: 1, offset: 40, message_cursor: 8,
      messages: [{ role: 'assistant', content: 'previous primary reply',
        timestamp: '2026-10-21T00:00:00Z' }],
    }, { snapshot: true });
    const current = { ...original, frontend_session_id: 'primary-b', frontend_context_generation: 2 };
    now += 1;
    const reads = [];
    const coordinator = new ConversationPreviewCoordinator({ store, now: () => now,
      delay: async () => {}, readProjection: async ({ agent }) => {
        reads.push(agent.id);
        return { snapshot: true, payload: { session_id: 'primary-b', context_generation: 2,
          offset: 5, message_cursor: 1, messages: [{ role: 'assistant', content: 'current primary reply',
            timestamp: '2026-10-20T00:00:00Z' }] } };
      } });
    assert.equal(store.matchesAgent('scope', current), false,
      'a fresh cache for another primary is never current');
    coordinator.request({ scopeKey: 'scope', agents: [current], mode });
    await coordinator.waitForIdle();
    assert.deepEqual(reads, ['a'], 'primary changes bypass the ordinary freshness interval');
    assert.equal(store.read('scope').previews.a.preview, 'current primary reply');
    assert.equal(store.read('scope').previews.a.session_id, 'primary-b');
    assert.equal(store.matchesAgent('scope', current), true);
  });
}

test('observing a different canonical scope drops the previous summary and cursors', (t) => {
  const store = temporaryStore(t);
  const agent = { id: 'a', session_id: 'engine-stable', frontend_session_id: 'primary-a',
    frontend_context_generation: 1 };
  store.observe('scope', agent, { session_id: 'primary-a', context_generation: 1,
    offset: 100, message_cursor: 9, messages: [{ role: 'assistant', content: 'previous final',
      timestamp: '2026-10-21T00:00:00Z' }] }, { snapshot: true });
  const current = { ...agent, frontend_session_id: 'primary-b', frontend_context_generation: 1 };
  store.observe('scope', current, { session_id: 'primary-b', context_generation: 1,
    messages: [{ role: 'assistant', content: 'new session reply', timestamp: '2026-10-20T00:00:00Z' }] });
  assert.equal(store.read('scope').previews.a.preview, 'new session reply',
    'a newer timestamp in another Session cannot win');
  assert.equal(store.internal('scope', 'a').offset, null);
  assert.equal(store.internal('scope', 'a').message_cursor, null);
  store.observe('scope', { ...current, frontend_context_generation: 2 },
    { session_id: 'primary-b', context_generation: 2, messages: [] });
  assert.equal(store.read('scope').previews.a.preview, '', 'a reset cannot retain a prior-generation answer');
});

test('a newer primary fences a late preview read for the same Agent', async (t) => {
  const store = temporaryStore(t);
  let release;
  let started = false;
  const pending = new Promise(resolve => { release = resolve; });
  const coordinator = new ConversationPreviewCoordinator({
    store, delay: async () => {}, readProjection: async ({ agent }) => {
      if (agent.frontend_session_id === 'primary-a') {
        started = true;
        return pending;
      }
      return { snapshot: true, payload: {
        session_id: 'primary-b', context_generation: 1, offset: 1,
        messages: [{ role: 'assistant', content: 'new primary reply' }],
      } };
    },
  });
  const original = { id: 'a', session_id: 'engine-stable', frontend_session_id: 'primary-a',
    frontend_context_generation: 1 };
  coordinator.request({ scopeKey: 'scope', agents: [original], mode: 'high' });
  while (!started) await new Promise(resolve => setImmediate(resolve));
  coordinator.request({ scopeKey: 'scope', agents: [{ ...original, frontend_session_id: 'primary-b' }], mode: 'high' });
  release({ snapshot: true, payload: {
    session_id: 'primary-a', context_generation: 1, offset: 99,
    messages: [{ role: 'assistant', content: 'late old reply' }],
  } });
  await coordinator.waitForIdle();
  assert.equal(store.read('scope').previews.a.session_id, 'primary-b');
  assert.equal(store.read('scope').previews.a.preview, 'new primary reply');
});

test('a session change invalidates the five-second cooldown and broadcasts the new revision', async (t) => {
  const store = temporaryStore(t);
  let now = Date.now();
  let reads = 0;
  const changes = [];
  const coordinator = new ConversationPreviewCoordinator({
    store,
    now: () => now,
    delay: async () => {},
    onChange: change => changes.push(change),
    readProjection: async () => {
      reads += 1;
      return { snapshot: true, payload: {
        session_id: 'primary', context_generation: 1,
        messages: [{ role: 'assistant', content: `reply ${reads}` }],
      } };
    },
  });
  const agent = { id: 'a', isActive: true, session_id: 'primary', context_generation: 1 };
  coordinator.request({ scopeKey: 'scope', agents: [agent], mode: 'high' });
  await coordinator.waitForIdle();
  assert.equal(reads, 1);
  now += 1000;
  coordinator.request({ scopeKey: 'scope', agents: [agent], mode: 'high' });
  await coordinator.waitForIdle();
  assert.equal(reads, 1, 'the ordinary cooldown still suppresses an unchanged request');
  coordinator.invalidate('a');
  coordinator.request({ scopeKey: 'scope', agents: [agent], mode: 'high' });
  await coordinator.waitForIdle();
  assert.equal(reads, 2);
  assert.equal(changes.length, 2);
  assert.equal(changes.at(-1).agent_id, 'a');
  assert.equal(store.read('scope').previews.a.preview, 'reply 2');
});

test('a forced invalidation during an active same-session read queues one follow-up', async (t) => {
  const store = temporaryStore(t);
  let releaseFirst;
  const firstRead = new Promise((resolve) => { releaseFirst = resolve; });
  let reads = 0;
  const coordinator = new ConversationPreviewCoordinator({
    store,
    delay: async () => {},
    readProjection: async () => {
      reads += 1;
      if (reads === 1) return firstRead;
      return { snapshot: true, payload: {
        session_id: 'primary', context_generation: 1,
        messages: [{ role: 'assistant', content: 'fresh reply' }],
      } };
    },
  });
  const agent = { id: 'a', isActive: true, session_id: 'primary', context_generation: 1 };
  coordinator.request({ scopeKey: 'scope', agents: [agent], mode: 'high' });
  while (reads === 0) await new Promise((resolve) => setImmediate(resolve));
  coordinator.invalidate('a');
  coordinator.request({ scopeKey: 'scope', agents: [agent], mode: 'high' });
  assert.equal(reads, 1, 'the active read is not duplicated concurrently');
  releaseFirst({ snapshot: true, payload: {
    session_id: 'primary', context_generation: 1,
    messages: [{ role: 'assistant', content: 'stale reply' }],
  } });
  await coordinator.waitForIdle();
  assert.equal(reads, 2, 'exactly one serialized follow-up read runs');
  assert.equal(store.read('scope').previews.a.preview, 'fresh reply');
});

test('a receipt-only conversation keeps its label on the index and never the body', (t) => {
  const store = temporaryStore(t);
  const agent = { id: 'agent-a', name: 'Angie', session_id: 'session-1' };
  store.observe('scope-a', agent, { history_complete: true, messages: [
    { role: 'assistant', content: '**Peer says hello**', channel: 'hchat-reply',
      hchat_from_agent: 'kqs', hchat_from_instance: 'MSI', timestamp: '2026-11-12T00:01:00Z' },
  ] }, { snapshot: true });
  const entry = store.read('scope-a').previews['agent-a'];
  assert.equal(entry.preview, '');
  assert.equal(entry.receipt_only, true);
  assert.equal(entry.receipt_sender, 'kqs@MSI');
  assert.ok(!String(entry.preview).includes('Peer says hello'));
});

test('an incremental refresh keeps the receipt sender on the retained candidate', (t) => {
  const store = temporaryStore(t);
  const agent = { id: 'agent-a', name: 'Angie', session_id: 'session-1' };
  store.observe('scope-a', agent, { history_complete: true, messages: [
    { role: 'assistant', content: '**Peer says hello**', channel: 'hchat-reply',
      hchat_from_agent: 'kqs', hchat_from_instance: 'MSI', timestamp: '2026-11-12T00:01:00Z' },
  ] }, { snapshot: true });
  assert.equal(store.read('scope-a').previews['agent-a'].receipt_sender, 'kqs@MSI');

  // A later incremental read brings no new messages: the entry is rebuilt from
  // the retained candidate, which has to keep the origin behind the label.
  store.observe('scope-a', agent, { messages: [] }, { snapshot: false });
  const entry = store.read('scope-a').previews['agent-a'];
  assert.equal(entry.receipt_only, true);
  assert.equal(entry.receipt_sender, 'kqs@MSI');
  assert.equal(entry.preview, '');
});

test('an incomplete scan does not become a receipt-only label on forward polls', (t) => {
  const store = temporaryStore(t);
  const agent = { id: 'agent-a', session_id: 'session-1' };
  const messages = [{ role: 'assistant', text: 'private receipt body', channel: 'hchat-reply' }];
  store.observe('scope-a', agent, { messages, preview_history_complete: false }, { snapshot: true });
  store.observe('scope-a', agent, { messages: [], history_complete: true });
  assert.equal(store.read('scope-a').previews['agent-a'].receipt_only, false);
  assert.equal(store.read('scope-a').previews['agent-a'].preview, '');
  store.observe('scope-a', agent, { messages, preview_history_complete: true }, { snapshot: true });
  assert.equal(store.read('scope-a').previews['agent-a'].receipt_only, true);
});

test('a foreground tail retains the older preview only for the same history', (t) => {
  const store = temporaryStore(t);
  const agent = { id: 'agent-a', session_id: 'session-1' };
  const receipt = { role: 'assistant', text: 'peer-only', channel: 'hchat-reply' };
  store.observe('scope-a', agent, { messages: [{ role: 'user', text: 'visible dialogue' }, receipt],
    history_generation: 1, preview_history_complete: false }, { snapshot: true });
  store.observe('scope-a', agent, { messages: [receipt], history_generation: 1, history_complete: false },
    { snapshot: true });
  assert.equal(store.read('scope-a').previews['agent-a'].preview, 'visible dialogue');
  store.observe('scope-a', agent, { messages: [receipt], history_generation: 2, history_complete: false },
    { snapshot: true });
  assert.equal(store.read('scope-a').previews['agent-a'].preview, '');
});

test('an index written by the previous schema is rebuilt instead of trusted', (t) => {
  const store = temporaryStore(t);
  fs.writeFileSync(store.filePath, JSON.stringify({
    schema_version: 5, revision: 9,
    scopes: { 'scope-a': { touched_at: 1, agents: { 'agent-a': { preview: '**Peer says hello**', updated_at: 1 } } } },
  }));
  const reopened = temporaryStore(t, { filePath: store.filePath });
  assert.deepEqual(reopened.read('scope-a').previews, {});
});
