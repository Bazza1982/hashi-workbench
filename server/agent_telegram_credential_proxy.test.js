import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  getAgentTelegramCredentialViaBridge,
  publicTelegramCredentialPayload,
  replaceAgentTelegramCredentialViaBridge,
  sanitizeTelegramCredentialBody,
  sanitizeTelegramMirrorPolicyBody,
  updateAgentTelegramMirrorPolicyViaBridge,
} from './agent_telegram_credential_proxy.js';
import {
  containsPrivateRequestContent,
  containsPrivateUpstreamContent,
} from './request_privacy_policy.js';

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const serverSource = fs.readFileSync(path.join(currentDirectory, 'index.js'), 'utf8');
const TOKEN = '123456:abcdefghijklmnopqrstuvwxyz_ABCDEFGHI';
const REVISION = 'a'.repeat(64);

test('legacy status preserves manual recovery without fabricating continuation support', () => {
  const legacy = publicTelegramCredentialPayload({
    ok: true, agent_id: 'lily', credential_revision: REVISION, configured: true,
    runtime_active: true, activation_status: 'pending', activation_required: 'agent_restart',
  });
  assert.equal(legacy.activation_required, 'agent_restart');
  assert.equal(Object.hasOwn(legacy, 'activation_retry_allowed'), false);
  assert.equal(Object.hasOwn(legacy, 'activation_waiting'), false);
  assert.equal(Object.hasOwn(legacy, 'activation_lifecycle_id'), false);
});

test('credential projection preserves a bounded idle continuation and its exact operation', () => {
  const projected = publicTelegramCredentialPayload({
    ok: true, agent_id: 'lily', credential_revision: REVISION, configured: true,
    runtime_active: true, authorized_user_configured: true, activation_status: 'pending',
    activation_required: 'agent_idle', activation_waiting: true, activation_retry_allowed: false,
    activation_lifecycle_id: 'creation-lily-1', activation_operation_id: 'b'.repeat(32),
    inbound_connected: false, outbound_connected: true, bidirectional_ready: true,
    token: TOKEN, unexpected_private_detail: TOKEN,
  });
  assert.equal(projected.activation_required, 'agent_idle');
  assert.equal(projected.activation_waiting, true);
  assert.equal(projected.activation_retry_allowed, false);
  assert.equal(projected.activation_lifecycle_id, 'creation-lily-1');
  assert.equal(projected.activation_operation_id, 'b'.repeat(32));
  assert.equal(projected.bidirectional_ready, false);
  assert.equal(JSON.stringify(projected).includes(TOKEN), false);
});

test('activation retry has no credential write and rejects unknown body fields', async () => {
  const { sanitizeTelegramActivationBody, activateAgentTelegramCredentialViaBridge } =
    await import('./agent_telegram_credential_proxy.js');
  const body = { expected_revision: REVISION, expected_lifecycle_id: 'creation-lily-1' };
  assert.deepEqual(sanitizeTelegramActivationBody(body), body);
  for (const invalid of [{...body, token:TOKEN}, {...body, command:'/reboot max'},
    {...body,expected_lifecycle_id:''}, {...body,expected_revision:'old'}]) {
    assert.equal(sanitizeTelegramActivationBody(invalid), null);
  }
  const requests = [];
  const result = await activateAgentTelegramCredentialViaBridge({
    agentId:'lily', body, bridgeRequest:async (url, init) => {
      requests.push({url, init});
      return response(200, {ok:true,agent_id:'lily',credential_revision:REVISION,
        configured:true,runtime_active:true,authorized_user_configured:true,
        activation_status:'activating',activation_operation_id:'b'.repeat(32)});
    },
  });
  assert.equal(requests.length,1);
  assert.equal(requests[0].url,'/api/admin/agents/lily/telegram-activation');
  assert.equal(requests[0].init.method,'POST');
  assert.deepEqual(JSON.parse(requests[0].init.body),body);
  assert.equal(result.payload.activation_operation_id,'b'.repeat(32));
  assert.equal(JSON.stringify(requests).includes(TOKEN),false);
});

