import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COMMAND_CATALOG_CONTRACT, commandActionLine, commandNameOf,
  filterCommandPanel, normalizeCommandCatalog,
} from './commandCatalogPolicy.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function action(panel, actionId, template, extra = {}) {
  return {
    action_id: actionId, panel, label: extra.label || template,
    label_key: null, command_template: template,
    requires_input: extra.requiresInput === true, danger_confirm: extra.danger === true,
  };
}

function entry(name, overrides = {}) {
  const scope = overrides.scope || 'agent';
  const panels = overrides.panels || {
    agent: scope !== 'global', global: scope !== 'agent',
  };
  return {
    name,
    description: overrides.description || `${name} description`,
    scope,
    panel_category: overrides.category || 'session',
    panel_visible: overrides.panelVisible !== false,
    danger_confirm: overrides.danger === true,
    group: null,
    menu_visible: true,
    alias_of: overrides.aliasOf ?? null,
    source: 'static',
    available: { agent: true, global: true },
    panels,
    actions: {
      agent: overrides.agentActions || [],
      global: overrides.globalActions || [],
    },
  };
}

/** Mirrors the real /api/commands/catalog shape, including two panel-only rows. */
function payload(commands) {
  return {
    ok: true,
    contract: { ...COMMAND_CATALOG_CONTRACT },
    // The capability an instance publishes when it judges the declared panel.
    capabilities: ['command_panel_scope'],
    locale: 'en',
    panel: 'all',
    categories: [
      { id: 'session', label: 'Sessions' },
      { id: 'scheduling', label: 'Scheduling' },
      { id: 'host', label: 'Host power' },
    ],
    groups: [],
    counts: { agent: 2, global: 2, both: 1, total: 5 },
    agent_filter: { applied: false, hidden: [] },
    panels: { agent: [], global: [] },
    commands,
  };
}

const fixture = payload([
  entry('reboot', {
    scope: 'both', category: 'scheduling',
    agentActions: [action('agent', 'min', '/reboot min')],
    globalActions: [action('global', 'max', '/reboot max', { danger: true }),
      action('global', 'status', '/reboot status')],
  }),
  entry('transfer', {
    scope: 'agent', danger: true,
    agentActions: [action('agent', 'invoke', '/transfer', { requiresInput: true })],
  }),
  entry('sleep', {
    scope: 'global', category: 'host', danger: true,
    globalActions: [action('global', 'invoke', '/sleep')],
  }),
  entry('archive', {
    scope: 'agent', panelVisible: false,
    agentActions: [action('agent', 'invoke', '/archive')],
  }),
  entry('clone', {
    scope: 'agent',
    agentActions: [action('agent', 'invoke', '/clone {agent}', { requiresInput: true })],
  }),
]);

test('the per-Agent panel carries only its own actions and never a global one', () => {
  const model = normalizeCommandCatalog(fixture, { panel: 'agent', agentId: 'alpha' });
  assert.equal(model.ok, true);
  const commands = model.categories.flatMap((category) => category.actions).map((item) => item.command);
  // Category order is the backend's; the panel never re-sorts it.
  assert.deepEqual(commands, ['/transfer', '/clone alpha', '/reboot min']);
  assert.equal(commands.includes('/reboot max'), false);
  assert.equal(commands.includes('/sleep'), false);
  assert.equal(commands.includes('/archive'), false, 'panel_visible=false rows stay out of buttons');
});

test('the global panel carries only global actions and never an Agent-only command', () => {
  const model = normalizeCommandCatalog(fixture, { panel: 'global' });
  assert.equal(model.ok, true);
  const commands = model.categories.flatMap((category) => category.actions).map((item) => item.command);
  assert.deepEqual(commands, ['/reboot max', '/reboot status', '/sleep']);
  assert.equal(commands.includes('/transfer'), false);
  assert.equal(commands.includes('/reboot min'), false);
});

test('scope isolation holds even when the backend flags the wrong panel', () => {
  const wrong = payload([entry('sleep', {
    scope: 'global', panels: { agent: true, global: true },
    agentActions: [action('agent', 'invoke', '/sleep')],
    globalActions: [action('global', 'invoke', '/sleep')],
  })]);
  const agentModel = normalizeCommandCatalog(wrong, { panel: 'agent', agentId: 'alpha' });
  assert.equal(agentModel.total, 0, 'a global-scope row cannot enter the per-Agent panel');
  const globalModel = normalizeCommandCatalog(wrong, { panel: 'global' });
  assert.equal(globalModel.total, 1);
});

test('an action may only bind to the Agent the panel actually shows', () => {
  const missing = normalizeCommandCatalog(fixture, { panel: 'agent', agentId: '' });
  assert.equal(missing.ok, true);
  const commands = missing.categories.flatMap((category) => category.actions).map((item) => item.command);
  assert.equal(commands.includes('/clone alpha'), false, 'no Agent, no substitution');
  assert.equal(commands.includes('/clone {agent}'), false, 'the literal placeholder is never sent');
  const injected = normalizeCommandCatalog(fixture, { panel: 'agent', agentId: 'a b; rm -rf /' });
  const injectedCommands = injected.categories.flatMap((category) => category.actions).map((item) => item.command);
  assert.equal(injectedCommands.some((command) => command.startsWith('/clone')), false);
});

