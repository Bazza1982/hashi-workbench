import test from 'node:test';
import assert from 'node:assert/strict';
import { commandMenuUrl, normalizeCommandMenu, mergeCommandMenuMessages,
  refreshReadingMenus, slashMenuQuery, filterCommandMenu, selectCommandText,
  commandPickerVisibleFor } from './commandMenuPolicy.js';
import { commandUIBody, requestCommandUI } from './commandMenuClient.js';
import { getCommandMenuText } from './commandMenuText.js';

function menu(revision = 1) {
  return { version: 1, menu_id: 'menuabcdefghijklmnop', revision,
    expires_at: Date.now() + 300000, closed: false, connection_key: 'key',
    rows: [[{ text: '下一页', disabled: false, button_id: 'buttonabcdefghijkl' }]] };
}
function message(revision = 1, overrides = {}) {
  return { messageRef: 'command-ui:menuabcdefghijklmnop', role: 'assistant',
    timestamp: '2026-09-12T00:00:00Z', content: 'Menu ' + revision, commandUI: menu(revision), ...overrides };
}

test('strict wire normalization preserves labels and only allows one action per button', () => {
  const raw = menu();
  const value = normalizeCommandMenu(raw);
  assert.equal(value.rows[0][0].text, '下一页');
  assert.equal(value.rows[0][0].disabled, false);
  raw.rows[0][0].url = 'https://example.org';
  assert.equal(normalizeCommandMenu(raw).rows[0][0].disabled, true);
});
test('unknown versions, malformed revisions and malformed rows do not render controls', () => {
  for (const bad of [{ ...menu(), version: 3 }, { ...menu(), revision: '1' },
    { ...menu(), menu_id: 'short' }, { ...menu(), expires_at: NaN }, { ...menu(), rows: [{}] }]) {
    assert.equal(normalizeCommandMenu(bad), null);
  }
});
test('oversized menus are clamped to the first 100 buttons instead of disappearing', () => {
  const button = { text: '项目', button_id: 'buttonabcdefghijkl' };
  const wide = menu();
  wide.rows = [[...Array(60).fill(button), ...Array(60).fill(button)]];
  const value = normalizeCommandMenu(wide);
  assert.ok(value, 'a menu over the 100-button bound must still render');
  assert.equal(value.rows.reduce((sum, row) => sum + row.length, 0), 100);
  const multi = menu();
  multi.rows = [Array(60).fill(button), Array(60).fill(button)];
  assert.equal(normalizeCommandMenu(multi).rows.reduce((sum, row) => sum + row.length, 0), 100);
});
test('interactive input honours a declared max_length and never truncates the initial value', () => {
  const raw = menu();
  raw.rows[0][0].text_input = { label: '方向', value: 'x'.repeat(700), max_length: 1000 };
  const declared = normalizeCommandMenu(raw).rows[0][0].text_input;
  assert.equal(declared.max_length, 1000);
  assert.equal(declared.value.length, 700);
  raw.rows[0][0].text_input = { label: '方向', value: 'y'.repeat(600) };
  const fallback = normalizeCommandMenu(raw).rows[0][0].text_input;
  assert.equal(fallback.max_length, 500);
  assert.equal(fallback.value.length, 600);
});
test('closed and specialty controls cannot retain an actionable button', () => {
  assert.deepEqual(normalizeCommandMenu({ ...menu(), closed: true }).rows, []);
  const raw = menu(); raw.rows[0] = [{ text: 'Web app', disabled: true, reason: 'unsupported' }];
  assert.equal(normalizeCommandMenu(raw).rows[0][0].disabled, true);
});
test('URL policy refuses scripts, file paths, credentials, protocol-relative and control characters', () => {
  assert.equal(commandMenuUrl('https://example.org/docs'), 'https://example.org/docs');
  for (const value of ['javascript:alert(1)', 'file:///tmp/private', '//example.org',
    'data:text/html,hello', 'https://name:pass@example.org', 'https://example.org\n/x', '\u0000']) {
    assert.equal(commandMenuUrl(value), null, value);
  }
});
test('card edits are in place and keep original time and neighboring conversations', () => {
  const first = { content: 'user', timestamp: 'before' };
  const last = { content: 'reply', timestamp: 'after' };
  const updated = mergeCommandMenuMessages([first, message(), last], [message(2, { timestamp: 'much later' })]);
  assert.equal(updated.length, 3); assert.equal(updated[0], first); assert.equal(updated[2], last);
  assert.equal(updated[1].content, 'Menu 2'); assert.equal(updated[1].timestamp, '2026-09-12T00:00:00Z');
});
test('out-of-order late callback response cannot roll back the current revision', () => {
  const newest = message(3);
  assert.equal(mergeCommandMenuMessages([newest], [message(2)])[0], newest);
});
test('delete is an in-place tombstone and does not create an absent message', () => {
  const deleted = message(2, { commandDeleted: true, content: '' });
  assert.equal(mergeCommandMenuMessages([message()], [deleted])[0].commandDeleted, true);
  assert.deepEqual(mergeCommandMenuMessages([], [deleted]), []);
});
test('menu update merge is immutable and remains bounded with ordinary command responses', () => {
  const before = [message()]; const next = message(2);
  mergeCommandMenuMessages(before, [next]); assert.equal(before[0].content, 'Menu 1');
  assert.equal(mergeCommandMenuMessages(Array.from({ length: 201 }, (_, n) => ({ content: String(n) })), []).length, 200);
});
test('frozen reading passage retains text but accepts menu edits and deletes', () => {
  const history = { messageRef: 'history', content: 'Historical text' };
  const reading = [history, message()];
  const live = [{ ...history, content: 'Different live slice' }, message(2, { commandDeleted: true })];
  const result = refreshReadingMenus(reading, live);
  assert.equal(result[0], history); assert.equal(result[1], live[1]);
  assert.equal(reading[1].commandUI.revision, 1);
});
test('reading window keeps older cards after they leave the bounded live list', () => {
  const reading = [message(3)];
  assert.equal(refreshReadingMenus(reading, []), reading);
  const live = [message()]; assert.equal(refreshReadingMenus(null, live), live);
});
test('reading window preserves array identity until a menu identity really changes', () => {
  const ordinary = { messageRef: 'ordinary', content: 'same frozen text' };
  const current = message(2);
  const reading = [ordinary, current];
  assert.equal(refreshReadingMenus(reading, [{ ...ordinary, content: 'new live text' }, current]), reading);
  const updated = message(3);
  const refreshed = refreshReadingMenus(reading, [updated]);
  assert.notEqual(refreshed, reading);
  assert.equal(refreshed[0], ordinary);
  assert.equal(refreshed[1], updated);
});
test('slash discovery recognizes a command prefix, not normal text or parameter drafts', () => {
  assert.equal(slashMenuQuery('/'), ''); assert.equal(slashMenuQuery('/MoD'), 'mod');
  for (const value of ['normal', 'some /help', '/model ', '/model advanced', '/a\nb']) {
    assert.equal(slashMenuQuery(value), null);
  }
});
test('picking inserts only and cannot discard a draft, parameters or attachments', () => {
  assert.equal(selectCommandText('', 'model'), '/model ');
  assert.equal(selectCommandText('/mod', 'model'), '/model ');
  for (const input of ['My unsent draft', '/model unfinished', '/model ']) {
    assert.equal(selectCommandText(input, 'help'), null);
  }
  assert.equal(selectCommandText('', 'help', 1), null);
  assert.equal(selectCommandText('', 'reboot\nextra'), null);
});
test('an attached slash line never shows the command picker, so Enter sends it as chat', () => {
  assert.equal(commandPickerVisibleFor('/steer', 0), true);
  assert.equal(commandPickerVisibleFor('/stee', 0), true);
  assert.equal(commandPickerVisibleFor('/steer focus here', 0), false);
  for (const input of ['/steer', `/steer ${'direction '.repeat(3000)}`, '/model']) {
    assert.equal(commandPickerVisibleFor(input, 1), false);
    assert.equal(commandPickerVisibleFor(input, 1, { open: true }), false);
  }
  assert.equal(commandPickerVisibleFor('/steer', 0, { dismissed: '/steer' }), false);
  assert.equal(commandPickerVisibleFor('/steer', 0, { open: true }), true);
});

