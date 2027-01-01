import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const bootstrap = new JSDOM('<div></div>', { url: 'http://localhost/' });
for (const [key, value] of Object.entries({
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
})) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
const ReactModule = await import('react');
const React = ReactModule.default;
const { act } = ReactModule;
const { createRoot } = await import('react-dom/client');

const { useAutoDraftReply } = await import('./useAutoDraftReply.js');

const MESSAGES = [
  { role: 'user', text: '帮我把滑块改小一点' },
  { role: 'assistant', text: '已修改，等待检查' },
];

function Probe(props) {
  const draft = useAutoDraftReply(props);
  return React.createElement('div', {
    'data-ghost': draft.ghost,
    'data-capsules': draft.capsules.join('|'),
  });
}

async function mount(props) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(Probe, props)); });
  const draw = async (next) => act(async () => { root.render(React.createElement(Probe, next)); });
  return {
    host,
    draw,
    done: async () => { await act(async () => { root.unmount(); }); host.remove(); },
  };
}

function stubFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return handler(calls.length, init);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

function jsonResponse(payload) {
  return { ok: true, json: async () => payload };
}

test('a draft is asked for only when a running turn settles into an empty field', async () => {
  const stub = stubFetch(() => jsonResponse({ ok: true, enabled: true, suggestions: ['批准开工', '继续下一步'] }));
  const view = await mount({ agentId: 'agent3', messages: MESSAGES, generating: false, input: '', disabled: false });
  assert.equal(stub.calls.length, 0, 'mounting never asks for a draft');

  await view.draw({ agentId: 'agent3', messages: MESSAGES, generating: true, input: '', disabled: false });
  assert.equal(stub.calls.length, 0);

  await view.draw({ agentId: 'agent3', messages: MESSAGES, generating: false, input: '', disabled: false });
  assert.equal(stub.calls.length, 1);
  assert.equal(stub.calls[0].url, '/api/chat/auto-draft-reply/suggest');
  assert.equal(stub.calls[0].body.agent_id, 'agent3');
  assert.deepEqual(stub.calls[0].body.messages, MESSAGES);
  assert.equal(view.host.firstChild.getAttribute('data-ghost'), '批准开工');
  assert.equal(view.host.firstChild.getAttribute('data-capsules'), '批准开工|继续下一步');

  // Typing retires both the ghost and the pills — nothing sits on top of text.
  await view.draw({ agentId: 'agent3', messages: MESSAGES, generating: false, input: '我', disabled: false });
  assert.equal(view.host.firstChild.getAttribute('data-ghost'), '');
  assert.equal(view.host.firstChild.getAttribute('data-capsules'), '');
  assert.equal(stub.calls.length, 1);
  await view.done();
  stub.restore();
});

test('a settled turn hands over only the last few plain-text turns, never the whole history', async () => {
  const history = [];
  for (let index = 0; index < 20; index += 1) {
    history.push({ role: 'user', text: `问题${index} `.repeat(60), messageRef: `m${index}`, attachments: [{ id: 'a' }] });
    history.push({ role: 'assistant', text: `回答${index} `.repeat(60), messageRef: `r${index}`, raw: { big: 'x'.repeat(500) } });
  }
  history.push({ role: 'assistant', text: '活动流片段', activityTransient: true });

  const stub = stubFetch(() => jsonResponse({ ok: true, enabled: true, suggestions: ['好'] }));
  const view = await mount({ agentId: 'agent3', messages: history, generating: true, input: '', disabled: false });
  await view.draw({ agentId: 'agent3', messages: history, generating: false, input: '', disabled: false });
  assert.equal(stub.calls.length, 1);
  const body = stub.calls[0].body;
  assert.equal(body.messages.length, 3);
  for (const message of body.messages) {
    assert.deepEqual(Object.keys(message).sort(), ['role', 'text']);
    assert.ok(message.text.length <= 500);
  }
  const payload = JSON.stringify(body);
  assert.ok(!payload.includes('活动流片段'));
  assert.ok(!payload.includes('messageRef'));
  // The switch is the server's to decide, but the browser no longer has to
  // ship a 26 KB history to ask the question.
  assert.ok(Buffer.byteLength(payload) < 2500, `payload stays small (was ${Buffer.byteLength(payload)})`);
  await view.done();
  stub.restore();
});

test('a settled turn with text already in the field asks for nothing', async () => {
  const stub = stubFetch(() => jsonResponse({ ok: true, enabled: true, suggestions: ['不该出现'] }));
  const view = await mount({ agentId: 'agent3', messages: MESSAGES, generating: true, input: '我正在写', disabled: false });
  await view.draw({ agentId: 'agent3', messages: MESSAGES, generating: false, input: '我正在写', disabled: false });
  assert.equal(stub.calls.length, 0);
  assert.equal(view.host.firstChild.getAttribute('data-ghost'), '');
  assert.equal(view.host.firstChild.getAttribute('data-capsules'), '');
  await view.done();
  stub.restore();
});

test('a failed or disabled draft is dropped silently', async () => {
  let mode = 'throw';
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    if (mode === 'throw') throw new Error('network down');
    if (mode === 'error-status') return { ok: false, status: 502, json: async () => ({ ok: false, error_code: 'auto_draft_timeout' }) };
    return jsonResponse({ ok: true, enabled: false, suggestions: [] });
  };
  const view = await mount({ agentId: 'agent3', messages: MESSAGES, generating: true, input: '', disabled: false });
  for (const next of ['throw', 'error-status', 'disabled']) {
    mode = next;
    await view.draw({ agentId: 'agent3', messages: MESSAGES, generating: true, input: '', disabled: false });
    await view.draw({ agentId: 'agent3', messages: MESSAGES, generating: false, input: '', disabled: false });
    assert.equal(view.host.firstChild.getAttribute('data-ghost'), '', next);
    assert.equal(view.host.firstChild.getAttribute('data-capsules'), '', next);
  }
  await view.done();
  globalThis.fetch = original;
});
