import test from 'node:test';
import assert from 'node:assert/strict';
import { COMMAND_UI_TRANSPORT_PREFIX, MAX_SYS_PROMPT_CHARS, canonicalCommandUICommand, commandConnectionKey, prepareCommandUIRequest, handleCommandUIProxy } from './command_ui_proxy.js';
import { commandUIBody } from '../src/features/command-menu/commandMenuClient.js';
const connection = { id: 'test', remote_url: 'https://hashi.test', enabled: true };
function body(op = 'open', overrides = {}) {
  return { command: '/model', actor_id: 999, secret: 'never-forward', command_ui: {
    version: 1, op, client_id: 'clientabcdefghijkl', request_id: 'requestabcdefghijk',
    connection_id: 'test', ui_locale: 'zh-CN', ...overrides,
  } };
}
function responseSink() {
  return { statusCode: 200, headers: {}, status(code) { this.statusCode = code; return this; },
    set(key, value) { this.headers[key] = value; return this; }, json(payload) { this.payload = payload; return this; } };
}
function request(payload = body()) {
  return { body: payload, params: { agentId: 'agent' }, headers: {
    'content-type': 'application/json', 'x-hashi-command-ui': '1', 'sec-fetch-site': 'same-origin',
  } };
}
function decodeTransport(command) {
  assert.ok(command.startsWith(COMMAND_UI_TRANSPORT_PREFIX));
  return JSON.parse(Buffer.from(command.slice(COMMAND_UI_TRANSPORT_PREFIX.length), 'base64url').toString('utf8'));
}
test('proxy forwards only a Worker-owned command transport without client authority or arbitrary paths', () => {
  const prepared = prepareCommandUIRequest(body(), connection, 'WORKBENCH');
  const operation = decodeTransport(prepared.body.command);
  assert.deepEqual(Object.keys(prepared.body), ['command']);
  assert.equal(operation.command, '/model');
  assert.equal(operation.connection_binding, commandConnectionKey(connection, 'WORKBENCH'));
  assert.equal(prepared.body.actor_id, undefined); assert.equal(prepared.body.secret, undefined);
  assert.equal(operation.connection_id, undefined); assert.equal(operation.actor_id, undefined);
  assert.throws(() => prepareCommandUIRequest(body('act', { callback_data: 'danger:confirm' }), connection), /invalid/);
});
test('Telegram metre compatibility spelling is narrowed to the public meter command', () => {
  assert.equal(canonicalCommandUICommand('/metre'), '/meter');
  assert.equal(canonicalCommandUICommand('/MeTrE turn'), '/meter turn');
  assert.equal(canonicalCommandUICommand('/meter status'), '/meter status');
  assert.equal(canonicalCommandUICommand('/metre_extra'), '/metre_extra');
  const prepared = prepareCommandUIRequest({ ...body(), command: '/metre turn' }, connection, 'WORKBENCH');
  assert.equal(decodeTransport(prepared.body.command).command, '/meter turn');
});

test('/sys prompt text is forwarded losslessly without the generic 16K command cap', () => {
  const prompt = '  first  line\n\n' + 'word '.repeat(4000)
    + '"quoted" C:\\Prompt\\rule\t  ';
  const command = `/sys 3 save ${prompt}`;
  const prepared = prepareCommandUIRequest({ ...body(), command }, connection, 'WORKBENCH');
  assert.equal(decodeTransport(prepared.body.command).command, command);
  assert.throws(
    () => prepareCommandUIRequest({ ...body(), command: `/model ${'x'.repeat(17_000)}` }, connection),
    /command_menu_command_invalid/,
  );
});

test('/steer forwards an arbitrary-length body without the generic command cap', () => {
  const longBody = ('first line\n\n' + 'steer '.repeat(4000) + 'tail').repeat(2);
  assert.ok(Array.from(longBody).length > 16_384);
  const command = `/steer ${longBody}`;
  const prepared = prepareCommandUIRequest({ ...body(), command }, connection, 'WORKBENCH');
  assert.equal(decodeTransport(prepared.body.command).command, command);
  assert.doesNotThrow(() => prepareCommandUIRequest({ ...body(), command: '/steer' }, connection));
  // Only /steer is free-form: a lookalike keeps the generic ceiling.
  assert.throws(
    () => prepareCommandUIRequest({ ...body(), command: `/steer_extra ${'x'.repeat(17_000)}` }, connection),
    /command_menu_command_invalid/,
  );
});

