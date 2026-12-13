import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const agents = [
  { id: 'lily', name: 'lily', display_name: 'Lily', online: true, is_active: true,
    frontend_session_id: 'lily-session', frontend_context_generation: 1 },
  { id: 'qc', name: 'qc', display_name: 'Quality', online: true, is_active: true,
    frontend_session_id: 'qc-session', frontend_context_generation: 1 },
];
const row = (agent, ordinal, text, channel = 'final') => ({
  canonical: true, session_id: agent.frontend_session_id, context_generation: 1,
  source_sequence: ordinal, message_id: `${agent.id}-${ordinal}`,
  role: 'assistant', text, channel, ts: new Date(Date.UTC(2026, 11, 12) + ordinal * 1000).toISOString(),
  ...(channel === 'hchat-reply' ? { hchat_from_agent: 'qc', hchat_from_instance: 'MSI' } : {}),
});
const history = [
  row(agents[0], 1, 'The **invoice** is ready'),
  ...Array.from({ length: 180 }, (_, i) => row(agents[0], i + 2, '**APPROVE** review 419', 'hchat-reply')),
];
const sender = row(agents[1], 1, '**APPROVE** review 419');

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function waitForPreviews(origin, child, output) {
  const deadline = Date.now() + 12000;
  let last;
  let rosterReady = false;
  while (Date.now() < deadline && child.exitCode === null) {
    if (!rosterReady) {
      const response = await fetch(origin + '/api/config', { signal: AbortSignal.timeout(1000) }).catch(() => null);
      rosterReady = response?.ok && (await response.json()).agents?.length === agents.length;
      if (!rosterReady) {
        await new Promise(resolve => setTimeout(resolve, 100));
        continue;
      }
    }
    const response = await fetch(origin + '/api/conversation-previews', { signal: AbortSignal.timeout(1000) })
      .catch(() => null);
    if (response?.ok) {
      last = await response.json();
      if (last.previews?.lily?.preview && last.previews?.qc?.preview) return last.previews;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail(`previews did not settle: ${JSON.stringify(last)}; ${output()}`);
}

const capture = process.env.WORKBENCH_PREVIEW_SCREENSHOT;
const scenarios = [
  { mode: 'legacy', title: 'real Workbench preview uses a HASHI history cursor in legacy mode' },
  { mode: 'gateway', title: 'real Workbench preview uses a HASHI history cursor in gateway mode' },
];
if (capture || process.env.WORKBENCH_PREVIEW_BROWSER === '1') {
  scenarios.push({ mode: 'gateway', mixed: true,
    title: 'Chromium keeps the indexed legacy dialogue after exhausting canonical history' });
}

for (const { mode, mixed, title } of scenarios) {
  test(title, async t => {
    const requests = [];
    const upstream = http.createServer((req, res) => {
      const signed = req.url.startsWith('/workbench/v1/proxy/');
      const url = new URL(req.url.replace(/^\/workbench\/v1\/proxy/, ''), 'http://fixture.invalid');
      let status = 200;
      let payload;
      if (url.pathname === '/workbench/v1/status') {
        payload = { ok: true, instance: { instance_id: 'hashi-preview-test' } };
      } else if (['/workbench/v1/health', '/api/health'].includes(url.pathname)) {
        payload = { ok: true, status: 'ok', instance_id: 'hashi-preview-test' };
      } else if (url.pathname === '/api/agents') {
        payload = { ok: true, agents };
      } else if (url.pathname === '/api/v1/agents/lily/history') {
        requests.push({ signed, query: Object.fromEntries(url.searchParams) });
        const cursor = url.searchParams.get('cursor');
        const limit = Number(url.searchParams.get('limit'));
        const end = cursor?.startsWith('older.') ? Number(cursor.slice(6))
          : url.searchParams.get('before_session_id') === 'lily-session'
            ? Number(url.searchParams.get('before_ordinal')) - 1 : null;
        if (end === null || !Number.isSafeInteger(end) || !limit) {
          status = 400;
          payload = { ok: false, error_code: 'invalid_history_cursor' };
        } else if (mixed) {
          // The older exchange exists in the legacy transcript only.
          payload = { ok: true, messages: [], history_complete: true, next_cursor: null };
        } else {
          const start = Math.max(0, end - limit);
          payload = { ok: true, messages: history.slice(start, end), history_complete: start === 0,
            next_cursor: start > 0 ? `older.${start}` : null };
        }
      } else if (/^\/api\/(transcript|chat-projection)\/(lily|qc)(\/poll)?$/.test(url.pathname)) {
        const isReceiver = url.pathname.includes('/lily');
        const messages = isReceiver ? history : [sender];
        const limit = Number(url.searchParams.get('limit') || 60);
        const projection = { ok: true, offset: 1234, session_id: isReceiver ? 'lily-session' : 'qc-session',
          context_generation: 1, history_generation: 1, message_cursor: messages.length, requests: [],
          history_complete: messages.length <= limit, messages: url.pathname.endsWith('/poll') ? [] : messages.slice(-limit) };
        payload = url.pathname.includes('/chat-projection/')
          ? { ok: true, chat_projection_version: 2, projection } : projection;
      } else {
        status = 404;
        payload = { ok: false, error_code: 'not_found' };
      }
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
    const upstreamPort = await listen(upstream);
    const slot = http.createServer();
    const port = await listen(slot);
    await new Promise(resolve => slot.close(resolve));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-preview-http-'));
    const upstreamUrl = 'http://127.0.0.1:' + upstreamPort;
    const child = spawn(process.execPath, ['server/index.js'], {
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1',
        BRIDGE_U_API: mode === 'legacy' ? upstreamUrl : '', HASHI_REMOTE_URL: mode === 'gateway' ? upstreamUrl : '',
        HASHI_WORKBENCH_CONNECTIONS_FILE: path.join(root, 'connections.json'), HASHI_WORKBENCH_CONNECTIONS_JSON: '',
        HASHI_REMOTE_SHARED_TOKEN: 'preview-test-loopback-token',
        HASHI_WORKBENCH_STATE_DIR: path.join(root, 'state'), HASHI_WORKBENCH_DATA_DIR: path.join(root, 'data'),
        HASHI_WORKBENCH_OBSERVABILITY_DIR: path.join(root, 'logs'),
        HASHI_WORKBENCH_MDNS_DISCOVERY: '0', HASHI_WORKBENCH_DEBUG_LOG: '0',
        HASHI_WORKBENCH_UI_DIR: mixed ? path.resolve('dist') : '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    t.after(async () => {
      if (child.exitCode === null) { child.kill(); await once(child, 'exit'); }
      await new Promise(resolve => upstream.close(resolve));
      fs.rmSync(root, { recursive: true, force: true });
    });
    const origin = 'http://127.0.0.1:' + port;
    const previews = await waitForPreviews(origin, child, () => output.slice(-8000));
    assert.equal(previews.lily.preview, 'The invoice is ready');
    assert.equal(previews.lily.receipt_only, false);
    assert.equal(previews.qc.preview, 'APPROVE review 419');
    assert.deepEqual(requests, [
      { signed: mode === 'gateway', query: { limit: '60', before_session_id: 'lily-session', before_ordinal: '122' } },
      ...(mixed ? [] : [
        { signed: mode === 'gateway', query: { limit: '60', cursor: 'older.61' } },
        { signed: mode === 'gateway', query: { limit: '60', cursor: 'older.1' } },
      ]),
    ]);

    if (mixed) {
      const { chromium } = await import('playwright');
      const browser = await chromium.launch();
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        await page.goto(origin);
        const preview = (id) => page.locator(`.telegram-chat-item[data-agent-id="${id}"] .telegram-chat-preview`);
        await preview('lily').filter({ hasText: /^The invoice is ready$/ }).waitFor({ timeout: 12000 });
        await preview('qc').filter({ hasText: /^APPROVE review 419$/ }).waitFor({ timeout: 12000 });
        await page.locator('.telegram-chat-item[data-agent-id="lily"]').click();
        const complete = page.locator('.chat-history-complete');
        if (!await complete.isVisible()) {
          await page.locator('.chat-history-load-btn').click({ timeout: 6000 });
        }
        await complete.waitFor({ timeout: 6000 });
        assert.ok(requests.some(request => request.signed && request.query.limit === '80'),
          'the open conversation requested an older canonical history page');
        const after = await (await fetch(origin + '/api/conversation-previews')).json();
        assert.equal(after.previews.lily.preview, 'The invoice is ready');
        assert.equal(await preview('lily').innerText(), 'The invoice is ready');
        assert.equal(await preview('qc').innerText(), 'APPROVE review 419');
        if (capture) await page.screenshot({ path: capture });
      } catch (error) {
        const visible = await page.locator('body').innerText();
        throw new Error(visible.slice(0, 1600), { cause: error });
      } finally {
        await browser.close();
      }
    }
  });
}
