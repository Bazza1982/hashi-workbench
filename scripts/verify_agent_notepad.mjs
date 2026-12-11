import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { chromium, expect } from '@playwright/test';
import { AgentNotepadStore, createAgentNotepadRouter } from '../server/agent_notepad_store.js';
import { ChatDraftStore, createChatDraftRouter } from '../server/chat_draft_store.js';
import { ChatDraftAttachmentStore } from '../server/chat_draft_attachment_store.js';
import { createDraftScopeToken, fingerprintText } from '../shared/chat_draft_contract.js';
import { WorkbenchEventPublisher } from '../server/canvas/agent/event_publisher.js';
import { createWorkbenchEventRouter } from '../server/canvas/agent/event_routes.js';
import { AGENT_NOTEPAD_EVENT } from '../shared/agent_notepad_contract.js';

assert.ok(fs.existsSync('dist/index.html'), 'run npm run build before the Notepad browser check');
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-notepad-browser-'));
const events = new WorkbenchEventPublisher();
const notices = [];
const store = new AgentNotepadStore({ stateDir, onChange(metadata) {
  notices.push(events.publish({ type: AGENT_NOTEPAD_EVENT, ...metadata }));
} });
const app = express();
app.use('/api/chat/notepad', express.json(), createAgentNotepadRouter({ store }));
const attachmentStore = new ChatDraftAttachmentStore({ stateDir });
const draftStore = new ChatDraftStore({ stateDir, attachmentStore });
const draftScope = createDraftScopeToken({ connectionId: 'fixture', agentId: 'alpha',
  endpointFingerprint: fingerprintText('https://not-connected.invalid') });