test('/sys has one explicit prompt-size error instead of transport or argument failures', () => {
  assert.doesNotThrow(() => prepareCommandUIRequest({
    ...body(), command: `/sys 4 save ${'x'.repeat(MAX_SYS_PROMPT_CHARS)}`,
  }, connection));
  assert.throws(
    () => prepareCommandUIRequest({
      ...body(), command: `/sys 4 save ${'x'.repeat(MAX_SYS_PROMPT_CHARS + 1)}`,
    }, connection),
    error => error.code === 'sys_prompt_too_large'
      && error.status === 413
      && error.publicMessage.includes(String(MAX_SYS_PROMPT_CHARS)),
  );
});

test('/sys and generic command limits count Unicode code points like Python', () => {
  const emoji = '🙂';
  assert.doesNotThrow(() => prepareCommandUIRequest({
    ...body(), command: '/sys 4 save ' + emoji.repeat(MAX_SYS_PROMPT_CHARS),
  }, connection));
  assert.throws(
    () => prepareCommandUIRequest({
      ...body(), command: '/sys 4 save ' + emoji.repeat(MAX_SYS_PROMPT_CHARS + 1),
    }, connection),
    error => error.code === 'sys_prompt_too_large' && error.status === 413,
  );

  const genericPrefix = '/model ';
  const genericAtLimit = genericPrefix
    + emoji.repeat(16_384 - Array.from(genericPrefix).length);
  assert.doesNotThrow(() => prepareCommandUIRequest({
    ...body(), command: genericAtLimit,
  }, connection));
  assert.throws(
    () => prepareCommandUIRequest({
      ...body(), command: genericAtLimit + emoji,
    }, connection),
    /command_menu_command_invalid/,
  );
});

