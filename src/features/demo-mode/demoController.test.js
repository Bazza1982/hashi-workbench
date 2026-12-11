import test from 'node:test';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { DemoController } from './demoController.js';
import { DemoError, projectResponse } from '../../../shared/demo_protocol.js';
import { fixtureConfig } from '../../../tests/demo-e2e/fakeHashi.js';
import { DEMO_TEXT, getDemoText, retentionText, detectDemoLocale } from './demoText.js';
import { createDemoClient } from './demoClient.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
function harness({ initialIdentity = true, handler } = {}) {
  let identified = initialIdentity;
  const lease = { ok: true, lease_epoch: 'epoch_1', expires_at: new Date(Date.now() + 86400000).toISOString(),
    idle_expires_at: new Date(Date.now() + 1800000).toISOString(), csrf_token: 'c'.repeat(43),
    agent: { id: 'agent_1', display_name: 'HASHI' }, sessions: [{ id: 'session_a', title: 'A' }, { id: 'session_b', title: 'B' }] };
  const calls = [], polls = [], timers = new Map(); let counter = 0;
  const timerAPI = { setTimeout(fn, ms) { const id = ++counter; timers.set(id, { fn, ms }); return id; }, clearTimeout(id) { timers.delete(id); } };
  const api = async (p, o = {}) => {
    calls.push({ p, ...o });
    const custom = handler?.(p, o, { lease, calls, polls }); if (custom !== undefined) return custom;
    if (p === '/config') return structuredClone(fixtureConfig);
    if (p === '/bootstrap') { identified = true; return lease; }
    if (p === '/me' && o.method === 'DELETE') { identified = false; return { ok: true }; }
    if (p === '/me') { if (!identified) throw new DemoError('demo_identity_required'); return lease; }
    if (p.includes('/snapshot')) {
      const sid = p.split('/')[2];
      return { ok: true, lease_epoch: lease.lease_epoch, session_id: sid, cursor: 'cursor_0',
        messages: [{ message_id: 'm_' + sid, role: 'assistant', text: 'marker_' + sid }], activity: null, has_more: false };
    }
    if (p.includes('/events')) return new Promise(resolve => polls.push({ p, resolve }));
    if (p.endsWith('/runs')) return { ok: true, session_id: p.split('/')[2], run_id: 'run_1', message_id: 'message_1', state: 'queued', replayed: false };
    throw new Error('Unexpected test request');
  };
  const controller = new DemoController({ api, timers: timerAPI });
  return { controller, lease, calls, polls, timers };
}

