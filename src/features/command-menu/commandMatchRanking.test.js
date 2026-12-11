import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMMAND_CATALOG_CONTRACT, COMMAND_MATCH_GROUP_ID, filterCommandPanel, normalizeCommandCatalog,
} from './commandCatalogPolicy.js';
import { normalizeCommandTerm, rankCommandMatch } from './commandMatchRanking.js';
import { filterCommandMenu } from './commandMenuPolicy.js';

function act(panel, actionId, template, label) {
  return {
    action_id: actionId, panel, label: label || template,
    label_key: null, command_template: template,
    requires_input: false, danger_confirm: false,
  };
}

function entry(name, { description, category = 'instance', scope = 'both', label, template } = {}) {
  const panels = { agent: scope !== 'global', global: scope !== 'agent' };
  return {
    name,
    description: description ?? `${name} description`,
    scope,
    panel_category: category,
    panel_visible: true,
    danger_confirm: false,
    group: null,
    menu_visible: true,
    alias_of: null,
    source: 'static',
    available: { agent: true, global: true },
    panels,
    actions: {
      agent: panels.agent ? [act('agent', `${name}.run`, template || `/${name}`, label)] : [],
      global: panels.global ? [act('global', `${name}.run`, template || `/${name}`, label)] : [],
    },
  };
}

function catalog(commands) {
  return {
    ok: true,
    contract: { ...COMMAND_CATALOG_CONTRACT },
    capabilities: ['command_panel_scope'],
    locale: 'en',
    panel: 'all',
    categories: [],
    groups: [],
    counts: { agent: 0, global: 0, both: 0, total: 0 },
    agent_filter: { applied: false, hidden: [] },
    panels: { agent: [], global: [] },
    commands,
  };
}

/** The reported case: /remote only matches through its description ("HASHI"). */
const hasFixture = catalog([
  // Deliberately first, in a category that sorts before the others: the old
  // filter showed this row on top because it never re-ordered the matches.
  entry('remote', { description: '控制 HASHI 远程连接', category: 'aaa-connection' }),
  entry('hashideploy', { description: 'Deploy HASHI from source', category: 'zzz-deploy' }),
  entry('hashilog', { description: 'Recent HASHI log tail', category: 'zzz-deploy' }),
]);

function commandsOf(model, query) {
  return filterCommandPanel(model, query)
    .flatMap((group) => group.actions)
    .map((action) => action.command);
}

test('a name hit always outranks a description-only hit (/has)', () => {
  const model = normalizeCommandCatalog(hasFixture, { panel: 'agent', agentId: 'alpha' });
  assert.equal(model.ok, true);
  for (const query of ['/has', 'has', '  /HAS  ']) {
    const order = commandsOf(model, query);
    assert.equal(order[0], '/hashideploy', `${query}: a name hit opens the list`);
    assert.ok(order.indexOf('/hashideploy') < order.indexOf('/remote'), `${query}: name before description`);
    assert.ok(order.indexOf('/hashilog') < order.indexOf('/remote'), `${query}: name before description`);
  }
});

test('a description-only match stays searchable, it is ranked last and not dropped', () => {
  const model = normalizeCommandCatalog(hasFixture, { panel: 'agent', agentId: 'alpha' });
  assert.deepEqual(commandsOf(model, 'has'), ['/hashideploy', '/hashilog', '/remote']);
  assert.deepEqual(commandsOf(model, '控制'), ['/remote'], 'Chinese description only');
  assert.deepEqual(commandsOf(model, 'zzz-none'), []);
});

test('within the name tiers, earlier positions win and ties keep the catalog order', () => {
  const fixture = catalog([
    entry('reboot_hash', { description: 'restart', category: 'a' }),
    entry('hash_status', { description: 'status', category: 'b' }),
    entry('ahash', { description: 'middle match', category: 'c' }),
    entry('spare', { description: 'description mentions hash only', category: 'd' }),
  ]);
  const model = normalizeCommandCatalog(fixture, { panel: 'agent', agentId: 'alpha' });
  assert.deepEqual(commandsOf(model, 'hash'), ['/hash_status', '/ahash', '/reboot_hash', '/spare']);
});

test('a bound Agent id is an argument, never a name', () => {
  // `/clone {agent}` and `/move {agent}` carry the shown Agent's id in their
  // tail. On an Agent called `terry`, the fragment `ter` used to rank them by
  // the invented line (`/clone terry`, offset 6) above `/usecomputer`, whose
  // OWN name matches at offset 8. A tail hit is a fallback hit.
  const fixture = catalog([
    entry('clone', { description: 'Clone an agent', category: 'a', template: '/clone {agent}' }),
    entry('move', { description: 'Move an agent', category: 'b', template: '/move {agent}' }),
    entry('usecomputer', { description: 'Attach the desktop', category: 'c' }),
  ]);
  const model = normalizeCommandCatalog(fixture, { panel: 'agent', agentId: 'terry' });
  const order = commandsOf(model, 'ter');
  assert.equal(order[0], '/usecomputer', 'the real name hit opens the list');
  assert.deepEqual(order.slice(1), ['/clone terry', '/move terry'], 'argument hits stay searchable, ranked last');
  assert.ok(commandsOf(model, 'terry').includes('/clone terry'), 'the bound id is still searchable');
  assert.equal(commandsOf(model, 'clone')[0], '/clone terry', 'the command name itself still opens the list');
});