test('selected Session and generation reach Worker validation without browser owner authority',()=>{
  const prepared=prepareCommandUIRequest(body('open',{session_id:'session-b',context_generation:4}),connection);
  const wire=decodeTransport(prepared.body.command);
  assert.equal(wire.session_id,'session-b');assert.equal(wire.context_generation,4);
  assert.throws(()=>prepareCommandUIRequest(body('open',{session_id:'session-b',context_generation:true}),connection),/binding_missing/);
});
test('connection URL and authenticated client identity are part of the menu fence', () => {
  const key = commandConnectionKey(connection, 'A');
  assert.notEqual(key, commandConnectionKey({ ...connection, remote_url: 'https://other.test' }, 'A'));
  assert.notEqual(key, commandConnectionKey(connection, 'B'));
});
test('stale connection and absent Remote are rejected before any upstream write', () => {
  assert.throws(() => prepareCommandUIRequest(body('open', { connection_id: 'other' }), connection), /connection_changed/);
  assert.throws(() => prepareCommandUIRequest(body(), null), /remote_required/);
  assert.throws(() => prepareCommandUIRequest(body(), { ...connection, enabled: false }), /remote_required/);
});
test('an absent interface language stays absent so HASHI can use the saved preference', () => {
  const missing = prepareCommandUIRequest(body('open', { ui_locale: undefined }), connection, 'WORKBENCH');
  assert.equal('ui_locale' in decodeTransport(missing.body.command), false);
  const blank = prepareCommandUIRequest(body('open', { ui_locale: '   ' }), connection, 'WORKBENCH');
  assert.equal('ui_locale' in decodeTransport(blank.body.command), false);
  const explicit = prepareCommandUIRequest(body('open', { ui_locale: 'zh-TW' }), connection, 'WORKBENCH');
  assert.equal(decodeTransport(explicit.body.command).ui_locale, 'zh-TW');
});
test('the browser act body for a button press passes the proxy contract', () => {
  const built = commandUIBody({
    op: 'act', menu_id: 'menuabcdefghijklmnop', revision: 3, button_id: 'buttonabcdefghijkl',
    connection_key: commandConnectionKey(connection, 'WORKBENCH'),
  }, { connectionId: 'test', language: 'zh-TW' });
  const prepared = prepareCommandUIRequest({ ...built, command: '' }, connection, 'WORKBENCH');
  const operation = decodeTransport(prepared.body.command);
  assert.equal(operation.op, 'act');
  assert.equal(operation.ui_locale, 'zh-TW');
  assert.equal(operation.menu_id, 'menuabcdefghijklmnop');
  assert.equal(operation.button_id, 'buttonabcdefghijkl');
});
test('callback needs both valid current revision identity and current connection key', () => {
  const values = { menu_id: 'menuabcdefghijklmn', revision: 1, button_id: 'buttonabcdefghijk', connection_key: commandConnectionKey(connection) };
  assert.equal(decodeTransport(prepareCommandUIRequest(body('act', values), connection).body.command).op, 'act');
  for (const changes of [{ revision: null }, { revision: true }, { button_id: 'raw:data' },
    { menu_id: 'short' }, { connection_key: 'old' }]) {
    assert.throws(() => prepareCommandUIRequest(body('act', { ...values, ...changes }), connection));
  }
});
test('catalogue read uses the existing authenticated admin command path', async () => {
  const calls = []; const res = responseSink();
  await handleCommandUIProxy(request(body('catalogue')), res, {
    registry: { active: () => connection }, gateway: { fromInstance: 'WB', request: async (...args) => {
      calls.push(args); return new Response(JSON.stringify({ ok: true, command_ui_version: 1, commands: [] }));
    } },
  });
  assert.equal(calls.length, 1); assert.equal(calls[0][0], '/api/admin/command');
  assert.equal(calls[0][2], 'test'); assert.equal(res.statusCode, 200);
  const forwarded = JSON.parse(calls[0][1].body);
  assert.deepEqual(Object.keys(forwarded), ['agent', 'command']);
  assert.equal(forwarded.agent, 'agent');
  assert.equal(decodeTransport(forwarded.command).op, 'catalogue');
  assert.equal(res.headers['Cache-Control'], 'no-store');
});
test('a known long-running command asks for the wider gateway deadline', async () => {
  // /hashideploy fetches, verifies and prepares before it answers; the 30 s
  // budget ordinary menu traffic is held to killed it and answered the composer
  // with a timeout it could not tell apart from a dropped socket.
  const cases = [['/hashideploy', 120_000], ['/reboot', 120_000], ['/remote', 120_000],
    ['/autoupdate', 120_000], ['/model', null], ['/sys 1 save hello', null]];
  for (const [command, expected] of cases) {
    const calls = [];
    const res = responseSink();
    await handleCommandUIProxy(request({ ...body('open'), command }), res, {
      registry: { active: () => connection },
      gateway: { fromInstance: 'WB', request: async (...args) => {
        calls.push(args);
        return new Response(JSON.stringify({ ok: true, command_ui_version: 1, commands: [] }));
      } },
    });
    assert.equal(res.statusCode, 200, command);
    assert.equal(calls.length, 1, command);
    assert.equal(calls[0][1].timeoutMs ?? null, expected, command);
    if (expected === null) assert.equal('timeoutMs' in calls[0][1], false, `${command} keeps the default budget`);
  }
});

