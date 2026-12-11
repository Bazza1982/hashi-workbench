import assert from 'node:assert/strict';
import test from 'node:test';

import {
  catalogueResponseMatchesView,
  connectionIdentityChanged,
  connectionViewIdentity,
  stableViewNamespace,
} from './connectionIdentityPolicy.js';
import { desktopContextProjection } from './useDesktopProjection.js';

test('temporary missing identity preserves the verified route identity', () => {
  const verified={authorization:'owner-a',instance:'hashi4'};
  assert.deepEqual(connectionViewIdentity({},verified),verified);
  assert.equal(connectionIdentityChanged(verified,connectionViewIdentity({},verified)),false);
});

test('catalogue responses must match the complete verified connection and epoch', () => {
  const config = {
    bridgeMode: 'remote-gateway',
    bridgeUApi: 'https://a.example',
    hashi: {
      active_connection: 'a',
      authorization_namespace: 'owner-a',
      authenticated_instance_id: 'HASHI3',
      connection_epoch: 7,
      connections: [{ id: 'a', remote_url: 'https://a.example' }],
    },
  };
  const payload = {
    workbench_scope: {
      bridge_mode: 'remote-gateway',
      connection_id: 'a',
      remote_url: 'https://a.example',
      authorization_namespace: 'owner-a',
      authenticated_instance_id: 'hashi3',
      schema_generation: 1,
      connection_epoch: 7,
    },
  };
  assert.equal(catalogueResponseMatchesView(payload, config), true);
  for (const changed of [
    { connection_id: 'b' },
    { remote_url: 'https://replacement.example' },
    { authorization_namespace: 'owner-b' },
    { authenticated_instance_id: 'hashi4' },
    { connection_epoch: 6 },
  ]) {
    assert.equal(catalogueResponseMatchesView({
      workbench_scope: { ...payload.workbench_scope, ...changed },
    }, config), false);
  }
  assert.equal(catalogueResponseMatchesView({}, config), false);
  assert.equal(catalogueResponseMatchesView(payload, {
    ...config,
    hashi: { ...config.hashi, authenticated_instance_id: '' },
  }), false);
});

test('legacy catalogue responses remain bound to the configured local endpoint', () => {
  const payload = { workbench_scope: {
    bridge_mode: 'legacy-local',
    connection_id: 'legacy-local',
    remote_url: 'http://127.0.0.1:4000',
  } };
  assert.equal(catalogueResponseMatchesView(payload, {
    bridgeMode: 'legacy-local', bridgeUApi: 'http://127.0.0.1:4000',
  }), true);
  assert.equal(catalogueResponseMatchesView(payload, {
    bridgeMode: 'legacy-local', bridgeUApi: 'http://127.0.0.1:5000',
  }), false);
});

test('stable namespaces restore the same instance and isolate a verified different instance', () => {
  const first=stableViewNamespace('route','http://gateway',{
    authorization_namespace:'owner-a',authenticated_instance_id:'HASHI4',
  });
  const returning=stableViewNamespace('route','http://gateway',{
    authorization:'owner-a',instance:'hashi4',
  });
  const changed=stableViewNamespace('route','http://gateway',{
    authorization_namespace:'owner-a',authenticated_instance_id:'HASHI5',
  });
  assert.equal(returning,first);
  assert.notEqual(changed,first);
});

test('Desktop projection publishes the same verified connection generation as the browser view', () => {
  const projected = desktopContextProjection({
    hashi: {
      active_connection: 'a', authorization_namespace: 'owner-a',
      authenticated_instance_id: 'HASHI3', connection_epoch: 7,
      connections: [{ id: 'a', remote_url: 'https://a.example' }],
    },
    telegramActiveId: 'agent-a',
    agents: [{ id: 'agent-a', displayName: 'Agent A' }],
    stateMap: { 'agent-a': { sessionId: 'session-a', contextGeneration: 3, busy: true } },
    language: 'en',
  });
  assert.deepEqual(projected, {
    connection_id: 'a', remote_url: 'https://a.example',
    authorization_namespace: 'owner-a', authenticated_instance_id: 'HASHI3',
    connection_epoch: 7, agent_id: 'agent-a', agent_label: 'Agent A',
    session_id: 'session-a', context_generation: 3, language: 'en', task_state: 'working',
  });
});