test('danger flags come from either the command row or the action', () => {
  const model = normalizeCommandCatalog(fixture, { panel: 'global' });
  const byCommand = Object.fromEntries(model.categories
    .flatMap((category) => category.actions).map((item) => [item.command, item]));
  assert.equal(byCommand['/sleep'].danger, true, 'command-level danger survives');
  assert.equal(byCommand['/reboot max'].danger, true, 'action-level danger survives');
  assert.equal(byCommand['/reboot status'].danger, false);
});

test('malformed or older answers degrade instead of inventing a command list', () => {
  assert.equal(normalizeCommandCatalog(null, { panel: 'agent' }).reason, 'invalid');
  assert.equal(normalizeCommandCatalog({ ...fixture, contract: { type: 'hashi.command-catalog', version: 2 } },
    { panel: 'agent' }).reason, 'unsupported');
  assert.equal(normalizeCommandCatalog({ ...fixture, contract: { type: 'other', version: 1 } },
    { panel: 'agent' }).reason, 'unsupported');
  assert.equal(normalizeCommandCatalog({ ok: false, error_code: 'nope' }, { panel: 'agent' }).reason,
    'unavailable');
  assert.equal(normalizeCommandCatalog({ ...fixture, commands: null }, { panel: 'agent' }).reason, 'invalid');
  assert.equal(normalizeCommandCatalog(fixture, { panel: 'bogus' }).reason, 'invalid');
});

test('a catalog that describes scopes but does not enforce them stays closed', () => {
  // The reviewer's second P1: an instance that publishes the v1 catalog but
  // does not read the declared panel would accept a boundary it never checks.
  const { capabilities, ...older } = fixture;
  assert.equal(capabilities.length, 1);
  for (const catalog of [
    older,
    { ...fixture, capabilities: [] },
    { ...fixture, capabilities: ['something_else'] },
    { ...fixture, capabilities: 'command_panel_scope' },
  ]) {
    const result = normalizeCommandCatalog(catalog, { panel: 'agent', agentId: 'alpha' });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'unenforced');
  }
  // The same payload stays usable once the capability is advertised.
  assert.equal(normalizeCommandCatalog(fixture, { panel: 'agent', agentId: 'alpha' }).ok, true);
});

test('bad rows are dropped without breaking the rest of the panel', () => {
  const messy = payload([
    entry('reboot', { scope: 'both', agentActions: [action('agent', 'min', '/reboot min')] }),
    { name: '../../etc/passwd', actions: { agent: [action('agent', 'x', '/x')] } },
    entry('ok-row', { agentActions: [action('agent', 'invoke', 'not a command'), action('agent', 'invoke', '/ok')] }),
  ]);
  const model = normalizeCommandCatalog(messy, { panel: 'agent', agentId: 'alpha' });
  const commands = model.categories.flatMap((category) => category.actions).map((item) => item.command);
  assert.deepEqual(commands, ['/reboot min', '/ok']);
});

test('search matches names, labels and queries and returns one ranked group', () => {
  const model = normalizeCommandCatalog(fixture, { panel: 'agent', agentId: 'alpha' });
  assert.equal(filterCommandPanel(model, '').length, model.categories.length);
  const reboot = filterCommandPanel(model, 'reboot');
  assert.equal(reboot.length, 1);
  assert.equal(reboot[0].actions[0].command, '/reboot min');
  assert.equal(filterCommandPanel(model, 'zzz-no-match').length, 0);
  assert.equal(filterCommandPanel({ ok: false }, 'anything').length, 0);
});

test('quick picks stay metadata driven (category order, capped)', () => {
  const model = normalizeCommandCatalog(fixture, { panel: 'agent', agentId: 'alpha' });
  // Quick picks follow category priority (session before scheduling), not a
  // hand-written command order.
  assert.deepEqual(model.quick.map((item) => item.command), ['/transfer', '/clone alpha', '/reboot min']);
});

test('a typed argument line is composed without inventing syntax', () => {
  const model = normalizeCommandCatalog(fixture, { panel: 'agent', agentId: 'alpha' });
  const transfer = model.categories.flatMap((category) => category.actions)
    .find((item) => item.command === '/transfer');
  assert.equal(commandActionLine(transfer), null, 'a parameter command needs input');
  assert.equal(commandActionLine(transfer, '  beta '), '/transfer beta');
  assert.equal(commandActionLine(transfer, '\u0000bad'), null);
  assert.equal(commandActionLine({ command: 'nope', requiresInput: false }), null);
  assert.equal(commandActionLine({ command: '/status', requiresInput: false }), '/status');
});

test('dispatch names are read from the command line, not assumed', () => {
  assert.equal(commandNameOf('/reboot max'), 'reboot');
  assert.equal(commandNameOf('  /cron list all'), 'cron');
  assert.equal(commandNameOf('hello'), '');
  assert.equal(commandNameOf('/'), '');
});

test('the policy module keeps no second command list of its own', () => {
  // Documentation may name the endpoint; executable code may not name a
  // command. Stripping comments keeps this honest without banning prose.
  const source = fs.readFileSync(path.join(HERE, 'commandCatalogPolicy.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/(^|[^:])\/\/[^\n]*/gu, '$1');
  const literals = [...source.matchAll(/['"`]\/(?!\s)[a-z][a-z0-9_.:-]*/giu)].map((match) => match[0]);
  assert.deepEqual(literals, [],
    `no slash-command literals expected in code, found ${JSON.stringify(literals)}`);
});