test('typed FC command results return through the same connector response', async () => {
  const res = responseSink();
  await handleCommandUIProxy(request(), res, {
    registry: { active: () => connection },
    gateway: { fromInstance: 'WB', request: async () => new Response(JSON.stringify({
      ok: true,
      command_ui_version: 2,
      messages: [{
        text: 'Model settings',
        command_ui: { version: 2, menu_id: 'menuabcdefghijklmn', revision: 1, rows: [] },
      }],
    })) },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.messages[0].text, 'Model settings');
  assert.equal(
    res.payload.messages[0].command_ui.connection_key,
    commandConnectionKey(connection, 'WB'),
  );
});
test('cross-site or missing custom JSON header cannot invoke the gateway', async () => {
  for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'x-hashi-command-ui': '' }, { 'content-type': 'text/plain' }]) {
    const req = request(); Object.assign(req.headers, headers);
    let calls = 0; const res = responseSink();
    await handleCommandUIProxy(req, res, { registry: { active: () => connection },
      gateway: { request: async () => { calls++; throw Error('not reached'); } } });
    assert.equal(res.statusCode, 403); assert.equal(calls, 0);
  }
});
test('late result from a changed connection is discarded, not attached to new agent state', async () => {
  let current = connection; const res = responseSink();
  await handleCommandUIProxy(request(), res, {
    registry: { active: () => current }, gateway: { request: async () => {
      current = { ...connection, id: 'different' }; return new Response(JSON.stringify({ ok: true, messages: [] }));
    } },
  });
  assert.equal(res.statusCode, 409); assert.equal(res.payload.error_code, 'command_menu_connection_changed');
});
test('old HASHI cannot mistake the opaque open transport for a slash command', async () => {
  let calls = 0; const res = responseSink();
  await handleCommandUIProxy(request(), res, { registry: { active: () => connection },
    gateway: { request: async () => { calls++; return new Response(JSON.stringify({ ok: true, messages: [{ text: 'Old text' }] })); } } });
  assert.equal(calls, 1); assert.equal(res.statusCode, 501); assert.equal(res.payload.error_code, 'command_menu_upgrade_required');
});
test('old HASHI does not get a callback converted into slash text', async () => {
  let calls = 0; const res = responseSink();
  await handleCommandUIProxy(request(body('catalogue')), res, { registry: { active: () => connection },
    gateway: { request: async () => { calls++; return new Response(JSON.stringify({ ok: false, error: 'command is required' }), { status: 400 }); } } });
  assert.equal(calls, 1); assert.equal(res.statusCode, 501);
});
test('failed gateway write has an uncertain outcome and is never automatically replayed', async () => {
  let calls = 0; const res = responseSink();
  await handleCommandUIProxy(request(), res, { registry: { active: () => connection },
    gateway: { request: async () => { calls++; throw new Error('private connection error'); } } });
  assert.equal(calls, 1); assert.equal(res.statusCode, 502);
  assert.equal(res.payload.error_code, 'command_menu_outcome_unknown');
  assert.ok(!JSON.stringify(res.payload).includes('private connection'));
});
test('validated Worker error status survives the generic command endpoint status', async () => {
  const res = responseSink();
  await handleCommandUIProxy(request(), res, { registry: { active: () => connection },
    gateway: { fromInstance: 'WB', request: async () => new Response(JSON.stringify({
      ok: false, command_ui_version: 1, error_code: 'command_menu_forbidden', http_status: 403,
    }), { status: 400 }) } });
  assert.equal(res.statusCode, 403);
  assert.equal(res.payload.error_code, 'command_menu_forbidden');
});

test('a versioned authentication failure preserves the Worker HTTP 401', async () => {
  const res = responseSink();
  await handleCommandUIProxy(request(), res, {
    registry: { active: () => connection },
    gateway: { fromInstance: 'WB', request: async () => new Response(JSON.stringify({
      ok: false, command_ui_version: 2, error_code: 'command_menu_auth_rejected', http_status: 401,
    }), { status: 400 }) },
  });
  assert.equal(res.statusCode, 401);
  assert.equal(res.payload.error_code, 'command_menu_auth_rejected');
  assert.equal(res.payload.command_ui_version, 2);
});

test('validated /sys error code and safe actionable message reach the browser', async () => {
  const res = responseSink();
  await handleCommandUIProxy(request({ ...body(), command: '/sys 1 save duplicate' }), res, {
    registry: { active: () => connection },
    gateway: { fromInstance: 'WB', request: async () => new Response(JSON.stringify({
      ok: false,
      command_ui_version: 2,
      error_code: 'sys_slot_occupied',
      error_message: 'Slot 1 already has content. Use /sys 1 replace <message>.',
      http_status: 400,
    }), { status: 400 }) },
  });
  assert.equal(res.statusCode, 400);
  assert.equal(res.payload.error_code, 'sys_slot_occupied');
  assert.match(res.payload.error_message, /replace/);
});

