import assert from 'node:assert/strict';
import test from 'node:test';

import {
  agentRegistryStatus,
  agentStatusTone,
  agentRequiresInternet,
  selectRegistryAgents,
} from './agentRegistryPolicy.js';
import { getAgentRegistryText } from './agentRegistryText.js';
import {
  ChatSendError,
  chatSendErrorFromResponseBody,
  noInternetSendErrorText,
} from '../chat-panel/chatSendError.js';
import { isCommandInput } from '../chat-panel/messagePolicy.js';
import { WORKBENCH_UI_TEXT } from '../workbench-shell/workbenchText.js';

function onlineAgent(overrides = {}) {
  return {
    id: 'agent-1',
    name: 'agent-1',
    isActive: true,
    online: true,
    status: 'online',
    activeBackend: 'codex-cli',
    ...overrides,
  };
}

test('online: all online agents stay active regardless of backend', () => {
  const agents = [
    onlineAgent({ activeBackend: 'codex-cli' }),
    onlineAgent({ activeBackend: 'openrouter-api' }),
    onlineAgent({ activeBackend: 'deepseek-api' }),
    onlineAgent({ activeBackend: 'ollama-api' }),
    onlineAgent({ activeBackend: 'hli-api' }),
    onlineAgent({ activeBackend: 'shadow' }),
    onlineAgent({ activeBackend: 'her-v3', active_provider: 'deepseek' }),
    onlineAgent({ activeBackend: 'her-v3', active_provider: 'ollama' }),
  ];
  for (const agent of agents) {
    assert.equal(agentRegistryStatus(agent, { internetReachable: true }), 'active');
  }
});

test('offline: local inference agents stay active while cloud agents become no_internet', () => {
  const localAgents = [
    onlineAgent({ activeBackend: 'ollama-api' }),
    onlineAgent({ activeBackend: 'ollama' }),
    onlineAgent({ activeBackend: 'hli-api' }),
    onlineAgent({ activeBackend: 'hli' }),
    onlineAgent({ activeBackend: 'shadow' }),
    onlineAgent({ activeBackend: 'her-v3', active_provider: 'ollama' }),
    onlineAgent({ activeBackend: 'her-v3', provider: 'hli-api' }),
    onlineAgent({
      activeBackend: 'her-v3',
      allowedBackends: [{ engine: 'her-v3', provider: 'hli' }],
    }),
    onlineAgent({
      activeBackend: 'her-v2',
      allowed_backends: [{ engine: 'her-v2', active_provider: 'ollama-api' }],
    }),
  ];
  for (const agent of localAgents) {
    assert.equal(agentRequiresInternet(agent), false, `${agent.activeBackend} should not require internet`);
    assert.equal(agentRegistryStatus(agent, { internetReachable: false }), 'active');
  }

  const cloudAgents = [
    onlineAgent({ activeBackend: 'codex-cli' }),
    onlineAgent({ activeBackend: 'claude-cli' }),
    onlineAgent({ activeBackend: 'gemini-cli' }),
    onlineAgent({ activeBackend: 'openrouter-api' }),
    onlineAgent({ activeBackend: 'deepseek-api' }),
    onlineAgent({ activeBackend: 'her-v3', active_provider: 'deepseek' }),
    onlineAgent({ activeBackend: 'her-v3', provider: 'openrouter' }),
    onlineAgent({
      activeBackend: 'her-v3',
      allowedBackends: [{ engine: 'her-v3', provider: 'openai' }],
    }),
    onlineAgent({ activeBackend: 'her-v3' }),
  ];
  for (const agent of cloudAgents) {
    assert.equal(agentRequiresInternet(agent), true, `${agent.activeBackend} should require internet`);
    assert.equal(agentRegistryStatus(agent, { internetReachable: false }), 'no_internet');
  }
});

test('offline: switching backend or her-v3 provider to local immediately flips status back to active', () => {
  const codexAgent = onlineAgent({ activeBackend: 'codex-cli' });
  assert.equal(agentRegistryStatus(codexAgent, { internetReachable: false }), 'no_internet');

  const switchedToOllama = { ...codexAgent, activeBackend: 'ollama-api', engine: 'ollama-api' };
  assert.equal(agentRequiresInternet(switchedToOllama), false);
  assert.equal(agentRegistryStatus(switchedToOllama, { internetReachable: false }), 'active');

  const herCloud = onlineAgent({ activeBackend: 'her-v3', active_provider: 'deepseek' });
  assert.equal(agentRegistryStatus(herCloud, { internetReachable: false }), 'no_internet');

  const herLocal = { ...herCloud, active_provider: 'ollama' };
  assert.equal(agentRequiresInternet(herLocal), false);
  assert.equal(agentRegistryStatus(herLocal, { internetReachable: false }), 'active');
});