test('credential projection preserves activation failure and never promotes outbound-only readiness', () => {
  const upstream = {
    ok: true, agent_id: 'lily', credential_revision: REVISION,
    configured: true, authorized_user_configured: true,
    runtime_active: true, activation_status: 'pending',
    activation_error_code: 'AGENT_BUSY', inbound_connected: false,
    outbound_connected: true, bidirectional_ready: true,
  };
  const result = publicTelegramCredentialPayload(upstream);
  assert.equal(result.activation_status, 'pending');
  assert.equal(result.activation_error_code, 'AGENT_BUSY');
  assert.equal(result.bidirectional_ready, false);
  const mismatch = publicTelegramCredentialPayload({ ...upstream, connection_reason: 'bot_identity_mismatch' });
  assert.equal(mismatch.connection_reason, 'bot_identity_mismatch');
  const hidden = publicTelegramCredentialPayload({ ...upstream, connection_reason: TOKEN });
  assert.equal(JSON.stringify(hidden).includes(TOKEN), false);
  const connected = publicTelegramCredentialPayload({
    ...upstream, activation_status: 'connected', inbound_connected: true,
  });
  assert.equal(connected.bidirectional_ready, true);
  const noUser = publicTelegramCredentialPayload({
    ...upstream, authorized_user_configured: false,
    activation_status: 'user_required', inbound_connected: true,
  });
  assert.equal(noUser.activation_status, 'user_required');
  assert.equal(noUser.bidirectional_ready, false);
  const inconsistent = publicTelegramCredentialPayload({
    ...upstream, authorized_user_configured: false,
    activation_status: 'connected', inbound_connected: true,
  });
  assert.equal(inconsistent.bidirectional_ready, false);
  const inboundOnly = publicTelegramCredentialPayload({
    ...upstream, activation_status: 'connected', inbound_connected: true,
    outbound_connected: false,
  });
  assert.equal(inboundOnly.inbound_connected, true);
  assert.equal(inboundOnly.outbound_connected, false);
  assert.equal(inboundOnly.bidirectional_ready, false);
  const unsafe = publicTelegramCredentialPayload({
    ...upstream, activation_error_code: TOKEN, activation_status: TOKEN,
  });
  assert.equal(JSON.stringify(unsafe).includes(TOKEN), false);
});

function response(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

test('Telegram credential request is a closed body-only contract', () => {
  assert.deepEqual(sanitizeTelegramCredentialBody({
    token: TOKEN,
    expected_revision: REVISION.toUpperCase(),
    replace_existing: true,
  }), {
    token: TOKEN,
    expected_revision: REVISION,
    replace_existing: true,
  });
  assert.equal(sanitizeTelegramCredentialBody({
    token: TOKEN,
    expected_revision: REVISION,
    unsafe: true,
  }), null);
  assert.equal(sanitizeTelegramCredentialBody({
    token: `${TOKEN} /leak`,
    expected_revision: REVISION,
  }), null);
  assert.equal(sanitizeTelegramCredentialBody({
    token: TOKEN,
    expected_revision: 'stale',
  }), null);
});

test('Telegram mirror policy request is a closed revision-checked contract', () => {
  assert.deepEqual(sanitizeTelegramMirrorPolicyBody({
    policy: 'ALWAYS_OFF',
    expected_revision: REVISION.toUpperCase(),
  }), {
    policy: 'always_off',
    expected_revision: REVISION,
  });
  assert.equal(sanitizeTelegramMirrorPolicyBody({
    policy: 'sometimes',
    expected_revision: REVISION,
  }), null);
  assert.equal(sanitizeTelegramMirrorPolicyBody({
    policy: 'inherit',
    expected_revision: REVISION,
    extra: true,
  }), null);
});

test('proxy forwards the token only in the authenticated PUT body and never logs it', async () => {
  const calls = [];
  const events = [];
  const result = await replaceAgentTelegramCredentialViaBridge({
    bridgeRequest: async (apiPath, options) => {
      calls.push({ apiPath, options });
      return response(200, {
        ok: true,
        schema_version: 1,
        agent_id: 'lily',
        configured: true,
        authorized_user_configured: true,
        manageable: true,
        shared_reference: false,
        credential_revision: 'b'.repeat(64),
        runtime_active: true,
        activation_required: 'agent_restart',
        mirror_policy: 'inherit',
        mirror_policy_revision: 'c'.repeat(64),
        instance_mirror_enabled: false,
        resolved_mirror_enabled: false,
        mirror_delivery_ready: true,
        replaced: true,
        verified_bot: { id: 42, username: 'lily_bot' },
        token: TOKEN,
        unexpected_secret: 'do-not-forward',
      });
    },
    agentId: 'lily',
    body: {
      token: TOKEN,
      expected_revision: REVISION,
      replace_existing: true,
    },
    debugLog: { record: (event, details) => events.push({ event, details }) },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].apiPath, '/api/admin/agents/lily/telegram-credential');
  assert.equal(calls[0].options.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    token: TOKEN,
    expected_revision: REVISION,
    replace_existing: true,
  });
  assert.equal(result.status, 200);
  assert.equal(result.payload.activation_required, 'agent_restart');
  assert.equal(result.payload.mirror_policy, 'inherit');
  assert.deepEqual(result.payload.verified_bot, { id: 42, username: 'lily_bot' });
  assert.equal('token' in result.payload, false);
  assert.equal('unexpected_secret' in result.payload, false);
  assert.equal(JSON.stringify(events).includes(TOKEN), false);
});

