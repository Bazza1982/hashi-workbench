import test from 'node:test';
import assert from 'node:assert/strict';
import { createRemoteDesktopClipboard } from './remote_desktop_clipboard.js';

const json = (status, payload) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });

function harness(overrides = {}) {
  const calls = [];
  const connection = { id: 'conn-1', enabled: true };
  const middleware = createRemoteDesktopClipboard({
    // The remote answers with the direction it actually took, like HASHI does.
    gateway: { request: async (path, init, id) => {
      calls.push({ path, init, id });
      let kind = 'file';
      try { kind = JSON.parse(init.body).kind || 'file'; } catch { kind = 'file'; }
      // A binary push echoes the byte count it stored, like HASHI's CF_HDROP receipt.
      const bytes = Buffer.isBuffer(init.body) ? init.body.length : 4;
      return json(200, { ok: true, kind, bytes, complete: true });
    } },
    registry: { get: id => (id === 'conn-1' ? connection : undefined) },
    connectionKeyFor: () => 'key-1',
    installation: { key: 'local-key', resolve: async () => ({ connection }) },
    enabled: () => true,
    fromInstance: 'workbench',
    ...overrides,
  });
  return { middleware, calls, connection };
}

function request(body, { headers = {}, query = {} } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return { body, query, get: name => lower[name.toLowerCase()] ?? '' };
}

function response() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.set = (name, value) => { res.headers[name] = value; return res; };
  res.status = code => { res.statusCode = code; return res; };
  res.json = payload => { res.body = payload; return res; };
  return res;
}

const base = { connection_id: 'conn-1', connection_key: 'key-1', session_id: 'sess-1', client_id: 'client-1', lease_id: 'lease-1' };

