import assert from 'node:assert/strict';
import test from 'node:test';
import {
  commandDispatchOrder, commandPanelFailureText, commandReceiptLines, PANEL_SCOPE,
  policyEligibleCatalogue,
} from './commandPanelDispatchPolicy.js';

const agent = (id, extra = {}) => ({
  id, name: id, displayName: id, online: true, is_active: true, ...extra,
});
const catalogue = (...names) => names.map((name) => ({ name, enabled: true }));

test('the panels declare their own scope', () => {
  assert.equal(PANEL_SCOPE.agent, 'agent');
  assert.equal(PANEL_SCOPE.global, 'global');
});

test('an instance command picks an Agent whose catalogue still offers it', () => {
  // The cold-start case the reviewer reproduced: the chat view was never
  // opened, so nothing has been filtered yet. As soon as the catalogues are
  // available the command has a carrier — no chat visit required.
  const order = commandDispatchOrder(
    [agent('alpha'), agent('beta')],
    { alpha: catalogue('status', 'reboot'), beta: catalogue('status') },
    '/status all',
  );
  assert.deepEqual(order.map((entry) => entry.id), ['alpha', 'beta']);
});

test('an Agent that cannot run the command never carries it', () => {
  const order = commandDispatchOrder(
    [agent('alpha'), agent('beta')],
    { alpha: catalogue('model'), beta: catalogue('status') },
    '/status all',
  );
  assert.deepEqual(order.map((entry) => entry.id), ['beta']);
});

test('a disabled or missing entry removes the Agent', () => {
  const order = commandDispatchOrder(
    [agent('alpha'), agent('beta')],
    { alpha: [{ name: 'status', enabled: false }], beta: undefined },
    '/status all',
  );
  assert.deepEqual(order, []);
});

test('a stopped Agent never carries an instance command', () => {
  // `isAgentActive` is the same eligibility rule the chat view already uses;
  // the panel must not invent a second definition of "can run this".
  const order = commandDispatchOrder(
    [agent('alpha', { is_active: false }), agent('beta'), agent('gamma', { status: 'stopped' })],
    { alpha: catalogue('status'), beta: catalogue('status'), gamma: catalogue('status') },
    '/status',
  );
  assert.deepEqual(order.map((entry) => entry.id), ['beta']);
});

test('the preferred carrier keeps the existing ordering rules', () => {
  const order = commandDispatchOrder(
    [agent('alpha'), agent('beta')],
    { alpha: catalogue('status'), beta: catalogue('status') },
    '/status all',
    { activeId: 'beta' },
  );
  assert.equal(order[0].id, 'beta');
});

test('an Agent whose own policy refuses the command never carries it', () => {
  // The reviewer's first P1: both Agents register the status query, only Beta's
  // policy permits it. The registry list alone picked Alpha and got a refusal.
  const order = commandDispatchOrder(
    [agent('alpha'), agent('beta')],
    { alpha: catalogue('status', 'model'), beta: catalogue('status') },
    '/status all',
    { availability: { alpha: ['model'], beta: ['status'] } },
  );
  assert.deepEqual(order.map((entry) => entry.id), ['beta']);
});

test('an instance with no policy answer keeps the registry list unchanged', () => {
  const order = commandDispatchOrder(
    [agent('alpha')], { alpha: catalogue('status') }, '/status all',
    { availability: { alpha: null } },
  );
  assert.deepEqual(order.map((entry) => entry.id), ['alpha'],
    'silence must not read as "this Agent refuses everything"');
});

test('the policy list narrows a catalogue without inventing or renaming anything', () => {
  assert.deepEqual(policyEligibleCatalogue(['status', 'model'], ['status']), ['status']);
  assert.deepEqual(policyEligibleCatalogue(['status'], null), ['status']);
  assert.deepEqual(policyEligibleCatalogue(['status'], ['/status ']), ['status']);
  assert.deepEqual(policyEligibleCatalogue(undefined, ['status']), []);
  assert.deepEqual(
    policyEligibleCatalogue([{ name: 'status' }, { name: 'model' }], ['model']).map((item) => item.name),
    ['model'],
  );
});

test('an unknown command has no carrier instead of a guess', () => {
  assert.deepEqual(commandDispatchOrder([agent('alpha')], { alpha: catalogue('status') }, '/nope'), []);
  assert.deepEqual(commandDispatchOrder([agent('alpha')], { alpha: catalogue('status') }, ''), []);
});

test('the global panel can show what the instance command answered', () => {
  const lines = commandReceiptLines({
    messages: [
      { channel: 'system', text: 'lily · online' },
      { channel: 'system', text: 'mimi · online' },
    ],
  });
  assert.deepEqual(lines, ['lily · online', 'mimi · online']);
});

test('a menu-only receipt renders no text lines', () => {
  assert.deepEqual(commandReceiptLines({ messages: [{ command_ui: { menu_id: 'menu-1' } }] }), []);
  assert.deepEqual(commandReceiptLines(null), []);
});

test('a long receipt is bounded so the panel keeps its buttons', () => {
  const lines = commandReceiptLines(
    { messages: Array.from({ length: 12 }, (_, index) => ({ text: `line ${index}` })) },
    { limit: 3 },
  );
  assert.equal(lines.length, 3);
  assert.equal(commandReceiptLines({ messages: [{ text: 'x'.repeat(900) }] })[0].length, 401);
});

test('a backend panel refusal is explained, not shown as a raw code', () => {
  assert.equal(commandPanelFailureText('action_requires_global_panel'), 'commandPanelRequiresGlobal');
  assert.equal(commandPanelFailureText('command_not_in_panel'), 'commandPanelNotInPanel');
  assert.equal(commandPanelFailureText('command_panel_scope_invalid'), 'commandPanelScopeInvalid');
  // The instance answered and refused the credential: say which one is missing
  // instead of the generic "command failed".
  assert.equal(commandPanelFailureText('command_admin_auth_required'), 'commandPanelAdminTokenRequired');
  assert.equal(commandPanelFailureText('command_failed'), '');
});