test('status proxy is no-store and exposes only the safe credential projection', async () => {
  const calls = [];
  const result = await getAgentTelegramCredentialViaBridge({
    bridgeRequest: async (apiPath, options) => {
      calls.push({ apiPath, options });
      return response(200, {
        ok: true,
        agent_id: 'lily',
        configured: true,
        authorized_user_configured: true,
        manageable: true,
        shared_reference: false,
        credential_revision: REVISION,
        runtime_active: false,
        mirror_policy: 'always_on',
        mirror_policy_revision: 'b'.repeat(64),
        instance_mirror_enabled: false,
        resolved_mirror_enabled: true,
        mirror_delivery_ready: true,
        token: TOKEN,
      });
    },
    agentId: 'lily',
  });
  assert.deepEqual(calls, [{
    apiPath: '/api/admin/agents/lily/telegram-credential',
    options: { method: 'GET', cache: 'no-store' },
  }]);
  assert.equal(result.payload.configured, true);
  assert.equal(result.payload.mirror_policy, 'always_on');
  assert.equal(result.payload.instance_mirror_enabled, false);
  assert.equal(result.payload.resolved_mirror_enabled, true);
  assert.equal(JSON.stringify(result.payload).includes(TOKEN), false);
});

test('outbound mirroring can be ready while inbound polling is unavailable', async () => {
  const result = await getAgentTelegramCredentialViaBridge({
    bridgeRequest: async () => response(200, {
      ok: true,
      agent_id: 'lily',
      configured: true,
      authorized_user_configured: true,
      manageable: true,
      shared_reference: false,
      credential_revision: REVISION,
      runtime_active: true,
      activation_status: 'connecting',
      inbound_connected: false,
      outbound_connected: true,
      bidirectional_ready: false,
      mirror_policy: 'inherit',
      mirror_policy_revision: 'b'.repeat(64),
      instance_mirror_enabled: true,
      resolved_mirror_enabled: true,
      mirror_delivery_ready: true,
    }),
    agentId: 'lily',
  });
  assert.equal(result.payload.bidirectional_ready, false);
  assert.equal(result.payload.mirror_delivery_ready, true);
});

