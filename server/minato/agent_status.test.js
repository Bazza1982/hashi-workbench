import assert from 'node:assert/strict';
import test from 'node:test';
import { createMinatoAgentStatus } from './agent_status.js';
import { MinatoSurfaceService } from './surface_service.js';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('Minato renders local projects and canvases while Agent status is still unavailable', async () => {
  const pending = deferred();
  let refreshes = 0;
  let snapshot = [{ id: 'a', name: 'A', online: true, isActive: true }];
  const notices = [];
  const status = createMinatoAgentStatus({
    source: () => 'instance-a',
    getAgents: () => snapshot,
    refresh: () => { refreshes += 1; return pending.promise; },
    onChange: () => notices.push('changed'),
    now: () => 100,
  });
  const service = new MinatoSurfaceService({
    listProjects: () => [{slug:'local',name:'Local'}],
    readProjectEntries: () => [],
    listAgents: () => status.read(),
    listCanvases: () => [{id:'local-canvas',title:'Local canvas'}],
    getCanvasBinding: () => ({ project_ref: 'Local' }),
    listArtefacts: () => [],
  });
  const manifest = await Promise.race([
    service.getManifest(),
    new Promise((_, reject) => setTimeout(() => reject(new Error('local surface waited for Agent status')), 300)),
  ]);
  assert.equal(manifest.projects.length, 1);
  assert.equal(manifest.views.find(view => view.kind === 'canvas_library').items.length, 1);
  assert.equal(manifest.views.find(view => view.kind === 'agent_party').items[0].status, 'offline');
  assert.ok(manifest.warnings.some(item => item.code === 'MINATO_AGENT_STATUS_DEGRADED'));
  assert.equal(refreshes, 1);
  status.read();
  assert.equal(refreshes, 1, 'overlapping reads share one status request');

  snapshot = [{id:'a',name:'A',online:true,isActive:true}];
  pending.resolve();
  await tick();
  assert.equal(notices.length, 1);
  const recovered = await service.getManifest();
  assert.equal(recovered.views.find(view => view.kind === 'agent_party').items[0].status, 'online');
  assert.equal(recovered.warnings.some(item => item.code === 'MINATO_AGENT_STATUS_DEGRADED'), false);
  assert.equal(refreshes, 1);
});

test('old backend completions cannot update a newer backend status', async () => {
  const a = deferred(), b = deferred();
  let key = 'source-a';
  const notices = [];
  const status = createMinatoAgentStatus({
    source: () => key,
    getAgents: () => [],
    refresh: () => key === 'source-a' ? a.promise : b.promise,
    onChange: () => notices.push(key),
    now: () => 100,
  });
  assert.equal(status.read().degraded, true);
  await tick();
  key = 'source-b';
  assert.equal(status.read().degraded, true);
  await tick();
  a.resolve();
  await tick();
  assert.deepEqual(notices, [], 'late completion from previous source is ignored');
  b.resolve();
  await tick();
  assert.equal(status.read().degraded, false);
  assert.deepEqual(notices, ['source-b']);
});

test('failed status refresh remains degraded and a later refresh can recover', async () => {
  let time = 100;
  const attempts = [deferred(), deferred()];
  let refreshes = 0;
  const notices = [];
  const status = createMinatoAgentStatus({
    source: () => 'instance',
    getAgents: () => [{ id:'a', name:'A', online:true }],
    refresh: () => attempts[refreshes++].promise,
    onChange: () => notices.push('changed'),
    now: () => time,
    refreshInterval: 1000,
  });
  assert.equal(status.read().agents[0].online, false);
  await tick();
  attempts[0].reject(new Error('offline'));
  await tick();
  assert.equal(status.read().degraded, true);
  assert.equal(refreshes, 1, 'failed refresh is rate limited');
  time += 1000;
  assert.equal(status.read().degraded, true);
  await tick();
  attempts[1].resolve();
  await tick();
  assert.equal(status.read().degraded, false);
  assert.equal(status.read().agents[0].online, true);
  assert.equal(notices.length, 2);
});

test('F11: a periodic status refresh keeps verified Agents online instead of flapping offline', async () => {
  let time = 100;
  const attempts = [deferred(), deferred()];
  let refreshes = 0;
  const status = createMinatoAgentStatus({
    source: () => 'instance',
    getAgents: () => [{ id: 'a', name: 'A', online: true }],
    refresh: () => attempts[refreshes++].promise,
    now: () => time,
    refreshInterval: 1000,
  });

  status.read();
  await tick();
  attempts[0].resolve();
  await tick();
  assert.equal(status.read().agents[0].online, true);

  time += 1000;
  const duringRefresh = status.read();
  assert.equal(duringRefresh.agents[0].online, true, 'an in-flight re-read keeps the settled status');
  assert.equal(duringRefresh.degraded, false, 're-reading a healthy backend is not degradation');
  await tick();
  assert.equal(refreshes, 2, 'the interval starts a fresh status read');

  attempts[1].reject(new Error('agent status unavailable'));
  await tick();
  assert.equal(status.read().agents[0].online, false, 'a failed read still reports Agents offline');
  assert.equal(status.read().degraded, true);
});

test('no configured backend returns immediately without requesting Agent status', () => {
  let refreshes = 0;
  const status = createMinatoAgentStatus({
    source: () => '',
    getAgents: () => [{ id:'cached', online:true }],
    refresh: () => { refreshes += 1; },
  });
  const result = status.read();
  assert.equal(result.degraded, false, 'no backend is a normal standalone setup');
  assert.equal(result.agents[0].online, false, 'an unverified cached Agent cannot appear online');
  assert.equal(refreshes, 0);
});