const [existing] = attachmentStore.stageMany(draftScope, [{ originalname: 'existing.txt', buffer: Buffer.from('keep me') }]);
draftStore.sync({ schema_version: 1, scopes: [{ scope_token: draftScope, known_revision: 0, mutation: {
  base_revision: 0, client_mutation_id: 'fixture-seed', text: 'Existing draft', attachment_ids: [existing.attachment_id],
} }] });
app.use('/api/chat/drafts', express.json(), createChatDraftRouter({ store: draftStore, attachmentStore }));
app.use('/api/workbench/events', createWorkbenchEventRouter({ events, sessionToken: crypto.randomBytes(32).toString('hex') }));
const agents = ['Alpha', 'Beta'].map(name => ({
  id: name.toLowerCase(), name, display_name: name, engine: 'her-v3', online: true, is_active: true,
}));
const hashi = { mode: 'remote', active_connection: 'fixture', connections: [
  { id: 'fixture', display_name: 'Fixture', enabled: true, remote_url: 'https://not-connected.invalid' },
] };
app.use('/api', (req, res) => {
  let result = { ok: true };
  if (['/config', '/runtime-summary'].includes(req.path)) result = { agents, hashi };
  else if (req.path === '/system') result = { bridge: { online: true } };
  else if (req.path === '/sessions') result = { sessions: {} };
  else if (req.path === '/project-log/list') result = { projects: [] };
  else if (req.path === '/chat/unread-state/sync') result = { schema_version: 1, revision: 0, scopes: [] };
  else if (req.path.endsWith('/overview')) result = { overview: {} };
  else if (req.path.startsWith('/transcript/')) result = { ok: true, messages: [], offset: 0, history_complete: true };
  res.json(result);
});
app.use(express.static('dist'));
const service = await new Promise(resolve => {
  const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
});
const base = 'http://127.0.0.1:' + service.address().port;
const errors = [];
const writes = [];
// Every non-GET body used to be kept in memory for the assertions below, and
// the draft-sync bodies carry whole notes and base64 attachments. A sync storm
// would therefore grow this array without limit — the same shape as the host
// eating 57 GB during this very script on 2026-11-29. Keep the evidence the
// assertions need, but stop recording once the budget is spent and fail the
// run loudly: a silently truncated log would weaken the privacy check below.
const WRITE_LOG_BUDGET_BYTES = 32 * 1024 * 1024;
let writeLogBytes = 0;
let writeLogOverflow = null;
let browser;
try {
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block',
  });
  const first = await desktop.newPage();
  const second = await mobile.newPage();
  for (const page of [first, second]) {
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (request.method() === 'GET') return;
      const path = new URL(request.url()).pathname;
      const text = request.postData() || '';
      writeLogBytes += text.length;
      if (writeLogBytes > WRITE_LOG_BUDGET_BYTES) {
        writeLogOverflow = writeLogOverflow || path;
        return;
      }
      writes.push({ path, text });
    });
    await page.addInitScript(() => {
      localStorage.setItem('workbench-lang', 'en');
      localStorage.setItem('workbench-layout', 'telegram');
      localStorage.setItem('workbench-chat-active-v2:fixture', 'alpha');
    });
    await page.goto(base);
  }
  const notepad = page => page.getByRole('dialog', { name: 'Notepad' });
  const editor = page => notepad(page).getByRole('textbox', { name: 'Notepad' });
  const openMenu = async (page, id) => {
    await page.locator('.telegram-chat-item[data-agent-id="' + id + '"] .telegram-chat-more').click();
    await page.getByRole('menuitem', { name: 'Notepad', exact: true }).click();
    await expect(editor(page)).toBeEditable();
  };
  const close = async page => notepad(page).getByRole('button', { name: 'Close', exact: true }).click();

  await first.locator('.chat-insights-header').getByRole('button', { name: 'Notepad', exact: true }).click();
  await expect(editor(first)).toBeEditable();
  await openMenu(second, 'alpha');
  const bounds = await notepad(second).boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 391, 'mobile Notepad fits in the viewport');
  for (const page of [first, second]) {
    await notepad(page).getByRole('button', { name: 'Full screen' }).click();
    const full = await notepad(page).boundingBox();
    assert.ok(Math.abs(full.width - page.viewportSize().width) < 2);
    assert.ok(Math.abs(full.height - page.viewportSize().height) < 2);
    await notepad(page).getByRole('button', { name: 'Restore size' }).click();
    await expect(editor(page)).toBeEditable();
  }

  const savedText = 'Release checklist\n\nCheck login and reload.';
  await editor(first).fill(savedText);
  await expect(editor(second)).toHaveValue(savedText);
  await desktop.grantPermissions(['clipboard-read', 'clipboard-write']);
  await editor(first).evaluate(element => element.setSelectionRange(0, 7));
  await notepad(first).getByRole('button', { name: 'Copy', exact: true }).click();
  await expect.poll(() => first.evaluate(() => navigator.clipboard.readText())).toBe('Release');
  await editor(first).evaluate(element => element.setSelectionRange(0, 0));
  await notepad(first).getByRole('button', { name: 'Copy', exact: true }).click();
  assert.equal((await first.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n'), savedText);

  await notepad(first).getByRole('button', { name: 'New note', exact: false }).click();
  await editor(first).fill('Follow-ups\nReview the phone layout.');
  await notepad(second).getByRole('button', { name: 'Follow-ups', exact: true }).click();
  await expect(editor(second)).toHaveValue('Follow-ups\nReview the phone layout.');
  await notepad(first).getByRole('button', { name: 'Release checklist', exact: true }).click();
  await expect(editor(first)).toHaveValue(savedText);

  let releaseWrite;
  await first.route('**/api/chat/notepad/**', route => {
    if (route.request().method() === 'PUT' && !releaseWrite) {
      return new Promise(resolve => {
        releaseWrite = async () => { await route.continue(); resolve(); };
      });
    }
    return route.continue();
  });
  await editor(first).fill('Desktop retained draft');
  await expect.poll(() => Boolean(releaseWrite)).toBe(true);
  await notepad(second).getByRole('button', { name: 'Release checklist', exact: true }).click();
  await editor(second).fill('Phone revision');
  await expect(notepad(second).getByRole('status')).toHaveText('Saved to Workbench');
  await releaseWrite();
  await expect(notepad(first).getByRole('alert')).toContainText('A newer version was saved in another window or device');
  await expect(editor(first)).toHaveValue('Desktop retained draft');
  await notepad(first).getByRole('button', { name: 'Save my version', exact: true }).click();
  await expect(editor(second)).toHaveValue('Desktop retained draft');

  await close(second);
  await openMenu(second, 'beta');
  await expect(editor(second)).toHaveValue('');

  const markdown = [
    '| Role | Lane | Workbench | Port | Mode |',
    '| --- | --- | --- | --- | --- |',
    '| Release | Review | Main | 5176 | Remote |',
    '',
    '**Remember**',
    '',
    '- Verify the new build',
  ].join('\n');
  await notepad(first).getByRole('button', { name: 'New note', exact: false }).click();
  await editor(first).fill(markdown);
  await notepad(first).getByRole('button', { name: 'Done', exact: true }).click();
  const formatted = notepad(first).locator('.agent-notepad-markdown');
  await expect(formatted.getByRole('cell', { name: 'Release', exact: true })).toBeVisible();
  await expect(formatted.locator('strong')).toHaveText('Remember');
  await expect(formatted.getByRole('listitem')).toHaveText('Verify the new build');
  await notepad(first).getByRole('button', { name: 'Copy', exact: true }).click();
  assert.equal((await first.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n'), markdown);
  await formatted.getByRole('cell', { name: 'Release', exact: true }).evaluate(cell => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  });
  await notepad(first).getByRole('button', { name: 'Copy', exact: true }).click();
  await expect.poll(() => first.evaluate(() => navigator.clipboard.readText())).toBe('Release');
  await notepad(first).getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(editor(first)).toHaveValue(markdown);
  await notepad(first).getByRole('button', { name: 'Done', exact: true }).click();

  await close(second);
  await second.locator('.telegram-chat-item[data-agent-id="alpha"] .telegram-chat-more').click();
  await second.getByRole('menuitem', { name: 'Notepad', exact: true }).click();
  await notepad(second).getByRole('button', { name: '| Role | Lane | Workbench | Port | Mode |', exact: true }).click();
  const mobileTable = notepad(second).locator('.agent-notepad-table');
  await expect(mobileTable).toBeVisible();
  assert.ok(await mobileTable.evaluate(node => node.scrollWidth > node.clientWidth), 'wide table scrolls within the phone dialog');

  await notepad(first).getByRole('button', { name: 'New note', exact: false }).click();
  await editor(first).evaluate(async input => {
    const canvas = document.createElement('canvas');
    canvas.width = 120;
    canvas.height = 60;
    const bytes = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'screenshot.png', { type: 'image/png' }));
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  });
  const thumbnail = page => notepad(page).getByRole('button', { name: 'Open image' });
  await notepad(second).getByRole('button', { name: 'Image', exact: true }).click();
  await expect(thumbnail(second)).toBeVisible();
  await thumbnail(first).click();
  const large = notepad(first).locator('.agent-notepad-image-scroll img');
  await expect.poll(() => large.evaluate(img => img.naturalWidth)).toBe(120);
  const original = await large.boundingBox();
  await notepad(first).getByRole('button', { name: 'Zoom in' }).click();
  const zoomed = await large.boundingBox();
  assert.ok(zoomed.width > original.width);
  assert.ok(Math.abs(zoomed.width / zoomed.height - 2) < 0.02);
  await notepad(first).getByRole('button', { name: 'Zoom out' }).click();
  await close(first);
  await notepad(first).getByRole('button', { name: 'Edit', exact: true }).click();
  await editor(first).press('Home');
  await editor(first).evaluate(input => input.setSelectionRange(0, 0));
  await editor(first).pressSequentially('Image handoff');
  await notepad(first).getByRole('button', { name: 'Add to draft', exact: true }).click();
  await expect(notepad(first)).toHaveCount(0);
  await expect.poll(() => draftStore.sync({ schema_version: 1, scopes: [{ scope_token: draftScope, known_revision: 0 }] })
    .scopes[0].text?.trim()).toBe('Existing draft\n\nImage handoff');
  await expect(first.locator('.composer-field textarea:visible')).toHaveValue(/^Existing draft\n\nImage handoff\s*$/u);
  const sentDraft = draftStore.sync({ schema_version: 1, scopes: [{ scope_token: draftScope, known_revision: 0 }] }).scopes[0];
  assert.equal(sentDraft.attachments.length, 2);
  assert.ok(sentDraft.attachments.some(item => item.attachment_id === existing.attachment_id));
  assert.ok(sentDraft.attachments.some(item => item.media_type === 'image/png'));
  assert.ok(!writes.some(({ path }) => path === '/api/chat'));
  await first.locator('.chat-insights-header').getByRole('button', { name: 'Notepad (4)', exact: true }).click();
  await notepad(first).getByRole('button', { name: 'Image handoff', exact: true }).click();
  let resumeImage;
  const holdImage = route => {
    if (resumeImage || route.request().resourceType() !== 'fetch') return route.continue();
    return new Promise(resolve => { resumeImage = () => { resolve(); return route.continue(); }; });
  };
  const imageRoute = '**/api/chat/notepad/*/images/*';
  await first.route(imageRoute, holdImage);
  const stageCount = () => writes.filter(({ path }) => path === '/api/chat/drafts/attachments').length;
  const beforeClose = stageCount();
  await notepad(first).getByRole('button', { name: 'Add to draft', exact: true }).click();
  await expect.poll(() => Boolean(resumeImage)).toBe(true);
  await close(first);
  await expect(notepad(first)).toHaveCount(0);
  await first.locator('.chat-insights-header').getByRole('button', { name: 'Notepad (4)', exact: true }).click();
  const imageDelivered = first.waitForResponse(response => response.request().resourceType() === 'fetch'
    && response.url().includes('/images/'));
  await resumeImage();
  await imageDelivered;
  await first.unroute(imageRoute, holdImage);
  await expect(notepad(first)).toBeVisible();
  assert.equal(stageCount(), beforeClose);
  assert.equal(draftStore.sync({ schema_version: 1, scopes: [{ scope_token: draftScope, known_revision: 0 }] })
    .scopes[0].text, sentDraft.text);

  await notepad(first).getByRole('button', { name: 'Image handoff', exact: true }).click();
  let finishSync;
  const syncRoute = '**/api/chat/drafts/sync';
  const holdSync = async route => {
    const scopes = route.request().postDataJSON()?.scopes || [];
    if (finishSync || !scopes.some(({ mutation }) => mutation?.text?.match(/Image handoff[\s\S]*Image handoff/u))) {
      return route.continue();
    }
    const response = await route.fetch();
    return new Promise(resolve => { finishSync = async () => { await route.fulfill({ response }); resolve(); }; });
  };
  await first.route(syncRoute, holdSync);
  await notepad(first).getByRole('button', { name: 'Add to draft', exact: true }).click();
  await expect.poll(() => Boolean(finishSync)).toBe(true);
  const committed = draftStore.sync({ schema_version: 1, scopes: [{ scope_token: draftScope, known_revision: 0 }] }).scopes[0];
  assert.equal(committed.attachments.length, 3);
  await close(first);
  await first.locator('.telegram-chat-item[data-agent-id="beta"] .telegram-chat-select').click();
  await expect(first.locator('.chat-insights-header')).toContainText('Beta');
  const syncDelivered = first.waitForResponse(response => response.url().endsWith('/api/chat/drafts/sync')
    && response.request().postDataJSON()?.scopes?.some(({ mutation }) => mutation?.text === committed.text));
  await finishSync();
  await syncDelivered;
  await first.unroute(syncRoute, holdSync);
  await expect(first.locator('.chat-insights-header')).toContainText('Beta');
  assert.equal(draftStore.sync({ schema_version: 1, scopes: [{ scope_token: draftScope, known_revision: 0 }] })
    .scopes[0].text, committed.text);

  await first.locator('.telegram-chat-item[data-agent-id="alpha"] .telegram-chat-select').click();
  await first.locator('.chat-insights-header').getByRole('button', { name: 'Notepad (4)' }).click();
  await notepad(first).getByRole('button', { name: 'Image handoff', exact: true }).click();
  await thumbnail(first).click();
  await notepad(first).getByRole('button', { name: 'Remove image' }).click();
  await expect(thumbnail(second)).toHaveCount(0);
  await notepad(second).getByRole('button', { name: '| Role | Lane | Workbench | Port | Mode |', exact: true }).click();
  await expect(mobileTable).toBeVisible();
  // Deleting a note is one click: no confirmation dialog may interrupt it.
  let confirmations = 0;
  const countDialog = dialog => { confirmations += 1; void dialog.dismiss(); };
  first.on('dialog', countDialog);
  await notepad(first).getByRole('button', { name: 'Delete note', exact: true }).click();
  assert.equal(confirmations, 0, 'deleting a note never asks for confirmation');
  first.off('dialog', countDialog);
  await close(first);
  await expect(first.locator('.chat-insights-header').getByRole('button', { name: 'Notepad (3)', exact: true })).toBeVisible();

  await first.locator('.chat-insights-header').getByRole('button', { name: 'Notepad (3)', exact: true }).click();
  const handedOff = (await notepad(first).locator('.agent-notepad-tabs button').first().textContent()).trim();
  await notepad(first).getByRole('button', { name: 'Add to draft and delete', exact: true }).click();
  await expect(notepad(first)).toHaveCount(0);
  await expect(first.locator('.chat-insights-header').getByRole('button', { name: 'Notepad (2)', exact: true }))
    .toBeVisible();
  await expect.poll(() => first.locator('.composer-field textarea:visible').inputValue()
    .then(value => value.includes(handedOff))).toBe(true);
  await first.locator('.chat-insights-header').getByRole('button', { name: 'Notepad (2)', exact: true }).click();
  await expect(notepad(first).locator('.agent-notepad-tabs button')).toHaveCount(2);
  const remainingTabs = (await notepad(first).locator('.agent-notepad-tabs button').allTextContents())
    .map(title => title.trim());
  assert.equal(remainingTabs.length, 2);
  assert.ok(!remainingTabs.includes(handedOff), 'the handed-off note is gone from the stored notepad');
  await close(first);

  // A note can be handed to another Agent of this same instance.
  await first.locator('.chat-insights-header').getByRole('button', { name: 'Notepad (2)', exact: true }).click();
  await notepad(first).getByRole('button', { name: 'New note', exact: false }).click();
  await editor(first).fill('Transfer check\nHand this to Beta.');
  await expect(first.locator('.chat-insights-header').getByRole('button', { name: 'Notepad (3)', exact: true })).toBeVisible();
  await notepad(first).getByRole('button', { name: 'Move note', exact: true }).click();
  await notepad(first).locator('.agent-notepad-transfer-list')
    .getByRole('button', { name: 'Beta', exact: true }).click();
  await expect(notepad(first).locator('.agent-notepad-tabs button', { hasText: 'Transfer check' })).toHaveCount(0);
  await close(first);
  await expect(first.locator('.chat-insights-header').getByRole('button', { name: 'Notepad (2)', exact: true })).toBeVisible();
  await openMenu(first, 'beta');
  const movedNote = notepad(first).getByRole('button', { name: 'Transfer check', exact: true });
  await expect(movedNote).toHaveCount(1);
  await movedNote.click();
  await expect(editor(first)).toHaveValue(/^Transfer check\nHand this to Beta\.$/u);
  await close(first);

  // Fail before the privacy assertions rather than judge them on a truncated log.
  assert.equal(writeLogOverflow, null,
    `the run wrote more request bodies than ${WRITE_LOG_BUDGET_BYTES} bytes can hold; `
    + `first dropped: ${writeLogOverflow}`);

  const noteText = /Release checklist|Follow-ups|Desktop retained draft|Phone revision/u;
  assert.ok(writes.some(({ path, text }) => path.startsWith('/api/chat/notepad/') && noteText.test(text)));
  assert.ok(writes.every(({ path, text }) => path.startsWith('/api/chat/notepad/')
    || path.startsWith('/api/chat/drafts') || !noteText.test(text)), 'note text only travels to the notepad and the chat draft');
  assert.ok(notices.every(event => event.surface_id && !noteText.test(JSON.stringify(event))));
  assert.deepEqual(errors, []);
  console.log('Notepad browser check passed: full screen, draft handoff and cancellation after close/reopen.');

} finally {
  await browser?.close();
  service.closeAllConnections();
  await new Promise(resolve => service.close(resolve));
  fs.rmSync(stateDir, { recursive: true, force: true });
}
