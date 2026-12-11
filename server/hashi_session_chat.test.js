import assert from 'node:assert/strict';
import test from 'node:test';

import {
  FrontendConnectorError,
  deliverFrontendMessage,
  frontendConnectorErrorPayload,
  probeFrontendTextCapabilities,
} from './hashi_session_chat.js';

const jsonResponse = (payload, status = 200) => new Response(JSON.stringify(payload), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

function connectorCapabilities() {
  return {
    ok: true,
    session_api_version: '1.0',
    attachment_schema_version: '1.1',
    message_freshness: { capability:'message_freshness_v1', pending_receipt_supported:true },
    limits: {
      max_attachments_per_message: 16,
      max_attachment_bytes: 64 * 1024 * 1024,
      max_total_attachment_bytes_per_message: 64 * 1024 * 1024,
    },
    frontend_connector: {
      version: '1.0',
      message_content_schema_version: '1.2',
      text_runs: true,
      attachment_stage_idempotency: true,
      unbound_attachment_discard: true,
      multi_attachment: true,
      atomic_run_admission: true,
      preserves_attachment_order: true,
      content_types: ['text', 'attachment', 'audio'],
      attachment_modalities: ['image', 'audio', 'video', 'document'],
    },
  };
}

test('four frontend attachments including an empty file become one ordered Session Run', async () => {
  const calls = [];
  let staged = 0;
  const bridgeRequest = async (path, init = {}) => {
    const body = init.body && String(init.headers?.['Content-Type'] || '').includes('json')
      ? JSON.parse(String(init.body))
      : init.body;
    calls.push({ path, method: init.method || 'GET', body, headers: init.headers || {} });
    if (path === '/api/v1/capabilities') return jsonResponse(connectorCapabilities());
    if (path.endsWith('/attachments') && init.method === 'POST') {
      staged += 1;
      return jsonResponse({ ok: true, attachment: { attachment_id: `att-${staged}`, upload_required: true } }, 201);
    }
    if (path.endsWith('/content') && init.method === 'PUT') {
      return jsonResponse({ ok: true, attachment: { state: 'staged' } });
    }
    if (path.endsWith('/commit') && init.method === 'POST') {
      return jsonResponse({ ok: true, attachment: { state: 'committed' } });
    }
    if (path.endsWith('/runs') && init.method === 'POST') {
      return jsonResponse({
        ok: true,
        session_id: 'ses-1',
        run_id: 'run-1',
        message_id: 'msg-1',
        request_id: 'req-1',
        state: 'queued',
      }, 202);
    }
    return jsonResponse({ ok: false, error: 'unexpected route' }, 500);
  };
  const files = [
    { originalname: 'one.png', mimetype: 'image/png', size: 3, buffer: Buffer.from('one') },
    { originalname: 'two.txt', mimetype: 'text/plain', size: 3, buffer: Buffer.from('two') },
    { originalname: 'three.pdf', mimetype: 'application/pdf', size: 5, buffer: Buffer.from('three') },
    { originalname: 'empty.bin', mimetype: 'application/octet-stream', size: 0, buffer: Buffer.alloc(0) },
  ];

  const delivery = await deliverFrontendMessage({
    bridgeRequest,
    sessionId: 'ses-1',
    contextGeneration: 4,
    text: 'one user action',
    files,
    idempotencyKey: 'frontend-send-1',
    surface: 'desktop-client',
    clientId: 'client-1',
  });

  assert.equal(delivery.request_id, 'req-1');
  assert.equal(calls.filter(call => call.path.endsWith('/runs')).length, 1);
  assert.equal(calls.some(call => call.path === '/api/chat'), false);
  const run = calls.find(call => call.path.endsWith('/runs'));
  assert.equal(run.body.idempotency_key, 'frontend-send-1');
  assert.equal(run.body.session_context_generation, 4);
  assert.deepEqual(run.body.message.content, [
    { type: 'text', text: 'one user action' },
    { type: 'attachment', attachment_id: 'att-1' },
    { type: 'attachment', attachment_id: 'att-2' },
    { type: 'attachment', attachment_id: 'att-3' },
    { type: 'attachment', attachment_id: 'att-4' },
  ]);
  assert.deepEqual(
    calls.filter(call => call.path.endsWith('/content')).map(call => call.body.toString()),
    ['one', 'two', 'three', ''],
  );
});

test('a text-only frontend turn is admitted through the same canonical Session Run path', async () => {
  const calls = [];
  const bridgeRequest = async (path, init = {}) => {
    const body = init.body && String(init.headers?.['Content-Type'] || '').includes('json')
      ? JSON.parse(String(init.body))
      : init.body;
    calls.push({ path, method: init.method || 'GET', body });
    if (path === '/api/v1/capabilities') return jsonResponse(connectorCapabilities());
    if (path.endsWith('/runs') && init.method === 'POST') {
      return jsonResponse({ ok: true, session_id: 'ses-text', run_id: 'run-text',
        message_id: 'msg-text', request_id: 'req-text', state: 'queued' }, 202);
    }
    return jsonResponse({ ok: false, error: 'unexpected route' }, 500);
  };

  const delivery = await deliverFrontendMessage({
    bridgeRequest,
    sessionId: 'ses-text',
    contextGeneration: 3,
    text: 'one canonical text turn',
    files: [],
    idempotencyKey: 'frontend-text-1',
    originatedAt: '2026-10-16T00:00:00.000Z',
    sourceMessageId: 'optimistic-text-1',
    surface: 'external',
    clientId: 'client-text-1',
    deliveryPolicy: {
      type: 'hashi.frontend-delivery-policy',
      version: 2,
      scope: 'run',
      connector_id: 'session_api',
      client_id: 'client-text-1',
      targets: [{ connector_id: 'telegram', role: 'mirror', enabled: false }],
    },
  });

  assert.equal(delivery.request_id, 'req-text');
  assert.equal(calls.some(call => call.path === '/api/chat'), false);
  assert.equal(calls.some(call => call.path.endsWith('/attachments')), false);
  const run = calls.find(call => call.path.endsWith('/runs'));
  assert.equal(run.method, 'POST');
  assert.equal(run.body.client_id, 'client-text-1');
  assert.equal(run.body.originated_at, '2026-10-16T00:00:00.000Z');
  assert.equal(run.body.source_message_id, 'optimistic-text-1');
  assert.deepEqual(run.body.message.content, [
    { type: 'text', text: 'one canonical text turn' },
  ]);
  assert.equal(run.body.delivery_policy.targets[0].enabled, false);
});

test('a delayed-message receipt stays pending and is never presented as a Run acceptance', async () => {
  const bridgeRequest = async (path) => path.endsWith('/runs')
    ? jsonResponse({ ok:true, accepted:false, state:'awaiting_confirmation',
      confirmation_required:true, session_id:'ses-delayed', confirmation:{
        confirmation_id:'conf-delayed', reason:'stale',
        originated_at:'2026-10-16T00:00:00Z', received_at:'2026-10-16T00:02:00Z',
        delay_seconds:120, expires_at:'2026-10-16T00:17:00Z',
      } }, 202)
    : jsonResponse(connectorCapabilities());
  const delivery = await deliverFrontendMessage({ bridgeRequest, sessionId:'ses-delayed',
    contextGeneration:1, text:'old instruction', idempotencyKey:'delayed-1',
    originatedAt:'2026-10-16T00:00:00Z', sourceMessageId:'message-delayed-1' });
  assert.equal(delivery.confirmation_required, true);
  assert.equal(delivery.confirmation.confirmation_id, 'conf-delayed');
  assert.equal(delivery.run_id, undefined);
  assert.equal(delivery.request_id, undefined);
});

test('a retried delayed message preserves its terminal confirmation instead of becoming accepted', async () => {
  const bridgeRequest = async (path) => path.endsWith('/runs')
    ? jsonResponse({ ok:true, accepted:false, state:'expired',
      confirmation_required:false, session_id:'ses-expired', confirmation:{
        confirmation_id:'conf-expired', state:'expired', reason:'stale',
        originated_at:'2026-10-16T00:00:00Z', received_at:'2026-10-16T00:02:00Z',
        delay_seconds:120, expires_at:'2026-10-16T00:17:00Z',
      } }, 202)
    : jsonResponse(connectorCapabilities());
  const delivery = await deliverFrontendMessage({ bridgeRequest, sessionId:'ses-expired',
    contextGeneration:1, text:'old instruction', idempotencyKey:'expired-1',
    originatedAt:'2026-10-16T00:00:00Z', sourceMessageId:'message-expired-1' });
  assert.equal(delivery.accepted, false);
  assert.equal(delivery.state, 'expired');
  assert.equal(delivery.confirmation_required, false);
  assert.equal(delivery.run_id, undefined);
});

test('connector without delayed-message protection fails closed', async () => {
  const capabilities = connectorCapabilities();
  delete capabilities.message_freshness;
  await assert.rejects(deliverFrontendMessage({ bridgeRequest:async () => jsonResponse(capabilities),
    sessionId:'ses-old-peer', text:'must not downgrade', idempotencyKey:'old-peer-1',
    originatedAt:'2026-10-16T00:00:00Z', sourceMessageId:'old-peer-message' }),
  error => error instanceof FrontendConnectorError && error.code === 'message_freshness_unsupported');
});

test('an Agent-addressed text turn resolves its primary Session before Run admission', async () => {
  const calls = [];
  const bridgeRequest = async (path, init = {}) => {
    calls.push({ path, method: init.method || 'GET' });
    if (path === '/api/v1/agents/lily/primary-session') {
      return jsonResponse({ ok: true, session: { session_id: 'ses-primary', context_generation: 8 } });
    }
    if (path === '/api/v1/capabilities') return jsonResponse(connectorCapabilities());
    if (path.endsWith('/runs')) {
      return jsonResponse({ ok: true, session_id: 'ses-primary', run_id: 'run-primary',
        message_id: 'msg-primary', request_id: 'req-primary', state: 'queued' }, 202);
    }
    return jsonResponse({ ok: false, error: 'unexpected route' }, 500);
  };

  const delivery = await deliverFrontendMessage({
    bridgeRequest, agentId: 'lily', text: 'address this Agent', files: [],
    idempotencyKey: 'frontend-primary-1', surface: 'external', clientId: 'client-primary',
  });

  assert.equal(delivery.session_id, 'ses-primary');
  assert.deepEqual(calls.map(call => call.path), [
    '/api/v1/agents/lily/primary-session',
    '/api/v1/capabilities',
    '/api/v1/sessions/ses-primary/runs',
  ]);
});

test('Agent-addressed attachments use the resolved Session for every stage and Run call', async () => {
  const calls = [];
  const bridgeRequest = async (path, init = {}) => {
    calls.push({ path, method: init.method || 'GET' });
    if (path === '/api/v1/agents/lily/primary-session') {
      return jsonResponse({ ok: true, session: { session_id: 'ses-primary', context_generation: 8 } });
    }
    if (path === '/api/v1/capabilities') return jsonResponse(connectorCapabilities());
    if (path.endsWith('/attachments') && init.method === 'POST') {
      return jsonResponse({ ok: true, attachment: { attachment_id: 'att-primary', upload_required: true } }, 201);
    }
    if (path.endsWith('/content') && init.method === 'PUT') {
      return jsonResponse({ ok: true, attachment: { state: 'staged' } });
    }
    if (path.endsWith('/commit') && init.method === 'POST') {
      return jsonResponse({ ok: true, attachment: { state: 'committed' } });
    }
    if (path.endsWith('/runs') && init.method === 'POST') {
      return jsonResponse({ ok: true, session_id: 'ses-primary', run_id: 'run-primary',
        message_id: 'msg-primary', request_id: 'req-primary', state: 'queued' }, 202);
    }
    return jsonResponse({ ok: false, error: 'unexpected route' }, 500);
  };

  await deliverFrontendMessage({
    bridgeRequest,
    agentId: 'lily',
    text: 'file caption',
    files: [{ originalname: 'proof.txt', mimetype: 'text/plain', buffer: Buffer.from('proof') }],
    idempotencyKey: 'frontend-primary-file-1',
  });

  const sessionPaths = calls
    .map(call => call.path.match(/^\/api\/v1\/sessions\/([^/]+)/)?.[1])
    .filter(Boolean);
  assert.deepEqual(sessionPaths, ['ses-primary', 'ses-primary', 'ses-primary', 'ses-primary']);
});

test('an unqualified connector fails explicitly and never splits into legacy chat', async () => {
  const calls = [];
  const bridgeRequest = async (path, init = {}) => {
    calls.push({ path, method: init.method || 'GET' });
    return jsonResponse({ ok: true, session_api_version: '1.0' });
  };

  await assert.rejects(
    deliverFrontendMessage({
      bridgeRequest,
      sessionId: 'ses-1',
      text: '',
      files: [
        { originalname: 'one.png', mimetype: 'image/png', size: 3, buffer: Buffer.from('one') },
        { originalname: 'two.png', mimetype: 'image/png', size: 3, buffer: Buffer.from('two') },
      ],
      idempotencyKey: 'frontend-send-2',
    }),
    error => error instanceof FrontendConnectorError
      && error.code === 'multi_attachment_unsupported'
      && error.status === 409,
  );
  assert.deepEqual(calls.map(call => call.path), ['/api/v1/capabilities']);
});

test('text capability probe fails closed when freshness protection is absent', async () => {
  const supportedCalls = [];
  const supported = await probeFrontendTextCapabilities({
    bridgeRequest: async (path) => {
      supportedCalls.push(path);
      return jsonResponse(connectorCapabilities());
    },
  });
  assert.equal(supported.frontend_connector.atomic_run_admission, true);
  assert.deepEqual(supportedCalls, ['/api/v1/capabilities']);

  await assert.rejects(probeFrontendTextCapabilities({
    bridgeRequest: async () => jsonResponse({ ok: true, session_api_version: '1.0' }),
  }), error => error instanceof FrontendConnectorError
    && error.code === 'message_freshness_unsupported');

  await assert.rejects(
    probeFrontendTextCapabilities({
      bridgeRequest: async () => {
        throw new Error('ambiguous read failure');
      },
    }),
    /ambiguous read failure/,
  );

  await assert.rejects(probeFrontendTextCapabilities({
    bridgeRequest: async () => jsonResponse({ ok: false, error_code: 'route_not_found' }, 404),
  }), error => error instanceof FrontendConnectorError
    && error.code === 'route_not_found'
    && error.status === 404);
});

test('a failed attachment prevents Run admission', async () => {
  const calls = [];
  const bridgeRequest = async (path, init = {}) => {
    calls.push({ path, method: init.method || 'GET' });
    if (path === '/api/v1/capabilities') return jsonResponse(connectorCapabilities());
    if (path.endsWith('/attachments')) {
      return jsonResponse({ ok: true, attachment: { attachment_id: 'att-1', upload_required: true } }, 201);
    }
    if (path.endsWith('/content')) return jsonResponse({ ok: false, error: 'digest mismatch' }, 409);
    if (path.endsWith('/discard')) return jsonResponse({ ok:true, attachment_ids:['att-1'] });
    return jsonResponse({ ok: false, error: 'Run must not be called' }, 500);
  };

  await assert.rejects(
    deliverFrontendMessage({
      bridgeRequest,
      sessionId: 'ses-1',
      text: 'atomic',
      files: [{ originalname: 'bad.png', mimetype: 'image/png', size: 3, buffer: Buffer.from('bad') }],
      idempotencyKey: 'frontend-send-3',
    }),
    error => error instanceof FrontendConnectorError && error.status === 409,
  );
  assert.equal(calls.some(call => call.path.endsWith('/runs')), false);
  assert.equal(calls.at(-1).path,'/api/v1/sessions/ses-1/attachments/discard');
});

test('unknown or malformed Run acceptance retains staged assets and its stable send identity', async () => {
  for (const malformed of [false,true]) {
    const calls=[];
    const bridgeRequest = async (path,init={}) => {
      calls.push(path);
      if (path.endsWith('/attachments')) return jsonResponse({ok:true,attachment:{attachment_id:'att-unknown',upload_required:true}});
      if (path.endsWith('/runs')) {
        if (malformed) return jsonResponse({ok:true,run_id:'partial-receipt'},202);
        throw Error('response lost after admission');
      }
      return jsonResponse({ok:true,attachment:{state:'committed'}});
    };
    await assert.rejects(deliverFrontendMessage({bridgeRequest,capabilities:connectorCapabilities(),sessionId:'ses-unknown',
      text:'one turn',files:[{originalname:'proof.txt',mimetype:'text/plain',buffer:Buffer.from('proof')}],
      idempotencyKey:'stable-unknown-identity'}),error => {
      if (malformed) assert.equal(error.details.idempotency_key,'stable-unknown-identity');
      return true;
    });
    assert.equal(calls.filter(path=>path.endsWith('/runs')).length,1);
    assert.equal(calls.some(path=>path.endsWith('/discard')),false);
  }
});

test('canonical transfer rejection preserves only safe receipt fields and never redirects unknown outcome', async () => {
  const canonical = {
    ok: false,
    accepted: false,
    state: 'rejected',
    error: 'Transfer outcome is unknown.',
    error_code: 'session_transfer_outcome_unknown',
    transfer_id: 'trf-unknown-1',
    target_agent: 'target-agent',
    target_instance: 'HASHI3',
    session_id: 'ses-source',
    request_id: 'transfer_redirect_1',
    redirect: {
      transfer_id: 'must-not-survive',
      target_agent: 'wrong-target',
      target_instance: 'HASHI4',
    },
    admission: {
      type: 'hashi.admission-receipt',
      version: 1,
      status: 'rejected',
      session_id: 'ses-source',
      run_id: null,
      request_id: 'transfer_redirect_1',
      replayed: false,
      reason: 'session_transfer_outcome_unknown',
      untrusted_extra: 'drop-me',
    },
    canonical_result: {
      event_id: 'evt-command',
      message_id: 'msg-notice',
      message_event_id: 'evt-notice',
      untrusted_extra: 'drop-me',
    },
    transcript: 'must-not-cross-workbench-boundary',
  };
  let caught;
  try {
    await deliverFrontendMessage({
      bridgeRequest: async (path) => path.endsWith('/runs')
        ? jsonResponse(canonical, 409)
        : jsonResponse(connectorCapabilities()),
      sessionId: 'ses-source',
      text: 'not accepted',
      files: [],
      idempotencyKey: 'frontend-transfer-rejection-1',
      capabilities: connectorCapabilities(),
    });
  } catch (error) {
    caught = error;
  }

  assert.ok(caught instanceof FrontendConnectorError);
  const response = frontendConnectorErrorPayload(caught);
  assert.equal(response.error_code, 'session_transfer_outcome_unknown');
  assert.equal(response.accepted, false);
  assert.equal(response.transfer_id, 'trf-unknown-1');
  assert.equal(response.admission.reason, 'session_transfer_outcome_unknown');
  assert.deepEqual(response.canonical_result, {
    event_id: 'evt-command',
    message_id: 'msg-notice',
    message_event_id: 'evt-notice',
  });
  assert.equal('redirect' in response, false);
  assert.equal('transcript' in response, false);
  assert.equal('untrusted_extra' in response.admission, false);
});

test('accepted transfer rejection keeps its bounded redirect without becoming a successful send', async () => {
  const canonical = {
    ok: false,
    accepted: false,
    state: 'rejected',
    error: 'Session transferred.',
    error_code: 'session_transferred',
    transfer_id: 'trf-accepted-1',
    target_agent: 'target-agent',
    target_instance: 'HASHI3',
    session_id: 'ses-source',
    request_id: 'transfer_redirect_accepted_1',
    redirect: {
      transfer_id: 'trf-accepted-1',
      target_agent: 'target-agent',
      target_instance: 'HASHI3',
      untrusted_extra: 'drop-me',
    },
    admission: {
      status: 'rejected',
      run_id: null,
      reason: 'session_transferred',
    },
  };
  let caught;
  try {
    await deliverFrontendMessage({
      bridgeRequest: async (path) => path.endsWith('/runs')
        ? jsonResponse(canonical, 409)
        : jsonResponse(connectorCapabilities()),
      sessionId: 'ses-source',
      text: 'not accepted at source',
      files: [],
      idempotencyKey: 'frontend-transfer-rejection-2',
      capabilities: connectorCapabilities(),
    });
  } catch (error) {
    caught = error;
  }

  const response = frontendConnectorErrorPayload(caught);
  assert.equal(response.ok, false);
  assert.equal(response.accepted, false);
  assert.equal(response.error_code, 'session_transferred');
  assert.deepEqual(response.redirect, {
    transfer_id: 'trf-accepted-1',
    target_agent: 'target-agent',
    target_instance: 'HASHI3',
  });
  assert.equal('untrusted_extra' in response.redirect, false);
});

test('attachment limit rejections report exact local limits before staging or Run admission', async () => {
  for (const scenario of [
    { code: 'attachment_too_large', limits: { max_attachment_bytes: 2 }, sizes: [3], actual: 3, maximum: 2 },
    { code: 'attachments_too_large', limits: { max_total_attachment_bytes_per_message: 3 }, sizes: [2, 2], actual: 4, maximum: 3 },
    { code: 'too_many_attachments', limits: { max_attachments_per_message: 1 }, sizes: [1, 1], actual: 2, maximum: 1 },
  ]) {
    const calls = [];
    const capabilities = connectorCapabilities();
    Object.assign(capabilities.limits, scenario.limits);
    await assert.rejects(deliverFrontendMessage({
      bridgeRequest: async (path) => { calls.push(path); return jsonResponse(capabilities); },
      sessionId: 'ses-limit', contextGeneration: 1, idempotencyKey: 'limit-' + scenario.code,
      files: scenario.sizes.map((size) => ({ originalname: 'test.bin', mimetype: 'application/octet-stream', size, buffer: Buffer.alloc(size) })),
    }), (error) => {
      assert.equal(error.code, scenario.code);
      const payload = frontendConnectorErrorPayload(error);
      assert.equal(payload.accepted, false);
      assert.equal(payload.actual, scenario.actual);
      assert.equal(payload.maximum, scenario.maximum);
      return true;
    });
    assert.deepEqual(calls, ['/api/v1/capabilities']);
  }
});