test('bounded manual text survives authenticated action proxy without callback authority',()=>{
  const fields={connection_key:commandConnectionKey(connection,'WORKBENCH'),menu_id:'menuabcdefghijklmnop',revision:1,button_id:'buttonabcdefghijkl',input_text:'温柔自然'};
  const prepared=prepareCommandUIRequest(body('act',fields),connection,'WORKBENCH');
  assert.equal(decodeTransport(prepared.body.command).input_text,'温柔自然');
  assert.throws(()=>prepareCommandUIRequest(body('act',{...fields,input_text:'x'.repeat(501)}),connection,'WORKBENCH'),/input_invalid/);
  assert.throws(()=>prepareCommandUIRequest(body('act',{...fields,input_text:{callback_data:'voice:manual:on'}}),connection,'WORKBENCH'),/input_invalid/);
});

test('a panel declares its scope and it travels beside the encoded operation', () => {
  const built = commandUIBody({ op: 'open', command: '/reboot max', panelScope: 'agent' },
    { connectionId: 'test', language: 'en' });
  assert.equal(built.command_ui.panel_scope, 'agent');
  const prepared = prepareCommandUIRequest({ ...built }, connection, 'WORKBENCH');
  assert.equal(prepared.body.panel_scope, 'agent');
  // The encoded payload stays the client's own words; the declaration is the
  // channel's statement about which panel asked, so it never rides inside it.
  assert.equal(decodeTransport(prepared.body.command).panel_scope, undefined);
  assert.equal(prepareCommandUIRequest(body(), connection, 'WORKBENCH').body.panel_scope, undefined);
});

test('the declared scope is normalised and a malformed one is refused', () => {
  assert.equal(prepareCommandUIRequest(body('open', { panel_scope: ' GLOBAL ' }), connection).body.panel_scope,
    'global');
  for (const value of ['instance', '', 'agent global', 1, null, ['agent']]) {
    assert.throws(
      () => prepareCommandUIRequest(body('open', { panel_scope: value }), connection),
      error => error.code === 'command_panel_scope_invalid' && error.status === 400,
    );
  }
});

test('the proxy forwards the declared scope to HASHI with the command', async () => {
  const calls = []; const res = responseSink();
  const built = commandUIBody({ op: 'open', command: '/reboot max', panelScope: 'global' },
    { connectionId: 'test', language: 'en' });
  await handleCommandUIProxy(request(built), res, {
    registry: { active: () => connection }, gateway: { fromInstance: 'WB', request: async (...args) => {
      calls.push(args); return new Response(JSON.stringify({ ok: true, command_ui_version: 1, messages: [] }));
    } },
  });
  const forwarded = JSON.parse(calls[0][1].body);
  assert.deepEqual(Object.keys(forwarded), ['agent', 'command', 'panel_scope']);
  assert.equal(forwarded.panel_scope, 'global');
  assert.equal(decodeTransport(forwarded.command).command, '/reboot max');
  assert.equal(res.statusCode, 200);
});

// --- Instance admin token -------------------------------------------------
// The command panel reaches HASHI through the Remote. The Remote terminates its
// own authentication with the Shared Token (HMAC) and injects the *local*
// instance credential on the loopback hop. When that credential is missing the
// only credential left is the target instance's own admin token, and it belongs
// to exactly one connection.

test('the proxy offers the bound connection its own admin token and nothing else', async () => {
  const calls = []; const asked = [];
  const res = responseSink();
  await handleCommandUIProxy(request(body('catalogue')), res, {
    registry: {
      active: () => connection,
      adminToken: (id) => { asked.push(id); return 'instance-admin-token-value'; },
    },
    gateway: { fromInstance: 'WB', request: async (path, init) => {
      calls.push({ path, init });
      return new Response(JSON.stringify({ ok: true, command_ui_version: 1, commands: [] }));
    } },
  });
  assert.deepEqual(asked, ['test']);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer instance-admin-token-value');
  // The Workbench process token is never forwarded, and no second credential
  // header is invented for the hop the Remote authenticates itself.
  assert.equal(calls[0].init.headers['X-Workbench-Token'], undefined);
  assert.equal(calls[0].init.headers['x-workbench-token'], undefined);
  assert.equal(res.statusCode, 200);
});

test('without a configured token the hop carries no authorization at all', async () => {
  const calls = []; const res = responseSink();
  await handleCommandUIProxy(request(body('catalogue')), res, {
    registry: { active: () => connection, adminToken: () => '' },
    gateway: { fromInstance: 'WB', request: async (path, init) => {
      calls.push({ path, init });
      return new Response(JSON.stringify({ ok: true, command_ui_version: 1, commands: [] }));
    } },
  });
  assert.equal('Authorization' in calls[0].init.headers, false);
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
});