test('page load does not bootstrap; first send is single-flight and uses the existing session API', async t => {
  const h = harness({ initialIdentity: false }); t.after(() => h.controller.dispose());
  await h.controller.start(); assert.equal(h.controller.state.phase, 'initial');
  assert.equal(h.calls.filter(c => c.p === '/bootstrap').length, 0);
  h.controller.draft('hello'); await Promise.all([h.controller.send(), h.controller.send()]);
  assert.equal(h.calls.filter(c => c.p === '/bootstrap').length, 1);
  assert.equal(h.calls.filter(c => c.p.endsWith('/runs')).length, 1);
  assert.equal(h.controller.state.views.session_a.draft, '');
});
test('late A poll cannot replace B transcript or typing state even when transport ignores abort', async t => {
  const h = harness(); t.after(() => h.controller.dispose());
  await h.controller.start(); await tick(); const a = h.polls[0];
  await h.controller.select('session_b');
  a.resolve({ ok: true, session_id: 'session_a', lease_epoch: 'epoch_1', cursor: 'cursor_1', events: [
    { event_id: 'event_1', sequence: 1, session_id: 'session_a', lease_epoch: 'epoch_1', kind: 'message.final', message: { message_id: 'late', role: 'assistant', text: 'LATE_PRIVATE_A' } },
  ] });
  await tick();
  assert.equal(h.controller.state.activeId, 'session_b');
  assert(!JSON.stringify(h.controller.state.views.session_b).includes('LATE_PRIVATE_A'));
  assert.equal(h.controller.state.views.session_b.activity, null);
});
test('ambiguous send preserves exactly the same idempotency key and payload on explicit retry', async t => {
  let attempts = 0;
  const h = harness({ handler: (p, o) => {
    if (p.endsWith('/runs') && attempts++ === 0) return Promise.reject(new DemoError('demo_unavailable'));
  } }); t.after(() => h.controller.dispose());
  await h.controller.start(); h.controller.draft('KEEP_SAME_TEXT'); await h.controller.send();
  assert.equal(h.controller.state.retry, true); h.controller.draft('cannot replace unknown delivery');
  await h.controller.send();
  const sends = h.calls.filter(c => c.p.endsWith('/runs'));
  assert.deepEqual(sends[0].body, sends[1].body); assert.equal(h.controller.state.retry, false);
  assert.equal(h.controller.state.views.session_a.messages.filter(m => m.message_id === 'message_1').length, 1);
});
test('expiry removes transcripts, drafts and all intents; delayed response cannot resurrect them', async () => {
  const h = harness(); await h.controller.start(); await tick();
  h.controller.draft('SENSITIVE_DRAFT'); h.controller.sessionIntent = { title: 'PRIVATE_TITLE' };
  const old = h.polls[0]; h.controller.expire();
  old.resolve({ ok: true, session_id: 'session_a', lease_epoch: 'epoch_1', cursor: 'cursor_1', events: [] }); await tick();
  assert.equal(h.controller.state.phase, 'expired'); assert.deepEqual(h.controller.state.views, {});
  assert.equal(h.controller.state.initialDraft, ''); assert.equal(h.controller.sessionIntent, null); assert.equal(h.timers.size, 0);
  h.controller.dispose();
});
test('a mismatched lease epoch fails closed, not into another visitor view', async () => {
  const h = harness({ handler: p => p.endsWith('/snapshot') ? Promise.resolve({ ok: true, session_id: 'session_a', lease_epoch: 'OTHER', cursor: '', messages: [], activity: null, has_more: false }) : undefined });
  await h.controller.start(); assert.equal(h.controller.state.phase, 'expired'); assert.deepEqual(h.controller.state.views, {}); h.controller.dispose();
});
test('daily budget exhaustion does not schedule poll retries', async () => {
  const h = harness({ handler: p => p.includes('/events') ? Promise.reject(new DemoError('demo_budget_exhausted')) : undefined });
  await h.controller.start(); await tick();
  assert.equal(h.controller.state.views.session_a.error, 'demo_budget_exhausted');
  assert([...h.timers.values()].every(timer => timer.ms > 60000)); h.controller.dispose();
});
test('failed bootstrap is retryable without a permanently rejected single-flight promise', async t => {
  let attempts = 0;
  const h = harness({ initialIdentity: false, handler: p => p === '/bootstrap' && attempts++ === 0 ? Promise.reject(new DemoError('demo_busy')) : undefined });
  t.after(() => h.controller.dispose()); await h.controller.start(); h.controller.draft('hello'); await h.controller.send();
  assert.equal(h.controller.bootstrap, null); await h.controller.send();
  assert.equal(h.calls.filter(c => c.p === '/bootstrap').length, 2); assert.equal(h.controller.state.phase, 'ready');
});
test('ending clears UI immediately and reports uncertain server deletion rather than success', async t => {
  const h = harness({ handler: (p, o) => p === '/me' && o.method === 'DELETE' ? Promise.reject(new DemoError('demo_unavailable')) : undefined });
  t.after(() => h.controller.dispose()); await h.controller.start(); await h.controller.end();
  assert.deepEqual(h.controller.state.views, {}); assert.equal(h.controller.state.error, 'endFailed');
  h.controller.again(); assert.equal(h.controller.state.phase, 'expired'); assert(h.controller.state.lease);
});
test('four languages are complete; frozen locales fall back without changing their catalogs', () => {
  for (const locale of ['ja', 'zh-CN', 'zh-TW']) {
    assert.deepEqual(Object.keys(DEMO_TEXT[locale]).sort(), Object.keys(DEMO_TEXT.en).sort());
    assert(Object.values(DEMO_TEXT[locale]).every(s => typeof s === 'string' && s.length > 0));
  }
  assert.equal(getDemoText('ar'), DEMO_TEXT.en); assert.equal(detectDemoLocale(['zh-HK']), 'zh-TW');
  assert(!retentionText('en', { absolute_ttl_seconds: 3600, idle_ttl_seconds: 0 }).includes('minutes'));
});
test('browser client sends only demo headers and never renders arbitrary backend errors', async () => {
  let captured;
  const api = createDemoClient(async (p, init) => { captured = { p, init }; return new Response(JSON.stringify({ ok: false, error: { code: 'private_fail', message: 'PRIVATE_STACK' } }), { status: 500 }); });
  await assert.rejects(api('/me', { method: 'DELETE', body: {}, csrf: 'c'.repeat(43) }), e => e.code === 'demo_unavailable' && !e.message.includes('PRIVATE_STACK'));
  assert.equal(captured.init.credentials, 'same-origin'); assert.equal(captured.init.headers['X-Hashi-Demo-Client'], 'browser-v1');
  assert.equal(captured.init.headers['X-Hashi-Demo-Service-Token'], undefined);
});