test('credential GET and PUT leave the selected Remote usable after save', async () => {
  const calls = [];
  const events = [];
  let configured = false;
  let revision = REVISION;
  const bridgeRequest = async (apiPath, options) => {
    calls.push({ apiPath, options });
    assert.equal(apiPath, '/api/admin/agents/lily/telegram-credential');
    if (options.method === 'PUT') {
      const body = JSON.parse(options.body);
      assert.equal(body.token, TOKEN);
      assert.equal(body.expected_revision, revision);
      configured = true;
      revision = 'd'.repeat(64);
    }
    return response(200, {
      ok: true,
      agent_id: 'lily',
      configured,
      authorized_user_configured: true,
      manageable: true,
      shared_reference: false,
      credential_revision: revision,
      runtime_active: true,
      activation_required: configured ? 'agent_restart' : null,
      token: TOKEN,
    });
  };
  const debugLog = { record: (event, details) => events.push({ event, details }) };

  const before = await getAgentTelegramCredentialViaBridge({
    bridgeRequest,
    agentId: 'lily',
    debugLog,
  });
  const saved = await replaceAgentTelegramCredentialViaBridge({
    bridgeRequest,
    agentId: 'lily',
    body: {
      token: TOKEN,
      expected_revision: before.payload.credential_revision,
      replace_existing: false,
    },
    debugLog,
  });
  const after = await getAgentTelegramCredentialViaBridge({
    bridgeRequest,
    agentId: 'lily',
    debugLog,
  });

  assert.deepEqual(calls.map((call) => call.options.method), ['GET', 'PUT', 'GET']);
  assert.equal(saved.payload.configured, true);
  assert.equal(after.payload.configured, true);
  assert.equal('token' in saved.payload, false);
  assert.equal('token' in after.payload, false);
  assert.equal(JSON.stringify(events).includes(TOKEN), false);
});

test('mirror policy proxy forwards only the selected policy and safe status', async () => {
  const calls = [];
  const result = await updateAgentTelegramMirrorPolicyViaBridge({
    bridgeRequest: async (apiPath, options) => {
      calls.push({ apiPath, options });
      return response(200, {
        ok: true,
        agent_id: 'lily',
        configured: true,
        authorized_user_configured: true,
        manageable: true,
        shared_reference: false,
        credential_revision: REVISION,
        runtime_active: true,
        activation_required: null,
        mirror_policy: 'always_off',
        mirror_policy_revision: 'd'.repeat(64),
        instance_mirror_enabled: true,
        resolved_mirror_enabled: false,
        mirror_delivery_ready: true,
        mirror_policy_updated: true,
        token: TOKEN,
      });
    },
    agentId: 'lily',
    body: { policy: 'always_off', expected_revision: 'c'.repeat(64) },
  });
  assert.equal(calls[0].apiPath, '/api/admin/agents/lily/telegram-mirror-policy');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    policy: 'always_off',
    expected_revision: 'c'.repeat(64),
  });
  assert.equal(result.payload.mirror_policy, 'always_off');
  assert.equal(result.payload.resolved_mirror_enabled, false);
  assert.equal('token' in result.payload, false);
});

test('upstream error text and accidental secret fields are replaced with stable public errors', () => {
  const payload = publicTelegramCredentialPayload({
    ok: false,
    error_code: 'credential_state_changed',
    error: `raw upstream included ${TOKEN}`,
    token: TOKEN,
  }, 409);
  assert.deepEqual(payload, {
    ok: false,
    error_code: 'credential_state_changed',
    error: 'The credential changed. Reload and try again.',
  });
  assert.equal(JSON.stringify(payload).includes(TOKEN), false);
});

test('missing HASHI Telegram route is reported as an unavailable backend feature', () => {
  assert.deepEqual(publicTelegramCredentialPayload({ detail: 'Not Found' }, 404), {
    ok: false,
    error_code: 'telegram_credential_unavailable',
    error: 'Telegram credential status is unavailable.',
  });
});

test('credential bodies are private in browser and upstream observability', () => {
  assert.equal(containsPrivateRequestContent('/api/agents/lily/telegram-activation'), true);
  assert.equal(containsPrivateUpstreamContent('https://hashi.example/workbench/v1/proxy/api/admin/agents/lily/telegram-activation'), true);
  assert.equal(containsPrivateUpstreamContent('http://127.0.0.1:18800/api/admin/agents/lily/telegram-activation'), true);
  assert.equal(containsPrivateRequestContent('/api/agents/lily/telegram-credential'), true);
  assert.equal(
    containsPrivateUpstreamContent(
      'https://hashi.example/workbench/v1/proxy/api/admin/agents/lily/telegram-credential',
    ),
    true,
  );
  assert.equal(
    containsPrivateUpstreamContent(
      'http://127.0.0.1:18800/api/admin/agents/lily/telegram-credential',
    ),
    true,
  );
});