test('catalogue filtering uses provided metadata and leaves unavailable commands visibly disabled', () => {
  const rows = [{ name: 'model', description: '选择模型', enabled: true },
    { name: 'privacy', description: 'Privacy setting', enabled: false }, { name: '<script>', enabled: true }];
  assert.deepEqual(filterCommandMenu(rows, '模型'), [rows[0]]);
  assert.equal(filterCommandMenu(rows, 'privacy')[0].enabled, false);
  assert.equal(filterCommandMenu(rows, '').length, 2);
});
test('all four active client locales have the same keys; frozen locales fall back', () => {
  const keys = Object.keys(getCommandMenuText('en')).sort();
  for (const locale of ['ja', 'zh-CN', 'zh-TW']) {
    assert.deepEqual(Object.keys(getCommandMenuText(locale)).sort(), keys);
    assert.ok(Object.values(getCommandMenuText(locale)).every((text) => typeof text === 'string' && text));
  }
  assert.equal(getCommandMenuText('fr'), getCommandMenuText('en'));
});
test('a tab keeps client identity but each distinct operation has a new request identity', () => {
  const context = { connectionId: 'hashi-test', language: 'zh-CN' };
  const a = commandUIBody({ op: 'catalogue' }, context);
  const b = commandUIBody({ op: 'open', command: '/model' }, context);
  assert.equal(a.command_ui.client_id, b.command_ui.client_id);
  assert.notEqual(a.command_ui.request_id, b.command_ui.request_id);
  assert.equal(b.command, '/model'); assert.equal(b.command_ui.ui_locale, 'zh-CN');
});
test('the interface language rides along with opens and callbacks', () => {
  for (const language of ['zh-TW', 'zh-CN', 'en', 'ja']) {
    for (const operation of [
      { op: 'catalogue' },
      { op: 'open', command: '/commentary' },
      { op: 'act', menu_id: 'menuabcdefghijklmnop', revision: 1, button_id: 'buttonabcdefghijkl' },
    ]) {
      const body = commandUIBody(operation, { connectionId: 'hashi-test', language });
      assert.equal(body.command_ui.ui_locale, language);
    }
  }
});
test('LAN HTTP without randomUUID still creates valid command identities', (t) => {
  const cryptoApi = globalThis.crypto;
  t.mock.getter(globalThis, 'crypto', () => ({
    getRandomValues: cryptoApi.getRandomValues.bind(cryptoApi),
  }));
  const body = commandUIBody({ op: 'catalogue' }, {
    connectionId: 'hashi-lan', language: 'en', sessionId: 'session-lan', contextGeneration: 1,
  });
  assert.match(body.command_ui.client_id, /^[0-9a-f]{32}$/);
  assert.match(body.command_ui.request_id, /^[0-9a-f]{32}$/);
});
test('HTTP client sends one same-origin JSON request and carries the connection fence', async () => {
  const calls = [];
  const result = await requestCommandUI('test agent', { op: 'act', menu_id: 'menuabcdefghijklmnop', revision: 1,
    button_id: 'buttonabcdefghijkl', connection_key: 'key' }, { connectionId: 'test', language: 'en' }, {
    fetchImpl: async (path, options) => { calls.push([path, options]); return new Response(JSON.stringify({
      ok: true, command_ui_connection: 'bound', messages: [{ text: 'new', command_ui: menu(2) }],
    })); },
  });
  assert.equal(calls.length, 1); assert.equal(calls[0][0], '/api/agents/test%20agent/command');
  assert.equal(calls[0][1].headers['X-Hashi-Command-UI'], '1');
  assert.equal(result.payload.messages[0].command_ui.connection_key, 'bound');
});
test('network failure and invalid JSON never trigger an automatic write retry', async () => {
  let calls = 0;
  await assert.rejects(requestCommandUI('test', { op: 'act' }, {}, {
    fetchImpl: async () => { calls++; throw new Error('network'); },
  }));
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(requestCommandUI('test', { op: 'act' }, {}, {
    fetchImpl: async () => { calls++; return new Response('not-json'); },
  }), /outcome_unknown/);
  assert.equal(calls, 1);
});