test('a text push carries the session, client and lease the desktop session issued', async () => {
  const { middleware, calls } = harness();
  const res = response();
  await middleware.push(request({ ...base, kind: 'text', text: 'from the phone', auto_paste: true }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, kind: 'text', bytes: 4 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/v1/desktop/clipboard/push');
  assert.equal(calls[0].id, 'conn-1');
  assert.deepEqual(JSON.parse(calls[0].init.body), { session_id: 'sess-1', client_id: 'client-1', lease_id: 'lease-1', auto_paste: true, kind: 'text', text: 'from the phone' });
});

test('a picture arrives as a data URL and reaches upstream as plain base64 with its mime', async () => {
  const { middleware, calls } = harness();
  const res = response();
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  await middleware.push(request({ ...base, kind: 'image', image_base64: `data:image/png;base64,${png}`, mime: 'image/png' }), res);
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.kind, 'image');
  assert.equal(body.image_base64, png);
  assert.equal(body.mime, 'image/png');
  assert.equal(body.auto_paste, false);
});

test('a mime the remote cannot decode is refused before anything is sent', async () => {
  const { middleware, calls } = harness();
  const res = response();
  await middleware.push(request({ ...base, kind: 'image', image_base64: 'AAAA', mime: 'image/gif' }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error_code, 'desktop_clipboard_invalid_image');
  assert.equal(calls.length, 0);
});

test('an empty text is refused instead of writing an empty clipboard', async () => {
  const { middleware, calls } = harness();
  const res = response();
  await middleware.push(request({ ...base, kind: 'text', text: '' }), res);
  assert.equal(res.body.error_code, 'desktop_clipboard_empty');
  assert.equal(calls.length, 0);
});

test('a whitespace-only copy is content and travels verbatim', async () => {
  // HASHI accepts it; refusing it here turned a legitimate paste into a 400.
  const { middleware, calls } = harness();
  const res = response();
  await middleware.push(request({ ...base, kind: 'text', text: '   \n\t ' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].init.body).text, '   \n\t ');
});

test('a named HASHI target never depends on this machine being logged in', async () => {
  const { middleware, calls } = harness({
    installation: { key: 'local-key', resolve: async () => {
      const error = new Error('desktop_not_logged_in');
      error.code = 'desktop_not_logged_in'; error.status = 503; throw error;
    } },
  });
  const res = response();
  await middleware.push(request({ ...base, kind: 'text', text: 'hi' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, 'conn-1');
});

test('a file receipt that admits it is incomplete is not reported as written', async () => {
  const body = Buffer.from('nine byte');
  const incomplete = harness({ gateway: { request: async () => json(200, { ok: true, kind: 'file', complete: false, bytes: body.length }) } });
  const first = response();
  await incomplete.middleware.push(request(body, { headers: { 'content-type': 'application/octet-stream' }, query: { ...base, name: 'notes.txt' } }), first);
  assert.equal(first.statusCode, 502);
  assert.equal(first.body.error_code, 'desktop_clipboard_incomplete_write');

  const short = harness({ gateway: { request: async () => json(200, { ok: true, kind: 'file', complete: true, bytes: 1 }) } });
  const second = response();
  await short.middleware.push(request(body, { headers: { 'content-type': 'application/octet-stream' }, query: { ...base, name: 'notes.txt' } }), second);
  assert.equal(second.statusCode, 502);
  assert.equal(second.body.error_code, 'desktop_clipboard_incomplete_write');
});

test('a dropped file travels as its own bytes with the identifiers on the query', async () => {
  const { middleware, calls } = harness();
  const res = response();
  const body = Buffer.from('binary payload');
  await middleware.push(request(body, { headers: { 'content-type': 'application/octet-stream' }, query: { ...base, name: 'notes.txt' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(calls[0].init.headers['Content-Type'], 'application/octet-stream');
  assert.deepEqual(calls[0].init.body, body);
  const query = new URLSearchParams(calls[0].path.split('?')[1]);
  assert.equal(query.get('name'), 'notes.txt');
  assert.equal(query.get('lease_id'), 'lease-1');
  assert.equal(query.get('session_id'), 'sess-1');
});

test('a traversal or device file name never reaches the remote download folder', async () => {
  for (const name of ['..\\evil.exe', '../../etc/passwd', 'con.txt', 'trailing. ', '']) {
    const { middleware, calls } = harness();
    const res = response();
    await middleware.push(request(Buffer.from('x'), { headers: { 'content-type': 'application/octet-stream' }, query: { ...base, name } }), res);
    assert.equal(res.statusCode, 400, name);
    assert.equal(res.body.error_code, 'desktop_clipboard_invalid_name', name);
    assert.equal(calls.length, 0, name);
  }
});

test('the transfer needs the control lease the session issued', async () => {
  const { middleware, calls } = harness();
  const res = response();
  await middleware.push(request({ ...base, lease_id: '', kind: 'text', text: 'hi' }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error_code, 'desktop_clipboard_needs_control');
  assert.equal(calls.length, 0);
});

test('a changed connection key is refused exactly like the desktop proxy does', async () => {
  const { middleware, calls } = harness();
  const res = response();
  await middleware.push(request({ ...base, connection_key: 'stale', kind: 'text', text: 'hi' }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error_code, 'desktop_connection_changed');
  assert.equal(calls.length, 0);
});

test('a cross-site caller is refused before any upstream connection is used', async () => {
  const { middleware, calls } = harness();
  const res = response();
  await middleware.push(request({ ...base, kind: 'text', text: 'hi' }, { headers: { 'sec-fetch-site': 'cross-site' } }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error_code, 'desktop_forbidden');
  assert.equal(calls.length, 0);
});

test('the local standalone desktop reports that it has no clipboard bridge', async () => {
  const { middleware, calls } = harness({ localBackend: { request: async () => json(200, { ok: true }) } });
  const res = response();
  await middleware.push(request({ ...base, connection_id: 'local-desktop', connection_key: 'local-key', kind: 'text', text: 'hi' }), res);
  assert.equal(res.statusCode, 501);
  assert.equal(res.body.error_code, 'desktop_clipboard_unsupported');
  assert.equal(calls.length, 0);
});

test('a pulled picture is relayed with the fields the client renders', async () => {
  const { middleware } = harness({
    gateway: { request: async () => json(200, { ok: true, kind: 'image', mime: 'image/png', image_base64: 'QUJD', width: 2, height: 3, secret: 'drop me' }) },
  });
  const res = response();
  await middleware.pull(request(base), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, kind: 'image', mime: 'image/png', image_base64: 'QUJD', width: 2, height: 3 });
});

test('an upstream refusal keeps its own desktop code and status', async () => {
  const { middleware } = harness({ gateway: { request: async () => json(409, { ok: false, error_code: 'desktop_control_expired' }) } });
  const res = response();
  await middleware.pull(request(base), res);
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, { ok: false, error_code: 'desktop_control_expired' });
});

test('an upstream code outside the desktop namespace is not passed through', async () => {
  const { middleware } = harness({ gateway: { request: async () => json(400, { ok: false, error_code: 'INSERT into' }) } });
  const res = response();
  await middleware.pull(request(base), res);
  assert.equal(res.body.error_code, 'desktop_clipboard_failed');
});

// The selected target owns the route, exactly like frames: a named HASHI
// connection must reach the gateway even when a local installation binding
// exists, instead of having the remote key checked against that binding.
test('a named HASHI connection reaches the gateway under production wiring', async () => {
  const { middleware, calls } = harness({
    localBackend: { request: async () => json(200, { ok: true }) },
    connectionKeyFor: connection => `key-${connection.id}`,
    installation: { key: 'local-key', resolve: async () => ({ connection: { id: 'desktop-local', enabled: true } }) },
  });
  const res = response();
  await middleware.push(request({ ...base, connection_key: 'key-conn-1', kind: 'text', text: 'hello' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, 'conn-1');
  assert.equal(calls[0].path, '/api/v1/desktop/clipboard/push');
});

test('whitespace in the copied text is preserved verbatim', async () => {
  const { middleware, calls } = harness();
  const res = response();
  const text = '  indented twice\nand a trailing newline\n';
  await middleware.push(request({ ...base, kind: 'text', text }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(calls[0].init.body).text, text);
});

test('a bare 2xx without a receipt is not reported as a write', async () => {
  const { middleware } = harness({ gateway: { request: async () => json(200, {}) } });
  const res = response();
  await middleware.push(request({ ...base, kind: 'text', text: 'hello' }), res);
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error_code, 'desktop_clipboard_unconfirmed');
});

test('a receipt naming another direction is refused', async () => {
  const { middleware } = harness({ gateway: { request: async () => json(200, { ok: true, kind: 'text' }) } });
  const res = response();
  await middleware.push(request(Buffer.from('binary payload'), {
    headers: { 'content-type': 'application/octet-stream' }, query: { ...base, name: 'notes.txt' },
  }), res);
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.error_code, 'desktop_clipboard_unconfirmed');
});

// HASHI confirms a CF_HDROP write with `complete:true`. A receipt that simply
// omits the field (only ok/kind/bytes) used to pass and was reported as written.
test('a file receipt without complete is not reported as written', async () => {
  const body = Buffer.from('nine byte');
  const silent = harness({ gateway: { request: async () => json(200, { ok: true, kind: 'file', bytes: body.length }) } });
  const res = response();
  await silent.middleware.push(request(body, { headers: { 'content-type': 'application/octet-stream' }, query: { ...base, name: 'notes.txt' } }), res);
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, { ok: false, error_code: 'desktop_clipboard_incomplete_write' });

  const confirmed = harness({ gateway: { request: async () => json(200, { ok: true, kind: 'file', bytes: body.length, complete: true }) } });
  const ok = response();
  await confirmed.middleware.push(request(body, { headers: { 'content-type': 'application/octet-stream' }, query: { ...base, name: 'notes.txt' } }), ok);
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.ok, true);
});
