import assert from 'node:assert/strict';
import test from 'node:test';
import {
  agentSupportsSystemRestart,
  applyUrlLanguageOverride,
  decodeStoredAgentId,
  decodeStoredAgentIds,
  decodeStoredBoolean,
  decodeStoredLanguage,
  detectWorkbenchLanguage,
  isAgentActive,
  mergeAgentMetadataUpdate,
  mergeRuntimeAgentSummary,
  normalizeWorkbenchAgent,
  orderSystemRestartAgents,
  readStoredPreference,
  selectAgentRecords,
  systemRestartPlan,
  WORKBENCH_LANGUAGE_IDS,
} from './runtimePolicy.js';

test('system restart plans map UI actions to exact non-interactive HASHI commands', () => {
  assert.deepEqual(systemRestartPlan('hot'), { action: 'hot', command: '/reboot max', commandName: 'reboot' });
  assert.deepEqual(systemRestartPlan('cold'), { action: 'cold', command: '/restart', commandName: 'restart' });
  assert.equal(systemRestartPlan('unknown'), null);

  const commandMap = {
    ready: [{ name: 'reboot', enabled: true }, { name: '/restart', enabled: true }],
    disabled: [{ name: 'restart', enabled: false }],
  };
  assert.equal(agentSupportsSystemRestart({ id: 'ready', online: true, isActive: true }, commandMap, 'hot'), true);
  assert.equal(agentSupportsSystemRestart({ id: 'ready', online: true, isActive: true }, commandMap, 'cold'), true);
  assert.equal(agentSupportsSystemRestart({ id: 'ready', online: false, isActive: true }, commandMap, 'hot'), true);
  assert.equal(agentSupportsSystemRestart({ id: 'disabled', online: true, isActive: true }, commandMap, 'cold'), false);
});

test('restart dispatch prefers an online Agent over an offline but active one', () => {
  const offlineActive = { id: 'offline', online: false, isActive: true };
  const onlineIdle = { id: 'online', online: true, isActive: true };
  // Online wins even though the offline Agent is explicitly selected/active.
  const ordered = orderSystemRestartAgents([offlineActive, onlineIdle], {
    activeId: 'offline',
    selectedIds: ['offline'],
  });
  assert.deepEqual(ordered.map((agent) => agent.id), ['online', 'offline']);

  // Among online Agents, the active one is preferred, then a selected one.
  const otherOnline = { id: 'other', online: true, isActive: true };
  assert.deepEqual(
    orderSystemRestartAgents([otherOnline, onlineIdle], {
      activeId: 'online',
      selectedIds: ['other'],
    }).map((agent) => agent.id),
    ['online', 'other'],
  );
});

test('HASHI snake-case display names normalize at Workbench ingress and after metadata saves', () => {
  const hydrated = normalizeWorkbenchAgent({
    id: 'agent-one',
    name: 'agent-one',
    display_name: 'Agent One',
    active_backend: 'her-v2',
    is_active: true,
  });
  assert.equal(hydrated.displayName, 'Agent One');
  assert.equal(hydrated.activeBackend, 'her-v2');
  assert.equal(hydrated.isActive, true);

  const updated = mergeAgentMetadataUpdate(
    { id: 'agent-one', name: 'agent-one', displayName: 'Old name', emoji: 'A' },
    { name: 'agent-one', display_name: 'New name', emoji: 'B' },
  );
  assert.equal(updated.id, 'agent-one');
  assert.equal(updated.displayName, 'New name');
  assert.equal(updated.emoji, 'B');
});

test('runtime summaries patch live state without discarding full Agent capabilities', () => {
  const current = normalizeWorkbenchAgent({
    id: 'agent-one',
    name: 'agent-one',
    online: true,
    allowed_backends: [{ engine: 'codex', model: 'gpt-6' }],
    backend_catalogue: { codex: { models: ['gpt-6'] } },
    workspaceDir: 'C:/workspace',
  });
  const merged = mergeRuntimeAgentSummary(current, {
    id: 'agent-one', online: false, status: 'offline', is_generating: false,
  });
  assert.equal(merged.online, false);
  assert.deepEqual(merged.allowedBackends, current.allowedBackends);
  assert.deepEqual(merged.backend_catalogue, current.backend_catalogue);
  assert.equal(merged.workspaceDir, current.workspaceDir);
});

test('stored Workbench preferences recover from unreadable and structurally invalid values', () => {
  const unreadable = {
    getItem() {
      throw new DOMException('blocked', 'SecurityError');
    },
  };
  const recovered = readStoredPreference(unreadable, 'key', [], decodeStoredAgentIds);
  assert.equal(recovered.recovered, true);
  assert.deepEqual(recovered.value, []);

  const invalid = readStoredPreference(
    { getItem: () => '{"agent":"not-an-array"}' },
    'key',
    [],
    decodeStoredAgentIds,
  );
  assert.equal(invalid.recovered, true);
  assert.deepEqual(invalid.value, []);
});

test('stored selections are bounded, unique string ids and reject unsupported preferences', () => {
  assert.deepEqual(
    decodeStoredAgentIds(JSON.stringify([' a ', 'a', 7, '', 'b']), 9),
    ['a', 'b'],
  );
  assert.equal(WORKBENCH_LANGUAGE_IDS.includes('en-AU'), false);
  assert.equal(decodeStoredLanguage('ZH-TW'), 'zh-TW');
  assert.equal(decodeStoredLanguage('zh'), 'zh-CN');
  assert.equal(decodeStoredLanguage('EN-AU'), 'en');
  assert.throws(() => decodeStoredLanguage('unsupported'));
  assert.equal(decodeStoredAgentId(' agent-1 '), 'agent-1');
  assert.throws(() => decodeStoredAgentId(''));
});