test('offline: inactive, stopped, starting, and degraded statuses are preserved', () => {
  assert.equal(agentRegistryStatus(onlineAgent({ isActive: false }), { internetReachable: false }), 'inactive');
  assert.equal(agentRegistryStatus(onlineAgent({ status: 'stopped' }), { internetReachable: false }), 'stopped');
  assert.equal(agentRegistryStatus(onlineAgent({ status: 'starting', online: false }), { internetReachable: false }), 'starting');
  assert.equal(agentRegistryStatus(onlineAgent({ status: 'failed', online: false }), { internetReachable: false }), 'degraded');
  assert.equal(agentRegistryStatus(onlineAgent({ online: false }), { internetReachable: false }), 'degraded');
});

test('selectRegistryAgents ranks active local agents ahead of no_internet cloud agents when offline', () => {
  const cloud = onlineAgent({ id: 'a-cloud', displayName: 'A Cloud', activeBackend: 'codex-cli' });
  const local = onlineAgent({ id: 'z-local', displayName: 'Z Local', activeBackend: 'ollama-api' });
  const { visible } = selectRegistryAgents([cloud, local], { internetReachable: false });
  assert.deepEqual(visible.map((a) => a.id), ['z-local', 'a-cloud']);
});

test('offline send error formatting and slash command exemption work across all 4 locales', () => {
  const clientErr = new ChatSendError('agent_no_internet', 503);
  const serverErr = chatSendErrorFromResponseBody(
    JSON.stringify({ ok: false, error_code: 'agent_no_internet' }),
    503,
  );
  assert.equal(serverErr.code, 'agent_no_internet');

  for (const [locale, expectedLabel] of [
    ['en', 'No internet'],
    ['zh-CN', '无外网'],
    ['zh-TW', '無外網'],
    ['ja', 'ネット未接続'],
  ]) {
    assert.equal(getAgentRegistryText(locale).no_internet, expectedLabel);
    const msg = noInternetSendErrorText(clientErr, WORKBENCH_UI_TEXT[locale]);
    assert.equal(msg, WORKBENCH_UI_TEXT[locale].sendFailedNoInternet);
    assert.equal(noInternetSendErrorText(serverErr, WORKBENCH_UI_TEXT[locale]), msg);
  }

  // Slash commands MUST NOT be blocked so user can switch backend/model offline.
  assert.equal(isCommandInput('/backend ollama-api'), true);
  assert.equal(isCommandInput('/model qwen2.5'), true);
  assert.equal(isCommandInput('/status'), true);
  assert.equal(isCommandInput('/help'), true);
  assert.equal(isCommandInput('hello cloud agent'), false);
});

import { allowedBackendsForSubmit } from './agentRegistryPolicy.js';

test('allowed backends: nothing extra picked leaves the field out', () => {
  assert.deepEqual(allowedBackendsForSubmit('her-v3', [], ['her-v3', 'codex-cli']), []);
});

test('allowed backends: extras submit with the default backend first', () => {
  const selection = allowedBackendsForSubmit('her-v3', ['codex-cli', 'deepseek-api'], ['her-v3', 'codex-cli', 'deepseek-api']);
  assert.deepEqual(selection, ['her-v3', 'codex-cli', 'deepseek-api']);
});

test('allowed backends: switching the default keeps it first and drops stale picks', () => {
  const catalogue = ['her-v3', 'codex-cli'];
  assert.deepEqual(
    allowedBackendsForSubmit('codex-cli', ['codex-cli', 'her-v3', 'retired-backend'], catalogue),
    ['codex-cli', 'her-v3'],
  );
  assert.deepEqual(allowedBackendsForSubmit('codex-cli', ['codex-cli', 'retired-backend'], catalogue), []);
  assert.deepEqual(allowedBackendsForSubmit('', ['codex-cli'], catalogue), []);
});

test('starting stays yellow until ready and an explicit startup failure turns red', () => {
  const agent = onlineAgent({ status: 'starting', online: false });
  assert.equal(agentStatusTone(agent), 'yellow');
  assert.equal(agentStatusTone({ ...agent, status: 'failed' }), 'red');
  assert.equal(agentStatusTone(onlineAgent()), 'green');
  assert.equal(agentStatusTone(onlineAgent(), 'no_internet'), 'yellow');
});