test('Chinese names and descriptions follow the same rule as English ones', () => {
  const fixture = catalog([
    entry('settings', { description: '包含重启相关设置', category: 'a' }),
    entry('restart', { description: '重启实例', label: '重启', category: 'b' }),
  ]);
  const model = normalizeCommandCatalog(fixture, { panel: 'agent', agentId: 'alpha' });
  // The Chinese label is a name: it opens the list. The Chinese description is not.
  assert.deepEqual(commandsOf(model, '重'), ['/restart', '/settings']);
  assert.deepEqual(commandsOf(model, '设置'), ['/settings']);
});

test('both panels rank a fragment identically', () => {
  const fixture = catalog([
    entry('remote', { description: '控制 HASHI 远程连接', category: 'a' }),
    entry('hashideploy', { description: 'Deploy HASHI from source', scope: 'both', category: 'b' }),
    entry('hashilog', { description: 'Log tail', scope: 'both', category: 'b' }),
  ]);
  const agent = normalizeCommandCatalog(fixture, { panel: 'agent', agentId: 'alpha' });
  const global = normalizeCommandCatalog(fixture, { panel: 'global' });
  for (const query of ['has', '/has', 'hash']) {
    assert.deepEqual(commandsOf(agent, query), commandsOf(global, query), query);
  }
});

test('an empty query keeps the untouched category structure', () => {
  const model = normalizeCommandCatalog(hasFixture, { panel: 'agent', agentId: 'alpha' });
  assert.equal(model.categories.length, 2, 'two backend categories survive normalization');
  assert.equal(filterCommandPanel(model, ''), model.categories, 'same array, no re-ordering');
  assert.equal(filterCommandPanel(model, '   '), model.categories);
});

test('a search renders one ranked group, so no description hit can sit above a name hit', () => {
  const model = normalizeCommandCatalog(hasFixture, { panel: 'agent', agentId: 'alpha' });
  const groups = filterCommandPanel(model, 'has');
  assert.equal(groups.length, 1);
  assert.equal(groups[0].id, COMMAND_MATCH_GROUP_ID);
  assert.equal(groups[0].label, '', 'no invented heading');
});

test('repeated identical fragments never reshuffle the list', () => {
  const model = normalizeCommandCatalog(hasFixture, { panel: 'agent', agentId: 'alpha' });
  const first = commandsOf(model, 'has');
  for (let index = 0; index < 5; index += 1) {
    assert.deepEqual(commandsOf(model, 'has'), first);
  }
});

test('the slash picker uses the same rule and keeps disabled rows visible', () => {
  const rows = [
    { name: 'remote', description: '控制 HASHI 远程连接', enabled: true },
    { name: 'hashideploy', description: 'Deploy from source', enabled: false },
    { name: 'privacy', description: 'Privacy setting', enabled: true },
  ];
  const order = filterCommandMenu(rows, 'has').map((row) => row.name);
  assert.deepEqual(order, ['hashideploy', 'remote']);
  assert.equal(filterCommandMenu(rows, 'has')[0].enabled, false, 'disabled rows are ranked, not hidden');
  assert.deepEqual(filterCommandMenu(rows, '模型'), [], 'no match, no invented row');
  assert.equal(filterCommandMenu(rows, '').length, 3, 'an empty fragment keeps the catalog order');
});

test('the fragment helpers normalise slashes, case and stray spaces', () => {
  assert.deepEqual(normalizeCommandTerm('  /HaS '), { term: '/has', bare: 'has' });
  assert.deepEqual(normalizeCommandTerm(undefined), { term: '', bare: '' });
  const normalized = normalizeCommandTerm('has');
  assert.deepEqual(rankCommandMatch({ nameFields: ['hashideploy'] }, normalized), { tier: 1, offset: 0 });
  assert.deepEqual(rankCommandMatch({ nameFields: ['rehash'] }, normalized), { tier: 2, offset: 2 });
  assert.deepEqual(rankCommandMatch({ detailFields: ['mentions has'] }, normalized), { tier: 3, offset: 0 });
  assert.equal(rankCommandMatch({ nameFields: ['other'] }, normalized), null);
  assert.equal(rankCommandMatch({ nameFields: ['hashideploy'] }, normalizeCommandTerm('')), null);
});