test('every selected Agent survives preference restore and saved panel order', () => {
  const ids = Array.from({ length: 21 }, (_, index) => `agent-${index}`);
  const agents = ids.map(id => ({ id, enabled: true, status: 'online' }));
  assert.deepEqual(decodeStoredAgentIds(JSON.stringify(ids)), ids);
  const order = [ids[20], ...ids.slice(0, 20)];
  assert.equal(order.length, 21);
  assert.deepEqual(selectAgentRecords(agents, ids, order).map(agent => agent.id), order);
});

test('stored boolean preferences accept only explicit true and false values', () => {
  assert.equal(decodeStoredBoolean('true'), true);
  assert.equal(decodeStoredBoolean('false'), false);
  for (const value of ['', 'TRUE', '1', 'yes', 'null']) {
    assert.throws(() => decodeStoredBoolean(value), TypeError);
  }
});

test('first-run language matches the complete supported set and Chinese scripts/regions', () => {
  const cases = [
    ['en-AU', 'en'], ['ja-JP', 'ja'], ['ko-KR', 'ko'], ['de-DE', 'de'],
    ['fr-CA', 'fr'], ['ru-RU', 'ru'], ['ar-SA', 'ar'],
    ['zh', 'zh-CN'], ['zh-CN', 'zh-CN'], ['zh-SG', 'zh-CN'],
    ['zh-TW', 'zh-TW'], ['zh-HK', 'zh-TW'], ['zh-MO', 'zh-TW'],
    ['zh-Hant-CN', 'zh-TW'], ['zh-Hans-TW', 'zh-CN'], ['zh_Hant', 'zh-TW'],
  ];
  for (const [candidate, expected] of cases) {
    assert.equal(detectWorkbenchLanguage({ systemLanguages: [candidate] }), expected, candidate);
  }
});

test('native language preferences take priority, with browser and English fallbacks', () => {
  const browser = { browserLanguages: ['de-DE', 'en-US'], browserLanguage: 'en-US' };
  assert.equal(detectWorkbenchLanguage({ ...browser, systemLanguages: ['ja-JP'] }), 'ja');
  assert.equal(detectWorkbenchLanguage({ ...browser, systemLanguages: [] }), 'de');
  assert.equal(detectWorkbenchLanguage({
    systemLanguages: [], browserLanguages: [], browserLanguage: 'fr-CA',
  }), 'fr');
  assert.equal(detectWorkbenchLanguage({ systemLanguages: [null, 'invalid locale', 'es-ES', 'zh-HK'] }), 'zh-TW');
  assert.equal(detectWorkbenchLanguage({ systemLanguages: ['es-ES', 'it-IT'] }), 'en');
  assert.equal(detectWorkbenchLanguage({
    systemLanguages: [], browserLanguages: [], browserLanguage: '',
  }), 'en');
});

test('saved language wins on later starts, and invalid storage recovers to system language', () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null };
  const start = (systemLanguage) => readStoredPreference(
    storage,
    'workbench-lang',
    detectWorkbenchLanguage({ systemLanguages: [systemLanguage] }),
    decodeStoredLanguage,
  );
  const firstStart = start('zh-HK');
  assert.equal(firstStart.value, 'zh-TW');
  assert.equal(firstStart.recovered, false);
  values.set('workbench-lang', firstStart.value);
  assert.equal(start('en-US').value, 'zh-TW');

  values.set('workbench-lang', 'ja');
  assert.equal(start('zh-CN').value, 'ja');
  values.set('workbench-lang', 'unsupported');
  assert.equal(start('ko-KR').value, 'ko');
  assert.equal(start('ko-KR').recovered, true);
});

test('selected panels ignore stale and inactive agent ids during initial hydration', () => {
  const agents = [
    { id: 'active', isActive: true },
    { id: 'inactive', is_active: false },
  ];
  assert.equal(isAgentActive(undefined), false);
  assert.equal(isAgentActive({ isActive: true, status: 'stopped' }), false);
  assert.equal(isAgentActive({ isActive: true, status: 'offline' }), true);
  assert.deepEqual(
    selectAgentRecords(agents, ['missing', 'inactive', 'active'], ['missing', 'active', 'inactive']),
    [agents[0]],
  );
});

test('URL ?lang= / ?language= override updates stored Workbench language and strips the query param', () => {
  const values = new Map([['workbench-lang', 'zh-CN']]);
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const replaced = [];
  const history = { replaceState: (_state, _title, url) => replaced.push(url) };

  assert.equal(
    applyUrlLanguageOverride({
      search: '?lang=en&tab=chat',
      storage,
      history,
      location: { pathname: '/', hash: '#panel' },
    }),
    'en',
  );
  assert.equal(values.get('workbench-lang'), 'en');
  assert.deepEqual(replaced, ['/?tab=chat#panel']);

  assert.equal(
    applyUrlLanguageOverride({
      search: '?language=zh',
      storage,
      history,
      location: { pathname: '/', hash: '' },
    }),
    'zh-CN',
  );
  assert.equal(values.get('workbench-lang'), 'zh-CN');
  assert.equal(replaced.at(-1), '/');

  // Unsupported language param is safely ignored without mutating storage.
  assert.equal(
    applyUrlLanguageOverride({
      search: '?lang=xx-invalid',
      storage,
      history,
      location: { pathname: '/', hash: '' },
    }),
    null,
  );
  assert.equal(values.get('workbench-lang'), 'zh-CN');
});
