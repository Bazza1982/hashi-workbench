import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('missing device agent registry renders an empty Workbench instead of crashing', async () => {
  const previous = process.env.BRIDGE_U_AGENTS_JSON;
  process.env.BRIDGE_U_AGENTS_JSON = path.join(
    os.tmpdir(),
    `hashi-missing-agents-${process.pid}-${Date.now()}.json`,
  );
  try {
    const module = await import(`./agents.js?missing-registry=${Date.now()}`);
    assert.deepEqual(module.getAgents(), []);
    assert.deepEqual([...module.getAgentMap().entries()], []);
  } finally {
    if (previous === undefined) delete process.env.BRIDGE_U_AGENTS_JSON;
    else process.env.BRIDGE_U_AGENTS_JSON = previous;
  }
});

test('configured registry retains inactive agents and persists lifecycle changes atomically', async () => {
  const previous = process.env.BRIDGE_U_AGENTS_JSON;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-agent-registry-'));
  const registry = path.join(root, 'agents.json');
  fs.writeFileSync(registry, JSON.stringify({
    global: { primary_agent: 'active-agent' },
    agents: [
      {
        name: 'active-agent',
        display_name: 'Active Agent',
        workspace_dir: 'workspaces/active-agent',
        type: 'flex',
        engine: 'her',
        active_backend: 'codex-cli',
        allowed_backends: [{ engine: 'codex-cli', model: 'gpt-5.4' }],
        is_active: true,
      },
      {
        name: 'inactive-agent',
        workspace_dir: 'workspaces/inactive-agent',
        type: 'flex',
        active_backend: 'grok-cli',
        allowed_backends: [{ engine: 'grok-cli', model: 'grok-4.5' }],
        is_active: false,
      },
    ],
  }), 'utf8');
  process.env.BRIDGE_U_AGENTS_JSON = registry;
  try {
    const module = await import(`./agents.js?lifecycle-registry=${Date.now()}`);
    assert.deepEqual(module.getAgents().map((agent) => agent.id), ['active-agent']);
    assert.equal(module.getConfiguredAgents().find((agent) => agent.id === 'active-agent').primary, true);
    assert.equal(module.getConfiguredAgents().find((agent) => agent.id === 'inactive-agent').primary, false);
    assert.deepEqual(
      module.getConfiguredAgents().map((agent) => [agent.id, agent.isActive]),
      [['active-agent', true], ['inactive-agent', false]],
    );

    const merged = module.mergeAgentRegistries(module.getConfiguredAgents(), [{
      id: 'active-agent',
      online: true,
      status: 'online',
      active_backend: 'codex-cli',
      model: 'gpt-5.4',
    }]);
    const mergedActive = merged.find((agent) => agent.id === 'active-agent');
    assert.equal(mergedActive.online, true);
    assert.equal(mergedActive.status, 'online');
    assert.equal(mergedActive.engine, 'codex-cli');
    assert.equal(mergedActive.activeBackend, 'codex-cli');
    assert.equal(merged.find((agent) => agent.id === 'inactive-agent').status, 'inactive');

    const stopped = module.mergeAgentRegistries(module.getConfiguredAgents(), [{
      id: 'active-agent', online: false, status: 'stopped',
    }]);
    assert.equal(stopped.find((agent) => agent.id === 'active-agent').status, 'stopped');
    assert.equal(stopped.find((agent) => agent.id === 'active-agent').isActive, true);

    const mergedWithoutLiveStatus = module.mergeAgentRegistries(module.getConfiguredAgents(), [{
      id: 'active-agent',
      online: true,
      active_backend: 'codex-cli',
      model: 'gpt-5.4',
    }]);
    assert.equal(mergedWithoutLiveStatus.find((agent) => agent.id === 'active-agent').status, 'online');

    const remoteOnly = module.mergeAgentRegistries([], [{
      id: 'remote-agent',
      name: 'remote-agent',
      display_name: 'Remote Agent',
      online: true,
    }]);
    assert.equal(remoteOnly[0].displayName, 'Remote Agent');

    const metadataPayload = module.normalizeAgentMetadataPayload({
      ok: true,
      agent: { id: 'remote-agent', name: 'remote-agent', display_name: 'Renamed Agent' },
    });
    assert.equal(metadataPayload.agent.displayName, 'Renamed Agent');
    assert.equal(metadataPayload.agent.display_name, 'Renamed Agent');

    module.replaceLiveAgentSnapshot([{
      id: 'active-agent',
      name: 'active-agent',
      display_name: 'HASHI Authoritative Name',
      emoji: '🌙',
      online: true,
      status: 'online',
      active_backend: 'codex-cli',
      model: 'gpt-5.4',
    }]);
    assert.equal(module.getAgentMap().get('active-agent').online, true);
    assert.equal(module.getAgentMap().has('inactive-agent'), false);
    const authoritative = module.getEffectiveAgents({ authoritativeLive: true });
    assert.deepEqual(authoritative.map((agent) => agent.id), ['active-agent']);
    assert.equal(authoritative[0].displayName, 'HASHI Authoritative Name');
    assert.equal(authoritative[0].emoji, '🌙');

    module.replaceLiveAgentSnapshot([{
      id: 'remote-only-agent', name: 'Remote Only', online: true, status: 'online',
    }]);
    module.markLiveAgentsUnavailable();
    assert.equal(module.getAgentMap().get('remote-only-agent').online, false);
    assert.equal(module.getAgentMap().get('remote-only-agent').status, 'offline');
    assert.equal(module.getEffectiveAgents().some((agent) => agent.id === 'remote-only-agent'), true);

    module.replaceLiveAgentSnapshot([]);
    assert.equal(module.getAgentMap().get('active-agent').online, false);
    assert.equal(module.getAgentMap().has('remote-only-agent'), false);

    const activated = module.updateAgentActive('inactive-agent', true);
    assert.equal(activated.isActive, true);
    assert.equal(JSON.parse(fs.readFileSync(registry, 'utf8')).agents[1].is_active, true);
    assert.equal(fs.readdirSync(root).some((name) => name.includes('.tmp-')), false);
  } finally {
    if (previous === undefined) delete process.env.BRIDGE_U_AGENTS_JSON;
    else process.env.BRIDGE_U_AGENTS_JSON = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('runtime and initial Agent projections omit repeated catalogue payloads without losing capabilities', async () => {
  const module = await import(`./agents.js?projection=${Date.now()}`);
  const full = {
    id: 'agent',
    name: 'agent',
    online: true,
    status: 'online',
    is_generating: true,
    allowed_backends: [{ engine: 'codex', model: 'gpt-6' }],
    backend_catalogue: { codex: { models: Array.from({ length: 100 }, (_, index) => `model-${index}`) } },
    workspaceDir: 'C:/workspace',
  };
  const runtime = module.runtimeAgentSummary(full);
  assert.equal(runtime.online, true);
  assert.equal(runtime.is_generating, true);
  assert.equal(Object.hasOwn(runtime, 'backend_catalogue'), false);
  assert.equal(Object.hasOwn(runtime, 'allowed_backends'), false);
  const initial = module.workbenchConfigAgent(full);
  assert.deepEqual(initial.allowedBackends, full.allowed_backends);
  assert.equal(Object.hasOwn(initial, 'allowed_backends'), false);
  assert.equal(Object.hasOwn(initial, 'backend_catalogue'), false);
});

test('initial projection keeps only the effective HERV3 choices needed by this Agent', async () => {
  const module=await import('./agents.js');
  const raw={id:'scoped',allowed_backends:[{engine:'her-v3',provider:'deepseek',model:'allowed'}],
    backend_catalogue:{ok:true,backends:{
      'codex-cli':{models:['UNRELATED_LARGE_CATALOGUE']},
      'her-v3':{available:true,providers:{
        deepseek:{engine:'deepseek',available:true,status:'stable',label:'DeepSeek',
          models:['allowed','agent-only'],default_model:'allowed',
          model_efforts:{allowed:['off'],'agent-only':['off','high']},secret:'DO_NOT_FORWARD'},
      }},
    }}};
  const before=structuredClone(raw),view=module.workbenchConfigAgent(raw);
  assert.equal(Object.hasOwn(view,'backend_catalogue'),false);
  const row=view.allowedBackends[0];
  assert.deepEqual(row.providers.deepseek.models,['allowed','agent-only']);
  assert.deepEqual(row.providers.deepseek.model_efforts,raw.backend_catalogue.backends['her-v3'].providers.deepseek.model_efforts);
  assert.equal(JSON.stringify(view).includes('UNRELATED_LARGE_CATALOGUE'),false);
  assert.equal(JSON.stringify(view).includes('DO_NOT_FORWARD'),false);
  assert.deepEqual(raw,before);
  assert.equal(Object.hasOwn(module.runtimeAgentSummary(raw),'allowedBackends'),false);
});

test('an effective HERV3 catalogue qualifies the legacy row for model and effort controls', async () => {
  const { workbenchConfigAgent } = await import('./agents.js');
  const { backendCatalogueForAgent, effortOptionsForModel, providerModelChoicesForBackend } =
    await import('../src/features/chat-panel/modelCataloguePolicy.js');
  const raw = {
    id: 'scoped', active_backend: 'her-v3', provider: 'deepseek', model: 'deepseek-flash',
    presentation_status: { engine: 'her-v3', effort: 'high' },
    allowed_backends: [{ engine: 'her-v2', model: 'role-configured' }],
    backend_catalogue: { ok: true, backends: { 'her-v3': { available: true, providers: {
      deepseek: {
        available: true,
        models: ['deepseek-flash', 'deepseek-v4-pro'],
        model_efforts: {
          'deepseek-flash': ['off', 'high', 'max'],
          'deepseek-v4-pro': ['off', 'high', 'max'],
        },
      },
      other: { available: true, models: ['no-effort'], model_efforts: { 'no-effort': [] } },
    } } } },
  };
  const view = workbenchConfigAgent(raw);
  const effective = backendCatalogueForAgent(
    { 'her-v3': { providers: { unrelated: { available: true, models: ['ungranted'] } } } },
    view.allowedBackends,
  );
  assert.equal(view.allowedBackends[0].engine, 'her-v3');
  assert.deepEqual(
    providerModelChoicesForBackend(effective, 'her-v3').map(choice => choice.model),
    ['deepseek-flash', 'deepseek-v4-pro', 'no-effort'],
  );
  assert.deepEqual(effortOptionsForModel(effective, 'her-v3', 'deepseek-v4-pro', {}, 'deepseek'),
    ['off', 'high', 'max']);
  assert.deepEqual(effortOptionsForModel(effective, 'her-v3', 'no-effort', {}, 'other'), []);
  assert.equal(view.presentation_status.effort, 'high');
  assert.equal(raw.allowed_backends[0].engine, 'her-v2');

  const fixedRole = workbenchConfigAgent({ ...raw, active_backend: 'her-v2', backend_catalogue: undefined });
  assert.equal(fixedRole.allowedBackends[0].engine, 'her-v2');
});

for(const catalogue of [undefined,{ok:false,backends:{}},{ok:true,backends:{}},
  {ok:true,backends:{'her-v3':{available:false,providers:{deepseek:{available:true,models:['not-qualified']}}}}}]){
  test('missing or unconfirmed Agent catalogue never becomes a global Provider grant: '+JSON.stringify(catalogue),async()=>{
    const module=await import('./agents.js');
    const view=module.workbenchConfigAgent({id:'unqualified',backend_catalogue:catalogue,
      allowed_backends:[{engine:'her-v3',provider:'deepseek',model:'current',providers:{
        injected:{available:true,models:['not-qualified']},
      }}]});
    assert.deepEqual(view.allowedBackends[0].providers,{});
    assert.equal(view.allowedBackends[0].model,'current');
  });
}

test('portable @home workspace paths resolve relative to the HASHI data root', async () => {
  const previousHashi = process.env.HASHI_WORKBENCH_AGENTS_JSON;
  const previousBridge = process.env.BRIDGE_U_AGENTS_JSON;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-portable-agent-registry-'));
  const registry = path.join(root, 'agents.json');
  fs.writeFileSync(registry, JSON.stringify({
    agents: [{
      name: 'agent',
      workspace_dir: '@home/workspaces/portable',
      type: 'flex',
      active_backend: 'her-v2',
      is_active: true,
    }],
  }), 'utf8');
  process.env.HASHI_WORKBENCH_AGENTS_JSON = registry;
  delete process.env.BRIDGE_U_AGENTS_JSON;
  try {
    const module = await import(`./agents.js?portable-home=${Date.now()}`);
    const [agent] = module.getConfiguredAgents();
    assert.equal(agent.workspaceDir, path.join(root, 'workspaces', 'portable'));
    assert.equal(
      agent.transcriptPath,
      path.join(root, 'workspaces', 'portable', 'transcript.jsonl'),
    );
    assert.equal(agent.workspaceDir.includes('@home'), false);
  } finally {
    if (previousHashi === undefined) delete process.env.HASHI_WORKBENCH_AGENTS_JSON;
    else process.env.HASHI_WORKBENCH_AGENTS_JSON = previousHashi;
    if (previousBridge === undefined) delete process.env.BRIDGE_U_AGENTS_JSON;
    else process.env.BRIDGE_U_AGENTS_JSON = previousBridge;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('foreign absolute workspace paths retain their source syntax and are never opened locally', async () => {
  const previousHashi = process.env.HASHI_WORKBENCH_AGENTS_JSON;
  const previousBridge = process.env.BRIDGE_U_AGENTS_JSON;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-foreign-agent-registry-'));
  const registry = path.join(root, 'agents.json');
  fs.writeFileSync(registry, JSON.stringify({
    agents: [{
      name: 'foreign-agent',
      workspace_dir: '/home/lily/projects/hashi-workbench-v2',
      type: 'flex',
      active_backend: 'her-v2',
      is_active: true,
    }],
  }), 'utf8');
  process.env.HASHI_WORKBENCH_AGENTS_JSON = registry;
  delete process.env.BRIDGE_U_AGENTS_JSON;
  try {
    const module = await import(`./agents.js?foreign-path=${Date.now()}`);
    const [agent] = module.getConfiguredAgents();
    assert.equal(agent.workspaceDir, '/home/lily/projects/hashi-workbench-v2');
    assert.equal(agent.workspacePathKind, 'posix');
    if (process.platform === 'win32') assert.equal(agent.transcriptPath, null);
    else assert.equal(agent.transcriptPath, '/home/lily/projects/hashi-workbench-v2/transcript.jsonl');
  } finally {
    if (previousHashi === undefined) delete process.env.HASHI_WORKBENCH_AGENTS_JSON;
    else process.env.HASHI_WORKBENCH_AGENTS_JSON = previousHashi;
    if (previousBridge === undefined) delete process.env.BRIDGE_U_AGENTS_JSON;
    else process.env.BRIDGE_U_AGENTS_JSON = previousBridge;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('managed model selector resolves the actual Worker engine through the compact Agent roster', async () => {
  const { workbenchConfigAgent } = await import('./agents.js');
  const { backendCatalogueForAgent, providerModelChoicesForBackend, findMatchingProviderModelChoice } =
    await import('../src/features/chat-panel/modelCataloguePolicy.js');
  const model = 'hashi-deepseek-flash';
  const provider = { available: true, engine: 'openai-compatible', label: 'OpenAI-compatible', models: [model] };
  const select = (providers, managed = true) => {
    const view = workbenchConfigAgent({ id: 'tutor', active_backend: 'her-v3',
      allowed_backends: [{ engine: 'her-v3' }],
      backend_catalogue: { ok: true, backends: { 'her-v3': { available: true, providers } } } });
    return providerModelChoicesForBackend(backendCatalogueForAgent({}, view.allowedBackends), 'her-v3', managed);
  };
  const choices = select({ hub: provider });
  assert.equal(choices.length, 1);
  assert.equal(findMatchingProviderModelChoice(choices, 'OpenAI-compatible', model)?.provider, 'hub');
  assert.equal(choices[0].label, 'DeepSeek Flash');
  assert.equal(select({ hub: provider }, false)[0].label, 'OpenAI-compatible · ' + model);
  assert.equal(findMatchingProviderModelChoice(choices, 'removed', model, { exact: true }), null);
  const multiple = select({ hub: provider, another: provider });
  assert.equal(multiple.length, 2);
  assert.notEqual(multiple[0].label, multiple[1].label);
  assert.equal(findMatchingProviderModelChoice(multiple, 'openai-compatible', model), null);
  assert.equal(findMatchingProviderModelChoice(multiple, 'another', model, { exact: true }).provider, 'another');
});