test('a received cookie with a lost bootstrap body is recovered through /me, not minted again', async t => {
  let created = false, bootstraps = 0;
  const h = harness({ initialIdentity: false, handler: (p, o, ctx) => {
    if (p === '/bootstrap') { created = true; bootstraps++; return Promise.reject(new DemoError('demo_unavailable')); }
    if (p === '/me' && created) return Promise.resolve(ctx.lease);
  } }); t.after(() => h.controller.dispose());
  await h.controller.start(); h.controller.draft('hello'); await h.controller.send(); await h.controller.send();
  assert.equal(bootstraps, 1); assert.equal(h.controller.state.phase, 'ready');
  assert.equal(h.calls.filter(c => c.p.endsWith('/runs')).length, 1);
});

test('late run admission cannot rewind progress already observed from the event stream', async t => {
  let acknowledge;
  const h = harness({ handler: p => p.endsWith('/runs') ? new Promise(resolve => { acknowledge = resolve; }) : undefined });
  t.after(() => h.controller.dispose()); await h.controller.start();
  h.controller.draft('race'); const sending = h.controller.send(); await tick();
  h.polls[0].resolve({ ok: true, session_id: 'session_a', lease_epoch: 'epoch_1', cursor: 'cursor_2', events: [
    { event_id: 'event_done', sequence: 2, session_id: 'session_a', lease_epoch: 'epoch_1', kind: 'run.status', run_id: 'run_1', state: 'completed' },
  ] }); await tick();
  acknowledge({ ok: true, session_id: 'session_a', run_id: 'run_1', message_id: 'message_1', state: 'queued', replayed: false });
  await sending;
  assert.equal(h.controller.state.views.session_a.activity.state, 'completed');
});

test('selected files are staged, uploaded, committed and referenced by the native Run', async t => {
  const lifecycle = [];
  const h = harness({ handler: (p, o) => {
    if (p.endsWith('/attachments') && o.method === 'POST') {
      lifecycle.push('stage');
      assert.equal(o.body.filename, 'diagram.png'); assert.equal(o.body.media_type, 'image/png');
      assert.match(o.body.sha256, /^[a-f0-9]{64}$/);
      return { ok: true, session_id: 'session_a', attachment: { attachment_id: 'att_1', filename: 'diagram.png',
        media_type: 'image/png', size_bytes: 12, state: 'staged', uploaded: false } };
    }
    if (p.endsWith('/attachments/att_1/content')) {
      lifecycle.push('upload'); assert.equal(o.method, 'PUT'); assert.equal(o.rawBody.size, 12);
      return { ok: true, session_id: 'session_a', attachment: { attachment_id: 'att_1', filename: 'diagram.png',
        media_type: 'image/png', size_bytes: 12, state: 'staged', uploaded: true } };
    }
    if (p.endsWith('/attachments/att_1/commit')) {
      lifecycle.push('commit');
      return { ok: true, session_id: 'session_a', attachment: { attachment_id: 'att_1', filename: 'diagram.png',
        media_type: 'image/png', size_bytes: 12, state: 'committed', uploaded: true } };
    }
    if (p.endsWith('/runs')) {
      lifecycle.push('run'); assert.deepEqual(o.body.attachments, [{ attachment_id: 'att_1' }]);
      return { ok: true, session_id: 'session_a', run_id: 'run_1', message_id: 'message_1', state: 'queued', replayed: false };
    }
  } });
  t.after(() => h.controller.dispose()); await h.controller.start();
  h.controller.addFiles([new File(['<script>'], 'active.html', { type: 'text/html' })]);
  assert.equal(h.controller.state.views.session_a.attachments.length, 0);
  assert.equal(h.controller.state.views.session_a.attachmentError, 'attachmentUnsupported');
  h.controller.addFiles([new File([new Uint8Array(12)], 'diagram.png', { type: 'image/png' })]);
  await h.controller.send();
  assert.deepEqual(lifecycle, ['stage', 'upload', 'commit', 'run']);
  assert.equal(h.controller.state.views.session_a.attachments.length, 0);
  assert.equal(h.controller.state.views.session_a.messages.at(-1).attachments[0].filename, 'diagram.png');
});

test('a known attachment rejection unlocks editing instead of trapping the visitor in Retry', async t => {
  const h = harness({ handler: p => p.endsWith('/attachments')
    ? Promise.reject(new DemoError('demo_message_too_large')) : undefined });
  t.after(() => h.controller.dispose()); await h.controller.start();
  h.controller.addFiles([new File([new Uint8Array(12)], 'quota.png', { type: 'image/png' })]);
  await h.controller.send();
  assert.equal(h.controller.state.retry, false); assert.equal(h.controller.pending, null);
  const selected = h.controller.state.views.session_a.attachments;
  assert.equal(selected.length, 1); h.controller.removeAttachment(selected[0].localId);
  assert.equal(h.controller.state.views.session_a.attachments.length, 0);
});
