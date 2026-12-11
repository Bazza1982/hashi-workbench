/** Isolated responsive smoke test: real App and production CSS, synthetic HTTP
 * fixtures only. No HASHI instance, credentials, paid API, or user state used.
 * PLAYWRIGHT_CHROMIUM_EXECUTABLE can point at an installed Chrome/Chromium.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = process.env.SEARCH_TEST_OUTPUT || path.join(root, 'test-results', 'chat-search');
await fs.mkdir(output, { recursive: true });
const vite = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 0, open: false } });
let browser;
const results = [];
try {
  await vite.listen();
  const url = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
    args: ['--no-sandbox'],
  });
  for (const [name, width, height, theme] of [['desktop', 1440, 900, 'atm'], ['tablet', 1024, 768, 'bright'], ['phone', 390, 844, 'dark'], ['small-phone', 320, 740, 'atm']]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 1100 });
    const page = await context.newPage(); page.setDefaultTimeout(12000);
    const conversation = page.locator('.telegram-layout:visible .chat-search-live:not([hidden])');
    const errors = [], calls = [], telemetry = [], sync = [];
    page.on('pageerror', error => errors.push(error.message));
    let delayContext = false, releaseContext, bump = 0;
    const agents = [{ id: 'agent-a', name: 'agent-a', display_name: 'Alpha', engine: 'mock-engine', online: true, is_active: true },
      { id: 'agent-b', name: 'agent-b', display_name: 'Beta', engine: 'mock-engine', online: true, is_active: true }];
    const hits = Array.from({ length: 41 }, (_, i) => ({ result_id: `result-${i}`, agent_id: i % 2 ? 'agent-a' : 'agent-b',
      session_id: `old-${i % 2 ? 'agent-a' : 'agent-b'}`, context_generation: 1, role: 'assistant',
      timestamp: '2026-09-01T10:00:00Z', snippet: `Historical needle result ${i} — **markdown**, 中文搜索 and C:\\home\\project` }));
    const record = (id, number, text) => ({ role: 'assistant', text, message_ref: `${id}-${number}`,
      session_id: `session-${id}`, context_generation: 1, created_at: `2026-09-16T10:00:${String(number % 60).padStart(2, '0')}Z` });
    const snapshot = id => ({ ok: true, session_id: `session-${id}`, context_generation: 1,
      offset: 100 + bump, history_complete: true, requests: [], request_discovery_complete: true, activity_replay_durable: true });
    await page.route('**/api/**', async route => {
      const req = route.request(), u = new URL(req.url()), pathname = u.pathname;
      const body = req.postDataJSON?.() || {}; calls.push({ path: pathname, method: req.method(), body });
      let payload;
      if (pathname === '/api/config') payload = { agents, hashi: { active_connection: 'connection-a', mode: 'remote',
        connections: [{ id: 'connection-a', display_name: 'Synthetic HASHI', enabled: true, remote_url: 'http://not-used.invalid' }] } };
      else if (pathname === '/api/system') payload = { bridge: { online: true }, cpu: 1, memory: { used: 100 } };
      else if (pathname === '/api/sessions') payload = { sessions: Object.fromEntries(agents.map(a => [a.id, { model: 'mock-model' }])) };
      else if (pathname === '/api/backends/catalogue') payload = {};
      else if (pathname === '/api/project-log/list') payload = { projects: [] };
      else if (pathname.endsWith('/commands')) payload = { commands: [] };
      else if (pathname.endsWith('/overview')) payload = { overview: {} };
      else if (pathname === '/api/chat/unread-state/sync') { sync.push(body); payload = { schema_version: 1, revision: 0, scopes: [] }; }
      else if (pathname === '/api/chat/unread-state/telemetry' || pathname === '/api/debug/ui-event') {
        telemetry.push(...(body.events || [body])); payload = { ok: true, persisted: true, accepted_count: body.events?.length || 1 };
      } else if (pathname.startsWith('/api/transcript/')) {
        const id = pathname.split('/')[3];
        payload = { ...snapshot(id), messages: pathname.endsWith('/poll')
          ? bump ? [record(id, bump, `New live answer ${bump}`)] : []
          : [record(id, 1, 'Live conversation is separate from historical search')] };
      } else if (pathname.startsWith('/api/chat/search/')) {
        const operation = pathname.split('/').at(-1);
        const filtered = hits.filter(hit => !body.agent_id || body.agent_id === hit.agent_id);
        if (['query', 'continue', 'page'].includes(operation)) payload = {
          ok: true, connection_id: 'connection-a', search_id: 'synthetic-search',
          results: operation === 'page' ? hits.slice(40) : filtered.slice(0, 40),
          found_count: filtered.length, done: true, next_offset: operation === 'page' || filtered.length <= 40 ? null : 40,
          coverage: { complete: true, reasons: [], mode: 'sessions' },
        };
        else if (operation === 'context') {
          if (delayContext) await new Promise(resolve => { releaseContext = resolve; });
          const hit = hits.find(hit => hit.result_id === body.result_id);
          payload = { ok: true, connection_id: 'connection-a', result_id: hit.result_id, agent_id: hit.agent_id,
            session_id: hit.session_id, context_generation: 1, read_only: true, target_ref: 'historic-20',
            messages: Array.from({ length: 41 }, (_, i) => ({ message_ref: `historic-${i}`, role: i % 2 ? 'user' : 'assistant',
              text: i === 20 ? '**needle** target\n\n```js\nconst needle = "[x].*";\n```\n<img src=x onerror=alert(1)>'
                : `Context ${i}: a retained message from an older Session. `.repeat(3),
              content_format: 'markdown', timestamp: '2026-09-01T10:00:00Z' })) };
        } else if (operation === 'cancel') payload = { ok: true };
      } else if (pathname === '/api/workbench/events') return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': synthetic\n\n' });
      if (!payload) payload = { ok: true }; // Optional unrelated panels may query their own metadata.
      try { await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) }); } catch { /* aborted page */ }
    });
    await page.addInitScript(({ theme }) => {
      localStorage.setItem('workbench-lang', 'en'); localStorage.setItem('workbench-layout', 'telegram');
      localStorage.setItem('workbench-theme', theme); localStorage.setItem('workbench-telegram-active', 'agent-a');
    }, { theme });
    try {
      await page.goto(url);
      await page.locator('.telegram-chat-select').first().waitFor();
      // Global entry is inside Workbench, not browser chrome.
      await page.locator('.chat-search-entry').click();
      const input = page.locator('.chat-search-input-row input'); await input.fill('needle');
      await page.waitForFunction(() => document.querySelectorAll('.chat-search-result').length === 40);
      assert.ok(await page.locator('.chat-search-result mark').count());
      await page.screenshot({ path: path.join(output, `${name}-results.png`) });
      const bounds = await page.locator('.chat-search-panel').boundingBox();
      assert.ok(bounds.width <= width && bounds.height > 250, `${name}: usable search region`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name}: no horizontal page overflow`);
      const inputHeight = (await input.boundingBox()).height; assert.ok(inputHeight >= 44, 'touch target/input height');
      // Measure while visible, after Playwright's normal scroll-into-view. A
      // display:none results viewport reports zero on compact history screens.
      await page.locator('.chat-search-result').nth(8).scrollIntoViewIfNeeded();
      const resultsScroll = await page.locator('.chat-search-results').evaluate(el => el.scrollTop);
      await page.locator('.chat-search-result').nth(8).click();
      await page.locator('.chat-original-navigation').waitFor();
      await conversation.locator('.chat-transcript .is-search-target').waitFor();
      assert.equal(await page.locator('.chat-search-history').count(), 0, 'result leaves the separate history viewer');
      assert.equal(await page.locator('.chat-original-readonly-note').count(), 1, 'archived Session is visibly read only');
      // The live composer stays mounted to preserve its state, but archived
      // navigation must make it invisible, non-editable and unable to send.
      const composer = conversation.locator('.composer-field textarea');
      assert.equal(await composer.isVisible(), false, 'archived Session hides the retained composer');
      assert.equal(await composer.isEditable(), false, 'archived Session composer cannot be edited');
      assert.equal(await conversation.locator('.controls-row:visible').count(), 0,
        'archived Session cannot expose live send controls');
      const messages = conversation.locator('.chat-transcript .chat');
      const navigationBounds = await page.locator('.chat-original-navigation').boundingBox();
      const transcriptBounds = await messages.boundingBox();
      const footerBounds = await page.locator('.chat-original-readonly-note').boundingBox();
      assert.ok(transcriptBounds.height > 200, `${name}: original transcript remains usable`);
      assert.ok(navigationBounds.y + navigationBounds.height <= transcriptBounds.y + 1,
        `${name}: navigation cannot overlap the transcript`);
      assert.ok(transcriptBounds.y + transcriptBounds.height <= footerBounds.y + 1,
        `${name}: read-only footer stays below the transcript`);
      for (const button of await page.locator('.chat-original-navigation button').all()) {
        assert.ok(await button.evaluate(el => {
          const box = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        }), `${name}: every navigation button receives pointer events`);
      }
      const pos = await messages.evaluate(el => { el.scrollTop = 150; el.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true })); return el.scrollTop; });
      bump = 2; await page.waitForTimeout(1250);
      assert.equal(await messages.evaluate(el => el.scrollTop), pos, 'live arrivals cannot steal the historical position');
      await page.screenshot({ path: path.join(output, `${name}-context.png`) });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name}: located conversation has no horizontal overflow`);
      await page.getByRole('button', { name: 'Back to results', exact: true }).click();
      await input.waitFor({ state: 'visible' });
      assert.equal(await input.inputValue(), 'needle');
      assert.equal(await page.locator('.chat-search-results').evaluate(el => el.scrollTop), resultsScroll, 'Back preserves results scroll');
      if (width < 760) {
        await page.locator('.chat-search-result').first().click(); await conversation.locator('.is-search-target').waitFor();
        await page.goBack(); await input.waitFor({ state: 'visible' });
        await page.locator('.chat-original-navigation').waitFor({ state: 'detached' });
        assert.equal(await page.locator('.telegram-main').isVisible(), false, 'native Back cannot leave history below the results');
        assert.equal(await input.inputValue(), 'needle', 'native Back restores search results');
        await page.locator('.chat-search-result').first().click(); await conversation.locator('.is-search-target').waitFor();
        await page.locator('.mobile-chat-back').click();
        await input.waitFor({ state: 'visible' });
        await page.locator('.chat-original-navigation').waitFor({ state: 'detached' });
      }
      await page.locator('.chat-search-result').nth(2).click();
      await page.locator('.chat-original-navigation').waitFor();
      await conversation.locator('.chat-transcript .is-search-target').waitFor();
      await page.getByRole('button', { name: 'Return to current conversation', exact: true }).click();
      await page.locator('.chat-original-navigation').waitFor({ state: 'detached' });
      assert.equal(await composer.isVisible(), true, 'current Session restores the composer');
      assert.equal(await composer.isEditable(), true, 'current Session composer is editable again');
      // Per-agent search uses the same input and sends an explicit scope.
      await page.locator('.chat-search-button:visible').first().click(); await input.waitFor({ state: 'visible' });
      await page.waitForTimeout(400);
      assert.ok(calls.filter(c => c.path.endsWith('/search/query')).at(-1).body.agent_id);
      // Compact/regular/wide transitions preserve the query without a second UI.
      await page.setViewportSize({ width: width < 760 ? 1200 : 390, height });
      assert.equal(await input.inputValue(), 'needle'); assert.equal(await page.locator('.chat-search-panel').count(), 1);
      await page.setViewportSize({ width, height });
      const isReadOnlySync = (call) => ['/api/chat/drafts/sync', '/api/chat/pins/sync'].includes(call.path)
        && call.body?.schema_version === 1 && Array.isArray(call.body?.scopes);
      const isLiveVoiceContext = (call) => ['/api/live-voice/operation', '/api/translate/operation'].includes(call.path)
        && call.body?.operation === 'context';
      const isAvatarEnsure = (call) => /^\/api\/agents\/[^/]+\/avatar\/ensure$/.test(call.path)
        && Object.keys(call.body || {}).length === 0;
      const unexpectedMutations = calls.filter(c => c.method !== 'GET' && !c.path.startsWith('/api/chat/search/')
        && !c.path.includes('/telemetry') && c.path !== '/api/chat/unread-state/sync' && c.path !== '/api/debug/ui-event'
        && !isReadOnlySync(c) && !isLiveVoiceContext(c) && !isAvatarEnsure(c));
      assert.deepEqual(unexpectedMutations, [],
        'search causes no chat/send, runtime/session binding, or model request');
      assert.deepEqual(errors, []);
      results.push({ name, viewport: { width, height }, theme, passed: true, requests: calls.length });
      console.log(`PASS ${name} ${width}x${height} (${theme})`);
    } catch (error) {
      console.error('PRIMARY FAILURE', error);
      await page.screenshot({ path: path.join(output, `${name}-failure.png`) }).catch(() => {});
      await fs.writeFile(path.join(output, `${name}-failure.txt`), `${error.stack}\nPage errors: ${JSON.stringify(errors)}\n${await page.locator('body').innerText()}`);
      throw error;
    } finally { await context.close(); }
  }
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify(results, null, 2));
} finally { await browser?.close(); await vite.close(); }