test('an instance refusal is reported as an admin-token problem, not as an upgrade', async () => {
  const res = responseSink();
  await handleCommandUIProxy(request(body('catalogue', { ui_locale: 'en' })), res, {
    registry: { active: () => connection, adminToken: () => 'instance-admin-token-value' },
    gateway: { fromInstance: 'WB', request: async () => new Response(
      JSON.stringify({ ok: false, error: 'admin auth failed' }),
      { status: 403, headers: { 'Content-Type': 'application/json' } },
    ) },
  });
  assert.equal(res.statusCode, 403);
  assert.equal(res.payload.error_code, 'command_admin_auth_required');
  assert.equal(res.payload.admin_token_configured, true);
  assert.equal(res.payload.upstream_status, 403);
  assert.match(res.payload.error_message, /admin token/i);
  // The fix lives on the instance, not in a settings screen that cannot change
  // which credential HASHI prefers.
  assert.match(res.payload.error_message, /secrets\.json/);
  assert.doesNotMatch(res.payload.error_message, /System Settings/);
});

test('the refusal says which credential is missing in the interface language', async () => {
  for (const [locale, needle] of [['zh-CN', '管理令牌'], ['zh-TW', '管理權杖'], ['ja', '管理トークン']]) {
    const res = responseSink();
    await handleCommandUIProxy(request(body('catalogue', { ui_locale: locale })), res, {
      registry: { active: () => connection, adminToken: () => '' },
      gateway: { fromInstance: 'WB', request: async () => new Response(
        JSON.stringify({ ok: false, error: 'admin auth failed' }), { status: 403 },
      ) },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.payload.admin_token_configured, false);
    assert.match(res.payload.error_message, new RegExp(needle, 'u'));
  }
});

test('an unattributable 401 or HTML refusal is still explained, and is not fatal', async () => {
  for (const [status, body_] of [[401, '{"ok":false,"error":"not authenticated"}'], [403, '<html>forbidden</html>']]) {
    const res = responseSink();
    await handleCommandUIProxy(request(body('catalogue')), res, {
      registry: { active: () => connection, adminToken: () => 'instance-admin-token-value' },
      gateway: { fromInstance: 'WB', request: async () => new Response(body_, { status }) },
    });
    assert.equal(res.statusCode, 403);
    // Neither answer names its stage, so it is reported as unattributed
    // instead of guessing between the gateway and the instance gate.
    assert.equal(res.payload.error_code, 'command_menu_auth_rejected');
    assert.equal(res.payload.credential_authority, 'undetermined');
    assert.ok(res.payload.error_message);
  }
});

test('a version-less success is still an upgrade boundary, not a credential problem', async () => {
  const res = responseSink();
  await handleCommandUIProxy(request(body('catalogue')), res, {
    registry: { active: () => connection, adminToken: () => 'instance-admin-token-value' },
    gateway: { fromInstance: 'WB', request: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }) },
  });
  assert.equal(res.statusCode, 501);
  assert.equal(res.payload.error_code, 'command_menu_upgrade_required');
});

test('registry without a token store keeps working and asks for nothing', async () => {
  const res = responseSink();
  await handleCommandUIProxy(request(body('catalogue')), res, {
    registry: { active: () => connection },
    gateway: { fromInstance: 'WB', request: async () => new Response(
      JSON.stringify({ ok: true, command_ui_version: 1, commands: [] }), { status: 200 },
    ) },
  });
  assert.equal(res.statusCode, 200);
});

test('an unreadable credential store fails closed instead of guessing', async () => {
  const res = responseSink();
  await handleCommandUIProxy(request(body('catalogue')), res, {
    registry: { active: () => connection, adminToken: () => { throw new Error('store unreadable'); } },
    gateway: { fromInstance: 'WB', request: async () => { throw new Error('must not be called'); } },
  });
  assert.equal(res.statusCode, 503);
  assert.equal(res.payload.error_code, 'command_admin_token_store_unreadable');
});

