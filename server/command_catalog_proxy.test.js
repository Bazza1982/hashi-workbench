import test from 'node:test';
import assert from 'node:assert/strict';
import {
  commandCatalogHeaders, commandCatalogTarget, handleCommandCatalogProxy,
} from './command_catalog_proxy.js';

function responseSink() {
  return {
    statusCode: 200, headers: {}, body: null,
    status(code) { this.statusCode = code; return this; },
    set(key, value) { this.headers[key] = value; return this; },
    type(value) { this.headers['content-type'] = value; return this; },
    json(payload) { this.body = payload; return this; },
    send(body) { this.body = body; return this; },
  };
}

function hashiResponse(status, payload) {
  return {
    status,
    headers: { get: () => 'application/json' },
    text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload)),
  };
}

test('the catalog target keeps the panel authoritative and never invents credentials', () => {
  assert.equal(commandCatalogTarget({ panel: 'agent', agentId: 'alpha' }),
    '/api/commands/catalog?panel=agent&agent_id=alpha');
  assert.equal(commandCatalogTarget({ panel: 'global', agentId: 'alpha', locale: 'zh-CN' }),
    '/api/commands/catalog?panel=global&locale=zh-CN',
  'the global panel must not be filtered by one Agent\'s policy');
  assert.equal(commandCatalogTarget({ panel: 'global', locale: 'not a locale' }),
    '/api/commands/catalog?panel=global');
  assert.throws(() => commandCatalogTarget({ panel: 'agent' }), /command_catalog_agent_invalid/);
  assert.throws(() => commandCatalogTarget({ panel: 'agent', agentId: '../../secret' }),
    /command_catalog_agent_invalid/);
  assert.throws(() => commandCatalogTarget({ panel: 'everything' }), /command_catalog_panel_invalid/);
  assert.throws(() => commandCatalogTarget({}), /command_catalog_panel_invalid/);

  const headers = commandCatalogHeaders({
    headers: { authorization: 'Bearer browser', 'x-workbench-session': 'sess', 'x-hashi-digest': 'no' },
  }, '');
  assert.deepEqual(headers, {
    Accept: 'application/json', 'Cache-Control': 'no-store',
    Authorization: 'Bearer browser', 'X-Workbench-Session': 'sess',
  });
});

test('an instance without the catalog route degrades instead of returning a blank panel', async () => {
  const res = responseSink();
  await handleCommandCatalogProxy({ query: { panel: 'agent', agent_id: 'alpha' }, headers: {} }, res, {
    gateway: { request: async () => hashiResponse(404, '<html>Not Found</html>') },
  });
  assert.equal(res.statusCode, 501);
  assert.equal(res.body.error_code, 'command_catalog_unsupported');
});

test('a real catalog answer is forwarded unchanged', async () => {
  const payload = {
    ok: true,
    contract: { type: 'hashi.command-catalog', version: 1 },
    commands: [{ name: 'reboot', scope: 'both' }],
  };
  const res = responseSink();
  await handleCommandCatalogProxy({ query: { panel: 'global' }, headers: {} }, res, {
    gateway: {
      request: async (target) => {
        assert.equal(target, '/api/commands/catalog?panel=global');
        return hashiResponse(200, payload);
      },
    },
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), payload);
  assert.equal(res.headers['Cache-Control'], 'no-store');
});

test('agent_not_found still reaches the panel instead of looking like an old instance', async () => {
  const res = responseSink();
  await handleCommandCatalogProxy({ query: { panel: 'agent', agent_id: 'ghost' }, headers: {} }, res, {
    gateway: { request: async () => hashiResponse(404, { ok: false, error_code: 'agent_not_found' }) },
  });
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.error_code, 'agent_not_found');
});

test('gateway failures and bad queries are named, never thrown at the browser', async () => {
  const offline = responseSink();
  await handleCommandCatalogProxy({ query: { panel: 'agent', agent_id: 'alpha' }, headers: {} }, offline, {
    gateway: { request: async () => { throw Object.assign(new Error('offline'), { code: 'hashi_connection_unavailable' }); } },
  });
  assert.equal(offline.statusCode, 503);
  assert.equal(offline.body.error_code, 'hashi_connection_unavailable');

  const bad = responseSink();
  await handleCommandCatalogProxy({ query: { panel: 'nope' }, headers: {} }, bad, {
    gateway: { request: async () => { throw new Error('must not be called'); } },
  });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.error_code, 'command_catalog_panel_invalid');
});