test('browser routes use the selected-connection mutation fence', () => {
  assert.match(serverSource, /telegramCredentialConnectionForRequest\(req\)/u);
  assert.match(serverSource, /mutationConnectionForRequest\(req, 'Telegram setup'\)/u);
  assert.match(serverSource, /telegramCredentialBridgeRequest\(connection\)/u);
  assert.match(serverSource, /mutationBridgeRequest\(connection, 'Telegram setup'\)/u);
  assert.match(serverSource, /app\.put\('\/api\/agents\/:agentId\/telegram-credential'/u);
  assert.match(serverSource, /app\.put\('\/api\/agents\/:agentId\/telegram-mirror-policy'/u);
  assert.match(serverSource, /app\.post\('\/api\/agents\/:agentId\/telegram-disconnect'/u);
});

test('telegram disconnect accepts only a revision and forwards the removal upstream', async () => {
  const { sanitizeTelegramDisconnectBody, disconnectAgentTelegramCredentialViaBridge } =
    await import('./agent_telegram_credential_proxy.js');
  const body = { expected_revision: REVISION };
  assert.deepEqual(sanitizeTelegramDisconnectBody(body), body);
  for (const invalid of [
    { ...body, token: TOKEN },
    { expected_revision: 'short' },
    { expected_revision: REVISION, extra: true },
    {},
  ]) {
    assert.equal(sanitizeTelegramDisconnectBody(invalid), null);
  }
  const requests = [];
  const result = await disconnectAgentTelegramCredentialViaBridge({
    agentId: 'lily',
    body,
    bridgeRequest: async (url, init) => {
      requests.push({ url, init });
      return response(200, {
        ok: true, agent_id: 'lily', credential_revision: REVISION,
        configured: false, manageable: true, runtime_active: true,
        activation_status: 'unconfigured', disconnected: true,
        runtime_disconnect_confirmed: true,
        warning_code: 'credential_removed_durability_unconfirmed',
        warning_codes: ['credential_removed_durability_unconfirmed', 'runtime_disconnect_unconfirmed'],
      });
    },
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/admin/agents/lily/telegram-disconnect');
  assert.equal(requests[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(requests[0].init.body), body);
  assert.equal(result.payload.disconnected, true);
  assert.equal(result.payload.configured, false);
  assert.equal(result.payload.runtime_disconnect_confirmed, true);
  assert.equal(result.payload.warning_code, 'credential_removed_durability_unconfirmed');
  assert.deepEqual(result.payload.warning_codes, [
    'credential_removed_durability_unconfirmed',
    'runtime_disconnect_unconfirmed',
  ]);
  assert.equal(JSON.stringify(requests).includes(TOKEN), false);
});

test('telegram disconnect maps upstream refusals to the shared public errors', async () => {
  const { disconnectAgentTelegramCredentialViaBridge } =
    await import('./agent_telegram_credential_proxy.js');
  const shared = await disconnectAgentTelegramCredentialViaBridge({
    agentId: 'lily',
    body: { expected_revision: REVISION },
    bridgeRequest: async () => response(409, {
      ok: false, error_code: 'telegram_credential_shared', error: 'raw detail',
    }),
  });
  assert.equal(shared.status, 409);
  assert.deepEqual(shared.payload, {
    ok: false,
    error_code: 'telegram_credential_shared',
    error: 'This credential is shared by multiple Agents and cannot be replaced here.',
  });
  const stale = await disconnectAgentTelegramCredentialViaBridge({
    agentId: 'lily',
    body: { expected_revision: REVISION },
    bridgeRequest: async () => response(409, {
      ok: false, error_code: 'credential_state_changed',
    }),
  });
  assert.equal(stale.payload.error_code, 'credential_state_changed');
  assert.equal(stale.payload.error, 'The credential changed. Reload and try again.');
});

test('telegram disconnect paths stay private in browser and upstream observability', () => {
  assert.equal(containsPrivateRequestContent('/api/agents/lily/telegram-disconnect'), true);
  assert.equal(
    containsPrivateUpstreamContent(
      'https://hashi.example/workbench/v1/proxy/api/admin/agents/lily/telegram-disconnect',
    ),
    true,
  );
  assert.equal(
    containsPrivateUpstreamContent(
      'http://127.0.0.1:18800/api/admin/agents/lily/telegram-disconnect',
    ),
    true,
  );
});