test('a plaintext remote connection never receives the admin token', async () => {
  const plain = { id: 'test', remote_url: 'http://192.168.77.50:8774', enabled: true };
  const calls = []; const res = responseSink();
  await handleCommandUIProxy({ ...request(body('catalogue', { ui_locale: 'en' })), params: { agentId: 'agent' } }, res, {
    registry: { active: () => plain, adminToken: () => 'instance-admin-token-value' },
    gateway: { fromInstance: 'WB', request: async (path, init) => {
      calls.push(init);
      return new Response(JSON.stringify({ ok: false, error: 'admin auth failed' }), { status: 403 });
    } },
  });
  assert.equal('Authorization' in calls[0].headers, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.payload.error_code, 'command_admin_token_transport_refused');
  assert.equal(res.payload.admin_token_configured, false);
  assert.equal(res.payload.admin_token_transport_refused, true);
  assert.match(res.payload.error_message, /HTTPS/);
});

test('a gateway refusal keeps its recovery advice on a plaintext connection', async () => {
  const plain = { ...connection, remote_url: 'http://192.0.2.10:8774' };
  const res = responseSink();
  await handleCommandUIProxy(request(body('catalogue', { ui_locale: 'en' })), res, {
    registry: { active: () => plain, adminToken: () => 'instance-admin-token-value' },
    gateway: { fromInstance: 'WB', request: async () => new Response(JSON.stringify({
      ok: false, error_code: 'auth_failed', failure_layer: 'remote_authentication',
    }), { status: 401 }) },
  });
  assert.equal(res.payload.error_code, 'command_remote_auth_required');
  assert.equal(res.payload.admin_token_transport_refused, true);
  assert.match(res.payload.error_message, /shared credential/);
  assert.doesNotMatch(res.payload.error_message, /HTTPS/);
});

test('an instance refusal names the deciding credential and keeps offering ours', async () => {
  const sent = [];
  const registry = { active: () => connection, adminToken: () => 'instance-admin-token-value' };
  const gateway = { fromInstance: 'WB', request: async (path, init) => {
    sent.push(init?.headers?.Authorization || '');
    return new Response(JSON.stringify({ ok: false, error: 'admin auth failed', error_code: 'admin_auth_failed' }), { status: 403 });
  } };
  const first = responseSink();
  await handleCommandUIProxy(request(body('catalogue', { ui_locale: 'en' })), first, { registry, gateway });
  assert.equal(first.statusCode, 403);
  assert.equal(first.payload.error_code, 'command_admin_auth_required');
  assert.equal(first.payload.admin_token_sent, true);
  // Which credential answers this hop, and both entries that fix it.
  assert.equal(first.payload.credential_authority, 'remote_hop_instance_token');
  assert.equal(first.payload.fix_entry, 'instance:secrets.json#workbench_admin_token');
  assert.equal(first.payload.also_fixable_at, 'workbench:connection_admin_token');
  assert.match(first.payload.error_message, /workbench_admin_token/);
  // A refusal is not a reason to withhold the credential: the instance value
  // can be corrected between attempts, and nothing here needs a restart.
  const second = responseSink();
  await handleCommandUIProxy(request(body('catalogue', { ui_locale: 'en' })), second, { registry, gateway });
  assert.deepEqual(sent, ['Bearer instance-admin-token-value', 'Bearer instance-admin-token-value']);
  assert.equal(second.payload.admin_token_sent, true);
});

test('a credential the panel cannot edit keeps travelling, so the instance side can be fixed', async () => {
  // An environment-provided value is env-locked: it cannot be re-saved in the
  // panel. Withholding it after one refusal would make the only repair path
  // unavailable, so it is offered again on the next attempt.
  const sent = [];
  const registry = { active: () => connection, adminToken: () => 'environment-bound-token-value' };
  const gateway = { fromInstance: 'WB', request: async (path, init) => {
    sent.push(init?.headers?.Authorization || '');
    return new Response(JSON.stringify({ ok: false, error_code: 'admin_auth_failed' }), { status: 403 });
  } };
  await handleCommandUIProxy(request(body('catalogue')), responseSink(), { registry, gateway });
  await handleCommandUIProxy(request(body('catalogue')), responseSink(), { registry, gateway });
  assert.deepEqual(sent, ['Bearer environment-bound-token-value', 'Bearer environment-bound-token-value']);
});

