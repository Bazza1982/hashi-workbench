// Stage 4 acceptance: both command panels rendered from the real HASHI catalog.
//
// The catalog fixture is the actual /api/commands/catalog payload produced by
// HASHI's own builder (see WB_CATALOG_FIXTURE). No HASHI process is started and
// nothing is executed: the stub records command sends so the panel's dispatch
// path can be asserted without touching an instance.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { chromium, expect } from '@playwright/test';

assert.ok(fs.existsSync('dist/index.html'), 'run npm run build before the command-panel check');
const fixturePath = process.env.WB_CATALOG_FIXTURE || '';
assert.ok(fixturePath && fs.existsSync(fixturePath),
  'set WB_CATALOG_FIXTURE to the HASHI catalog dump (en + zh-CN payloads)');
const catalogs = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
const shotDir = process.env.WB_SHOT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'wb-command-panel-'));
fs.mkdirSync(shotDir, { recursive: true });

const sent = [];
let catalogUnsupported = false;
// An instance that publishes the catalog but does not judge the declared panel.
let catalogUnenforced = false;
const agents = ['alpha', 'beta'].map((name) => ({
  id: name, name, display_name: name === 'alpha' ? 'Alpha' : 'Beta',
  engine: 'her-v3', online: true, is_active: true,
}));
const config = {
  agents,
  hashi: {
    mode: 'remote', active_connection: 'fixture',
    connections: [{ id: 'fixture', display_name: 'Fixture', enabled: true, remote_url: 'https://not-connected.invalid' }],
  },
};
// The legacy command catalogue each Agent exposes; the global panel uses it to
// decide which Agent can carry an instance command.
const commandsFor = () => Object.values(catalogs.en.commands).flat()
  .filter((entry) => entry.panel_visible !== false)
  .map((entry) => ({ name: entry.name, description: entry.description, enabled: true, usage: `/${entry.name}` }));
// Both Agents register the status query; only Beta's policy permits it. This is
// the reviewer's first P1: the registry list alone would hand it to Alpha and
// collect a refusal.
const availableFor = (agentId) => commandsFor()
  .map((entry) => entry.name)
  .filter((name) => !(agentId === 'alpha' && name === 'status'));

const app = express();
app.use(express.static('dist'));
app.get('/api/command-catalog', (req, res) => {
  if (catalogUnsupported) return res.status(501).json({ ok: false, error_code: 'command_catalog_unsupported' });
  const locale = String(req.query.locale || 'en');
  const payload = { ...(catalogs[locale] || catalogs.en) };
  if (catalogUnenforced) delete payload.capabilities;
  const panel = String(req.query.panel || '');
  if (!['agent', 'global'].includes(panel) || (panel === 'agent' && !req.query.agent_id)) {
    return res.status(400).json({ ok: false, error_code: 'command_catalog_panel_invalid' });
  }
  return res.json(payload);
});
app.use('/api', express.json(), (req, res) => {
  if (req.method === 'POST' && /^\/agents\/[^/]+\/command$/.test(req.path)) {
    sent.push({ agentId: /^\/agents\/([^/]+)\/command$/.exec(req.path)?.[1], body: req.body });
    // A real instance answers an instance-wide query with text; the global
    // panel has to show that answer where the user pressed the button.
    return res.json({ ok: true, command_ui_version: 1,
      messages: [{ channel: 'system', text: 'lily · online' }], notifications: [] });
  }
  let result = { ok: true };
  if (['/config', '/runtime-summary'].includes(req.path)) result = config;
  else if (req.path === '/system') result = { bridge: { online: true } };
  else if (req.path === '/sessions') result = { sessions: {} };
  else if (req.path === '/project-log/list') result = { projects: [] };
  else if (req.path === '/chat/unread-state/sync') result = { schema_version: 1, revision: 0, scopes: [] };
  else if (req.path.endsWith('/commands')) {
    const agentId = /^\/agents\/([^/]+)\/commands$/.exec(req.path)?.[1] || '';
    result = { ok: true, commands: commandsFor(), available: availableFor(agentId) };
  }
  else if (req.path.endsWith('/overview')) result = { overview: {} };
  else if (req.path.startsWith('/transcript/')) result = { ok: true, messages: [], offset: 0, history_complete: true };
  return res.json(result);
});
app.get('*', (_req, res) => res.sendFile(path.resolve('dist/index.html')));