test('a gateway refusal is never blamed on the instance admin token', async () => {
  const sent = [];
  const registry = { active: () => connection, adminToken: () => 'instance-admin-token-value' };
  const gateway = { fromInstance: 'WB', request: async (path, init) => {
    sent.push(init?.headers?.Authorization || '');
    return new Response(JSON.stringify({
      ok: false, error_code: 'auth_failed', failure_layer: 'remote_authentication',
      detail: 'Remote authentication failed.',
    }), { status: 401 });
  } };
  const first = responseSink();
  await handleCommandUIProxy(request(body('catalogue', { ui_locale: 'en' })), first, { registry, gateway });
  assert.equal(first.statusCode, 403);
  assert.equal(first.payload.error_code, 'command_remote_auth_required');
  assert.equal(first.payload.credential_authority, 'remote_gateway_shared_token');
  assert.equal(first.payload.fix_entry, 'remote:protocol_shared_token');
  assert.equal(first.payload.also_fixable_at, undefined);
  // The command never reached the instance: the instance credential was not
  // evaluated, so this answer says nothing about it.
  assert.match(first.payload.error_message, /shared credential/);
  assert.doesNotMatch(first.payload.error_message, /workbench_admin_token/);
  // A gateway fault must not disable the instance credential: once the gateway
  // accepts the connection, the same value has to travel and decide.
  await handleCommandUIProxy(request(body('catalogue', { ui_locale: 'en' })), responseSink(), { registry, gateway });
  assert.deepEqual(sent, ['Bearer instance-admin-token-value', 'Bearer instance-admin-token-value']);
});

test('an unattributed refusal changes no credential state', async () => {
  const sent = [];
  const registry = { active: () => connection, adminToken: () => 'instance-admin-token-value' };
  const gateway = { fromInstance: 'WB', request: async (path, init) => {
    sent.push(init?.headers?.Authorization || '');
    return new Response('<html>denied</html>', { status: 403 });
  } };
  const first = responseSink();
  await handleCommandUIProxy(request(body('catalogue', { ui_locale: 'en' })), first, { registry, gateway });
  assert.equal(first.statusCode, 403);
  assert.equal(first.payload.error_code, 'command_menu_auth_rejected');
  assert.equal(first.payload.credential_authority, 'undetermined');
  assert.equal(first.payload.fix_entry, undefined);
  assert.doesNotMatch(first.payload.error_message, /workbench_admin_token/);
  await handleCommandUIProxy(request(body('catalogue', { ui_locale: 'en' })), responseSink(), { registry, gateway });
  assert.deepEqual(sent, ['Bearer instance-admin-token-value', 'Bearer instance-admin-token-value']);
});

test('an unreadable envelope on a non-refusal keeps the previous failure semantics', async () => {
  const res = responseSink();
  await handleCommandUIProxy(request(body('catalogue')), res, {
    registry: { active: () => connection, adminToken: () => '' },
    gateway: { fromInstance: 'WB', request: async () => new Response('<html>boom</html>', { status: 500 }) },
  });
  assert.equal(res.statusCode, 502);
  assert.equal(res.payload.error_code, 'command_menu_outcome_unknown');
});

test('prepareCommandUIRequest forwards ephemeral boolean and rejects non-boolean values', () => {
  const prepared = prepareCommandUIRequest(
    { ...body('open', { ephemeral: true }), command: '/translate' },
    connection,
    'client-ephemeral',
  );
  const decoded = decodeTransport(prepared.body.command);
  assert.equal(decoded.ephemeral, true);
  assert.equal(decoded.command, '/translate');

  const normal = prepareCommandUIRequest(
    { ...body('open', { ephemeral: false }), command: '/translate' },
    connection,
    'client-ephemeral',
  );
  const decodedNormal = decodeTransport(normal.body.command);
  assert.equal('ephemeral' in decodedNormal, false);

  assert.throws(
    () => prepareCommandUIRequest({ ...body('open', { ephemeral: 'true' }), command: '/translate' }, connection, 'client-ephemeral'),
    (err) => err.code === 'command_menu_request_invalid',
  );
});