const service = await new Promise((resolve) => {
  const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
});
const base = `http://127.0.0.1:${service.address().port}`;
const errors = [];
let browser;
const results = [];
const record = (label, detail = '') => { results.push(`${label}${detail ? `: ${detail}` : ''}`); };

try {
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  const openPage = async (context, { layout = 'telegram', agent = 'alpha', hash = '' } = {}) => {
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(([layoutId, agentId]) => {
      localStorage.setItem('workbench-lang', 'en');
      localStorage.setItem('workbench-layout', layoutId);
      localStorage.setItem('workbench-chat-active-v2:fixture', agentId);
    }, [layout, agent]);
    await page.goto(`${base}${hash}`);
    return page;
  };
  const openAgentPanel = async (page) => {
    await page.locator('.attach-btn').first().click();
    await page.getByRole('menuitem', { name: 'Command panel', exact: true }).click();
    const panel = page.getByRole('dialog', { name: 'Agent commands' });
    await expect(panel).toBeVisible();
    return panel;
  };

  // 1. Desktop, per-Agent panel: scope isolation from the real catalog.
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const agentPage = await openPage(desktop);
  const panel = await openAgentPanel(agentPage);
  await expect(panel.getByRole('button', { name: /\/reboot min/ })).toBeVisible();
  await expect(panel.locator('code', { hasText: '/reboot max' })).toHaveCount(0);
  await expect(panel.locator('code', { hasText: '/sleep' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /\/transfer/ })).toBeVisible();
  await expect(panel.locator('code', { hasText: '/cron list all' })).toHaveCount(0);
  record('agent panel shows /reboot min and /transfer');
  record('agent panel hides /reboot max, /sleep and /cron list all');

  // 2. A high-impact command must ask first, then send exactly once.
  await panel.getByRole('button', { name: /\/telegram disconnect/ }).click();
  const danger = agentPage.getByRole('alertdialog');
  await expect(danger).toBeVisible();
  await expect(danger).toContainText('/telegram disconnect');
  await danger.getByRole('button', { name: 'Cancel' }).click();
  await expect(danger).toHaveCount(0);
  assert.equal(sent.length, 0, 'cancelling must not send anything');
  await panel.getByRole('button', { name: /\/telegram disconnect/ }).click();
  await agentPage.getByRole('alertdialog').getByRole('button', { name: 'Run it' }).click();
  await expect.poll(() => sent.length).toBe(1);
  assert.equal(sent[0].body?.command, '/telegram disconnect');
  // The panel declares which surface asked, so the backend can judge it.
  assert.equal(sent[0].body?.command_ui?.panel_scope, 'agent');
  record('danger command asks first and sends once', sent[0].body?.command);
  record('the per-Agent panel declares panel_scope=agent');

  // 3. A parameter command collects its argument instead of demanding syntax.
  await panel.getByRole('button', { name: /\/transfer/ }).click();
  const inputDialog = agentPage.getByRole('dialog', { name: /Arguments for \/transfer/ });
  await expect(inputDialog).toBeVisible();
  await inputDialog.getByRole('textbox').fill('beta');
  await inputDialog.getByRole('button', { name: 'Send' }).click();
  // /transfer is high-impact too, so its parameters are confirmed once more
  // before anything is sent.
  await expect(agentPage.getByRole('alertdialog')).toBeVisible();
  await agentPage.getByRole('alertdialog').getByRole('button', { name: 'Run it' }).click();
  await expect.poll(() => sent.length).toBe(2);
  assert.equal(sent[1].body?.command, '/transfer beta');
  record('parameter command sends its typed argument', sent[1].body?.command);
  await agentPage.screenshot({ path: path.join(shotDir, 'agent-panel-desktop.png') });

  // 4. Desktop, global panel inside the control panel.
  const globalPage = await openPage(desktop, { layout: 'workspace' });
  await globalPage.getByRole('button', { name: 'Command panel', exact: true }).click();
  const globalPanel = globalPage.getByRole('dialog', { name: 'Instance commands' });
  await expect(globalPanel).toBeVisible();
  await expect(globalPanel.getByRole('button', { name: /\/reboot max/ }).first()).toBeVisible();
  await expect(globalPanel.getByRole('button', { name: /\/sleep/ }).first()).toBeVisible();
  await expect(globalPanel.locator('code', { hasText: '/transfer' })).toHaveCount(0);
  await expect(globalPanel.locator('code', { hasText: '/reboot min' })).toHaveCount(0);
  record('global panel shows /reboot max and /sleep only');
  await globalPage.screenshot({ path: path.join(shotDir, 'global-panel-desktop.png') });

  // 4b. Cold start: this page never visited a chat, so no command catalogue
  //     was loaded before the panel opened. The instance command must still be
  //     dispatchable, declare its scope, and show its answer in the panel.
  const beforeGlobal = sent.length;
  await globalPanel.getByRole('button', { name: /\/status all/ }).first().click();
  await expect.poll(() => sent.length).toBe(beforeGlobal + 1);
  const globalSent = sent[sent.length - 1];
  assert.equal(globalSent.body?.command, '/status all');
  assert.equal(globalSent.body?.command_ui?.panel_scope, 'global');
  assert.equal(globalSent.agentId, 'beta',
    'the carrier must be the Agent whose policy permits the command, not the first one that registered it');
  await expect(globalPanel.getByText('Result', { exact: true })).toBeVisible();
  await expect(globalPanel.getByText('lily · online')).toBeVisible();
  record('cold-started global panel dispatches, declares global and shows the receipt',
    `${globalSent.agentId}:${globalSent.body?.command}`);
  await globalPage.screenshot({ path: path.join(shotDir, 'global-panel-receipt.png') });

  // 5. Mobile: the same panels must fit the phone viewport.
  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block',
  });
  const mobilePage = await openPage(mobileContext, { hash: '#wb/chats/alpha' });
  const mobilePanel = await openAgentPanel(mobilePage);
  const box = await mobilePanel.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 391, `mobile panel fits the viewport (${JSON.stringify(box)})`);
  await expect(mobilePanel.getByRole('button', { name: /\/reboot min/ })).toBeVisible();
  await mobilePage.screenshot({ path: path.join(shotDir, 'agent-panel-mobile.png') });
  record('mobile agent panel fits 390px', `${Math.round(box.width)}x${Math.round(box.height)}`);

  // 6. An older instance degrades with a named message instead of a blank panel.
  catalogUnsupported = true;
  const oldPage = await openPage(desktop, { agent: 'beta' });
  await oldPage.locator('.attach-btn').first().click();
  await oldPage.getByRole('menuitem', { name: 'Command panel', exact: true }).click();
  const degraded = oldPage.getByRole('dialog', { name: 'Agent commands' });
  await expect(degraded).toBeVisible();
  await expect(degraded).toContainText('does not publish command scopes');
  await oldPage.screenshot({ path: path.join(shotDir, 'agent-panel-unsupported.png') });
  record('older instance shows the named degradation, not a blank panel');
  catalogUnsupported = false;

  // 7. An instance that publishes the catalog but never judges the declared
  //    panel: the panel must stay closed rather than promise a boundary that
  //    instance would not enforce.
  catalogUnenforced = true;
  const unenforcedPage = await openPage(desktop, { agent: 'beta' });
  await unenforcedPage.locator('.attach-btn').first().click();
  await unenforcedPage.getByRole('menuitem', { name: 'Command panel', exact: true }).click();
  const unenforced = unenforcedPage.getByRole('dialog', { name: 'Agent commands' });
  await expect(unenforced).toBeVisible();
  await expect(unenforced).toContainText('does not check which panel a command came from');
  await expect(unenforced.locator('code', { hasText: '/reboot min' })).toHaveCount(0);
  await unenforcedPage.screenshot({ path: path.join(shotDir, 'agent-panel-unenforced.png') });
  record('an instance that does not enforce panel scope shows its own named degradation');
  catalogUnenforced = false;

  assert.deepEqual(errors, [], `no page errors expected, saw ${JSON.stringify(errors)}`);
  console.log('command panel browser check passed');
  for (const line of results) console.log(` - ${line}`);
  console.log(`screenshots: ${shotDir}`);
} finally {
  await browser?.close();
  await new Promise((resolve) => service.close(resolve));
}
