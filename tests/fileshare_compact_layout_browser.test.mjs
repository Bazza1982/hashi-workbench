import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {fileURLToPath} from 'node:url';
import express from 'express';
import {build} from 'esbuild';
import {chromium} from '@playwright/test';
import {library, imageCount} from './fixtures/fileshareCompactData.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.resolve(repo, '..');
const shot = (name) => path.join(shots, name);

const table = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n += 1) { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = (buf) => { let c = ~0; for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (~c) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(typed)); return Buffer.concat([len, typed, crc]); };
const png = (() => { const w = 96, h = 60; const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; const raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y += 1) { const off = y * (w * 3 + 1); raw[off] = 0; for (let x = 0; x < w; x += 1) { const p = off + 1 + x * 3; raw[p] = 40 + Math.floor(150 * x / w); raw[p + 1] = 90 + Math.floor(110 * y / h); raw[p + 2] = 170; } } return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]); })();

let server, browser, base;

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-compact-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html data-theme="teams" class="theme-teams"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/tokens.generated.css"><link rel="stylesheet" href="/components.generated.css"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/file-library.css"><link rel="stylesheet" href="/fileshare.css"><link rel="stylesheet" href="/harness.css"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
  await build({entryPoints: [path.join(repo, 'tests/fixtures/fileshareCompact.jsx')], bundle: true, outfile: path.join(dir, 'bundle.js'), format: 'iife', jsx: 'automatic', loader: {'.js': 'jsx', '.jsx': 'jsx'}, define: {'process.env.NODE_ENV': '"production"'}, logLevel: 'silent'});
  for (const name of ['file-library.css', 'fileshare.css']) fs.copyFileSync(path.join(repo, 'src/features/fileshare', name), path.join(dir, name));
  for (const name of ['tokens.generated.css', 'components.generated.css']) fs.copyFileSync(path.join(repo, 'src/design-system', name), path.join(dir, name));
  fs.copyFileSync(path.join(repo, 'src/styles.css'), path.join(dir, 'styles.css'));
  fs.mkdirSync(path.join(dir, 'features', 'live-call'), {recursive: true});
  fs.copyFileSync(path.join(repo, 'src/features/live-call/liveCall.css'), path.join(dir, 'features', 'live-call', 'liveCall.css'));
  fs.writeFileSync(path.join(dir, 'harness.css'), 'html,body{margin:0;overflow:auto}#root{min-height:100vh}');
  const app = express();
  app.use(express.static(dir));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({args: ['--no-sandbox']});
});

after(async () => { await browser?.close(); await new Promise((resolve) => server?.close(resolve)); });

async function open(viewport, query = '', ready = '.file-library-files') {
  const page = await browser.newPage({viewport});
  await page.route('**/api/fileshare/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/thumbnail')) return route.fulfill({status: 200, contentType: 'image/png', body: png});
    if (url.includes('/content')) return route.fulfill({status: 500, body: 'unavailable'});
    if (url.includes('/library/status')) return route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({ok: true, settings: {}})});
    if (url.includes('/library')) return route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify(library)});
    return route.fulfill({status: 200, contentType: 'application/json', body: '{"ok":true}'});
  });
  await page.goto(base + '/?lang=en' + query);
  await page.locator(ready).first().waitFor();
  return page;
}

const rows = (page) => page.locator('.file-library-files.is-list .fileshare-file');

test('the default library is a compact list with thumbnails, filenames and an unobstructed menu', async () => {
  const page = await open({width: 1440, height: 900});
  assert.equal(await page.locator('.file-library-files.is-list').count(), 1, 'the list layout is the default');
  assert.equal(await rows(page).count(), library.files.length);
  const boxes = await rows(page).evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
  assert.ok(boxes.every((height) => height <= 56 && height >= 40), 'every list row stays between 40 and 56 pixels: ' + boxes.join(','));
  const visible = await rows(page).evaluateAll((nodes) => nodes.filter((node) => node.getBoundingClientRect().top < innerHeight).length);
  assert.ok(visible >= 10, 'a single screen shows ten rows or more, got ' + visible);
  const thumbs = await page.locator('.file-library-files.is-list .fileshare-file-thumb').evaluateAll((nodes) => nodes.map((node) => [node.getBoundingClientRect().width, getComputedStyle(node).objectFit, node.naturalWidth]));
  assert.equal(thumbs.length, imageCount, 'only image rows carry a thumbnail');
  assert.ok(thumbs.every(([width, fit, natural]) => width <= 40 && fit === 'cover' && natural > 0), JSON.stringify(thumbs));
  const name = rows(page).nth(0).locator('strong');
  assert.equal(await name.getAttribute('title'), library.files[0].name, 'the full name is available on hover');
  const nameBox = await name.boundingBox();
  const menuBox = await rows(page).nth(0).locator('.fileshare-file-heading button').last().boundingBox();
  const rowBox = await rows(page).nth(0).boundingBox();
  assert.ok(menuBox.width >= 20 && menuBox.height >= 18, 'the menu button keeps a real hit area');
  assert.ok(menuBox.x >= nameBox.x + nameBox.width - 1, 'the menu sits clear of the filename');
  assert.ok(menuBox.x + menuBox.width <= rowBox.x + rowBox.width + 1, 'the menu stays inside its row');
  const body = await page.locator('body').innerText();
  for (const noise of ['Unindexed', 'Waiting to be indexed', 'Save view', 'Collection settings']) assert.ok(!body.includes(noise), 'noise is gone: ' + noise);
  assert.equal(await page.locator('.file-library-storage').count(), 0, 'storage progress bar is not rendered');
  assert.equal(await page.locator('.file-library-device-size').count(), 0, 'device-copy size line is not rendered');
  const allFiles = page.locator('.file-library-nav-item').filter({hasText: 'All files'});
  const badge = await allFiles.first().innerText();
  assert.ok(badge.includes('12'), 'the sidebar shows the same count as the page: ' + badge);
  assert.ok(!badge.includes('2472'), 'the stale library_total no longer leaks into the sidebar: ' + badge);
  await page.screenshot({path: shot('_fileshare_desktop_list.png')});
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth <= 0), true, 'no horizontal overflow');
  await page.close();
});

test('the grid view shows real image thumbnails and compact badges for other files', async () => {
  const page = await open({width: 1440, height: 900});
  await page.getByRole('button', {name: 'Grid', exact: true}).click();
  await page.locator('.file-library-files.is-grid').waitFor();
  const thumbs = await page.locator('.file-library-files.is-grid .fileshare-file-thumb').evaluateAll((nodes) => nodes.map((node) => [node.getBoundingClientRect().width, getComputedStyle(node).objectFit, node.naturalWidth]));
  assert.equal(thumbs.length, imageCount, 'every image card carries a real thumbnail');
  assert.ok(thumbs.every(([width, fit, natural]) => width > 60 && fit === 'cover' && natural > 0), JSON.stringify(thumbs));
  const tall = await page.locator('.file-library-files.is-grid .fileshare-file-icon').evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
  assert.ok(tall.every((height) => height <= 32), 'non-image cards use a compact badge, not a placeholder box: ' + tall.join(','));
  await page.screenshot({path: shot('_fileshare_desktop_grid.png')});
  await page.close();
});

test('a phone keeps the list readable without sideways scrolling', async () => {
  const page = await open({width: 390, height: 844});
  const heights = await rows(page).evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
  assert.ok(heights.every((height) => height <= 72), 'phone rows stay compact: ' + heights.join(','));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth <= 0), true, 'no horizontal overflow');
  await page.screenshot({path: shot('_fileshare_mobile.png')});
  await page.close();
});

test('an unplayable recording collapses to a short notice with a download instead of a broken bar', async () => {
  const page = await open({width: 1200, height: 800}, '&mode=player', '.file-library-player');
  const notice = page.locator('.file-library-player-notice');
  await notice.waitFor({timeout: 15000});
  assert.equal(await notice.locator('a[download]').count(), 0, 'the notice offers no bare link to navigate to');
  const download = notice.locator('[data-testid="file-library-player-download"]');
  assert.equal(await download.count(), 1, 'the download stays reachable');
  const audio = await page.locator('.file-library-player audio').evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
  assert.ok(audio.every((height) => height === 0), 'the dead player is collapsed: ' + audio.join(','));
  const player = await page.locator('.file-library-player').boundingBox();
  assert.ok(player.height <= 90, 'the failed player is compact, got ' + player.height);
  // The same guard as the rows: fetch first, report in place, never navigate an installed window to JSON.
  await page.route('**/content**', (route) => route.fulfill({ status: 409, contentType: 'application/json',
    body: JSON.stringify({ ok: false, error_code: 'fileshare_source_conflict', error: 'changed' }) }));
  const before = page.url();
  await download.click();
  const refusal = page.locator('[data-testid="file-library-player-download-error"]');
  await refusal.waitFor({ timeout: 10000 });
  assert.equal(page.url(), before, 'a refused download never navigates the player away');
  // Either the origin refused with a message or the entry has no content URL at all: both stay in place.
  assert.match(await refusal.innerText(), /changed|download_failed/);
  await page.close();
});

test('list columns never collide and the phone keeps a readable file name', async () => {
  const probe = () => {
    const rect = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; };
    const hits = (a, b) => !(a.r <= b.l + 0.5 || b.r <= a.l + 0.5 || a.b <= b.t + 0.5 || b.b <= a.t + 0.5);
    const rows = Array.from(document.querySelectorAll('.fileshare-file'));
    const problems = [];
    rows.forEach((row, index) => {
      const nameEl = row.querySelector('.fileshare-preview-button strong');
      const cells = ['.file-library-file-source', '.file-library-file-size', 'time', 'a[download]', '.fileshare-file-heading']
        .map((sel) => row.querySelector(sel)).filter(Boolean).map(rect);
      const name = nameEl ? rect(nameEl) : null;
      const boxes = name ? cells.concat([name]) : cells;
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          if (hits(boxes[i], boxes[j])) problems.push('row ' + index + ': two columns overlap');
        }
      }
      if (name) {
        if (name.r > row.getBoundingClientRect().right + 1) problems.push('row ' + index + ': the name leaves the row');
        if (nameEl.scrollWidth > nameEl.clientWidth + 1 && getComputedStyle(nameEl).webkitLineClamp === 'none' && getComputedStyle(nameEl).whiteSpace === 'nowrap') problems.push('row ' + index + ': the name is cut without a tooltip');
      }
    });
    return { problems: problems.slice(0, 6), rows: rows.length, docWidth: document.documentElement.scrollWidth, viewWidth: window.innerWidth };
  };
  const desktop = await open({ width: 1440, height: 900 });
  const wide = await desktop.evaluate(probe);
  assert.equal(wide.problems.length, 0, 'desktop list columns must not collide: ' + wide.problems.join(' | '));
  assert.ok(wide.docWidth <= wide.viewWidth + 1, 'desktop must not scroll sideways');
  await desktop.close();

  const phone = await open({ width: 390, height: 844 });
  const small = await phone.evaluate(probe);
  assert.equal(small.problems.length, 0, 'phone list columns must not collide: ' + small.problems.join(' | '));
  assert.ok(small.docWidth <= small.viewWidth + 1, 'phone must not scroll sideways');
  const nameBox = await phone.evaluate(() => {
    const el = document.querySelector('.fileshare-file .fileshare-preview-button strong');
    const b = el.getBoundingClientRect();
    return { w: b.width, h: b.height, text: el.textContent.trim(), fs: parseFloat(getComputedStyle(el).fontSize) };
  });
  assert.ok(nameBox.text.length > 0 && nameBox.w > 60 && nameBox.h >= nameBox.fs, 'the phone must show a readable file name, got ' + JSON.stringify(nameBox));
  await phone.close();

  const grid = await open({ width: 1440, height: 900 });
  await grid.locator('[aria-label], button').first().waitFor();
  await grid.locator('.file-library-layout-toggle button').first().click();
  await grid.locator('.file-library-files.is-grid').waitFor();
  const gridProblems = await grid.evaluate(() => {
    const rect = (el) => el.getBoundingClientRect();
    const hits = (a, b) => !(a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5);
    const out = [];
    Array.from(document.querySelectorAll('.file-library-files.is-grid .fileshare-file')).forEach((card, index) => {
      const head = card.querySelector('.fileshare-file-heading');
      const title = card.querySelector('.fileshare-preview-button strong');
      const icon = card.querySelector('.fileshare-file-icon');
      if (head && title && hits(rect(head), rect(title))) out.push('card ' + index + ': actions cover the title');
      if (head && icon && hits(rect(head), rect(icon))) out.push('card ' + index + ': actions cover the icon');
    });
    return out.slice(0, 6);
  });
  assert.equal(gridProblems.length, 0, 'grid actions must sit in their own row: ' + gridProblems.join(' | '));
  const gridMode = await grid.evaluate(() => Boolean(document.querySelector('.file-library-files.is-grid')));
  assert.ok(gridMode, 'the grid view must really be on before checking card headers');
  await grid.close();
});

test('every row carries exactly one visual and the fixture loads the real design system', async () => {
  const page = await open({ width: 1440, height: 900 });
  const audit = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.fileshare-file'));
    const marks = rows.map((row) => {
      const icon = row.querySelector('.fileshare-file-icon');
      const thumb = row.querySelector('.fileshare-file-thumb');
      const visibleIcon = icon && !icon.hidden && getComputedStyle(icon).display !== 'none' ? 1 : 0;
      return visibleIcon + (thumb ? 1 : 0);
    });
    const token = getComputedStyle(document.documentElement).getPropertyValue('--ui-surface-app').trim();
    const bodyBg = getComputedStyle(document.body).backgroundColor;
    return { marks, token, bodyBg, sheets: document.styleSheets.length, themed: document.documentElement.classList.contains('theme-teams') };
  });
  assert.ok(audit.marks.every((count) => count === 1), 'each row shows exactly one icon or thumbnail, got ' + audit.marks.join(','));
  assert.ok(audit.sheets >= 5, 'the page must load the real design system sheets, got ' + audit.sheets);
  assert.ok(audit.token.length > 0 && audit.token !== 'initial', 'design tokens must resolve, got ' + audit.token);
  assert.notEqual(audit.bodyBg, 'rgba(0, 0, 0, 0)', 'the page must be themed, not bare HTML');
  assert.ok(audit.themed, 'the theme class must be applied');
  await page.close();
});

test('the size cell never repeats the source label', async () => {
  const page = await open({width: 1440, height: 900});
  const offenders = await rows(page).evaluateAll((nodes) => nodes.map((row, index) => {
    const source = row.querySelector('.file-library-file-source');
    const size = row.querySelector('.file-library-file-size');
    if (!source || !size) return 'row ' + index + ': a source or size cell is missing';
    const label = (source.textContent || '').trim().toLowerCase();
    const shown = (size.textContent || '').trim().toLowerCase();
    return label && shown.includes(label) ? 'row ' + index + ': the size cell repeats the source' : null;
  }).filter((value) => value !== null));
  assert.deepEqual(offenders, [], 'the size cell must not repeat the source: ' + offenders.join('; '));
});

test('a grid card reads chrome, picture, name, facts, then download', async () => {
  const page = await open({width: 1440, height: 900});
  await page.getByRole('button', {name: 'Grid', exact: true}).click();
  await page.locator('.file-library-files.is-grid').waitFor();
  const report = await page.evaluate(() => {
    const box = (node) => (node ? node.getBoundingClientRect() : null);
    const cards = Array.from(document.querySelectorAll('.file-library-files.is-grid .fileshare-file'));
    return cards.map((card, index) => {
      const problems = [];
      const heading = box(card.querySelector('.fileshare-file-heading'));
      const preview = box(card.querySelector('.fileshare-preview-button'));
      const meta = box(card.querySelector('.file-library-file-meta'));
      const download = box(card.querySelector('a[download]'));
      if (!heading || !preview || !meta) problems.push('card ' + index + ': a region is missing');
      else {
        if (heading.top > preview.top + 0.5) problems.push('card ' + index + ': the picture starts above the chrome');
        if (preview.top > meta.top + 0.5) problems.push('card ' + index + ': the name starts below the facts');
        if (download && meta.bottom > download.top + 0.5) problems.push('card ' + index + ': the download sits above the facts');
      }
      const thumb = card.querySelector('.fileshare-file-thumb');
      const icon = card.querySelector('.fileshare-file-icon');
      if (thumb && icon && getComputedStyle(icon).display !== 'none') problems.push('card ' + index + ': a badge is drawn on top of a real thumbnail');
      return problems;
    }).flat();
  });
  assert.deepEqual(report, [], 'grid cards must read chrome, picture, name, facts, then download: ' + report.join('; '));
  await page.screenshot({path: shot('_fileshare_desktop_grid.png')});
});

test('a refused download is reported in place instead of navigating to the refusal', async () => {
  const page = await open({ width: 1440, height: 900 });
  const before = page.url();
  let navigated = false;
  page.on('framenavigated', frame => { if (frame === page.mainFrame() && frame.url() !== before) navigated = true; });
  const requested = page.waitForRequest(r => r.url().includes('/content?download=1'), { timeout: 5000 });
  await page.getByRole('link', { name: 'Download', exact: true }).first().click();
  await requested;
  const error = page.locator('[data-testid="fileshare-operation-error"]');
  let shown = false;
  try { await error.waitFor({ timeout: 5000 }); shown = true; } catch { shown = false; }
  if (!shown) console.error('DOWNLOAD GUARD STATE: ' + (await page.locator('body').innerText()).slice(-1200));
  assert.ok(shown, 'the refusal is reported in place');
  assert.equal(navigated, false, 'the page must not navigate to the refusal');
  assert.equal(page.url(), before);
  assert.match((await error.textContent()) || '', /download could not start/i);
  await page.close();
});

const detailsRow = async (page, name) => {
  await page.getByRole('button', {name: 'File actions: ' + name, exact: true}).click();
  await page.getByRole('button', {name: 'Details', exact: true}).click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  return dialog;
};

test('details is a short read-only card that names the sender, never an editor', async () => {
  const page = await open({width: 1440, height: 900});
  const dialog = await detailsRow(page, 'voice-note-from-shenzhen-branch.mp3');
  assert.equal(await dialog.locator('input, select, textarea').count(), 0, 'details offers no editable field');
  assert.equal(await dialog.getByRole('button', {name: 'Save', exact: true}).count(), 0, 'details has nothing to save');
  const source = await dialog.locator('.file-library-detail-source').innerText();
  assert.match(source, /From Angie/, 'source names the agent that sent the file: ' + source);
  assert.ok(!/Manual upload/.test(source), 'an agent file is never labelled a manual upload: ' + source);
  const sourceRow = dialog.locator('.file-library-detail-source');
  const arrival = sourceRow.locator('time');
  assert.equal(await arrival.count(), 1, 'an agent file says when it arrived');
  const openOriginal = sourceRow.getByRole('button', {name: 'Open original message', exact: true});
  assert.equal(await openOriginal.count(), 1, 'the same row opens the original message');
  const rowBox = await sourceRow.boundingBox();
  const arrivalBox = await arrival.boundingBox();
  const openBox = await openOriginal.boundingBox();
  const mid = (box) => box.y + box.height / 2;
  assert.ok(arrivalBox.y >= rowBox.y - 1 && arrivalBox.y + arrivalBox.height <= rowBox.y + rowBox.height + 1, 'the arrival time stays inside the source row');
  assert.ok(openBox.y >= rowBox.y - 1 && openBox.y + openBox.height <= rowBox.y + rowBox.height + 1, 'the original-message button stays inside the source row even when it wraps');
  assert.ok(rowBox.height <= 96, 'the source row never grows past two compact lines: ' + rowBox.height);
  const deskSender = sourceRow.locator('span').first();
  assert.equal((await deskSender.innerText()).trim(), 'From Angie', 'the desktop spells the sender out instead of clipping it');
  assert.notEqual(await deskSender.evaluate((n) => getComputedStyle(n).textOverflow), 'ellipsis', 'the desktop never marks the sender for truncation');
  const deskSenderFits = await deskSender.evaluate((n) => [n.scrollWidth, n.clientWidth, n.getBoundingClientRect().width]);
  assert.ok(deskSenderFits[0] <= deskSenderFits[1] + 1, 'the desktop sender is laid out in full instead of being clipped: ' + deskSenderFits.join('/'));
  assert.equal(await dialog.locator('.fileshare-dialog-actions').count(), 0, 'the header close is the only close in this card');
  const box = await dialog.boundingBox();
  assert.ok(box.height <= 450, 'the card follows its content instead of filling the screen: ' + box.height);
  await page.screenshot({path: shot('_fileshare_details_desktop.png')});
  await page.keyboard.press('Escape');
  await dialog.waitFor({state: 'detached'});
  await page.getByRole('button', {name: 'warehouse-photo-0815.jpg', exact: true}).click();
  const pane = page.locator('.file-library-preview-pane');
  await pane.waitFor();
  await pane.getByRole('button', {name: 'Details', exact: true}).click();
  const fromPane = page.getByRole('dialog');
  await fromPane.waitFor();
  const paneBox = await fromPane.boundingBox();
  assert.ok(paneBox.height <= 450, 'the preview pane opens the same short card: ' + paneBox.height);
  await fromPane.getByRole('button', {name: 'Close', exact: true}).first().click();
  await fromPane.waitFor({state: 'detached'});
  await page.close();
});

test('on a phone the details sheet stays in the lower half and closes by button, Escape or backdrop', async () => {
  const page = await open({width: 390, height: 844});
  const dialog = await detailsRow(page, 'voice-note-from-shenzhen-branch.mp3');
  const box = await dialog.boundingBox();
  assert.ok(box.height <= 423, 'the sheet never covers more than half the screen: ' + box.height);
  assert.ok(box.y + box.height >= 843, 'the sheet sits on the bottom edge: ' + box.y + '+' + box.height);
  assert.ok(Math.abs(box.width - 390) <= 1, 'the sheet spans the viewport width: ' + box.width);
  const phoneSource = dialog.locator('.file-library-detail-source');
  const phoneArrival = phoneSource.locator('time');
  const phoneOpen = phoneSource.getByRole('button', {name: 'Open original message', exact: true});
  assert.equal(await phoneArrival.count(), 1, 'the phone still shows when the file arrived');
  assert.equal(await phoneOpen.count(), 1, 'the phone still offers the original message');
  const phoneRow = await phoneSource.boundingBox();
  const phoneArrivalBox = await phoneArrival.boundingBox();
  const phoneOpenBox = await phoneOpen.boundingBox();
  const phoneMid = (box) => box.y + box.height / 2;
  const phoneSender = phoneSource.locator('span').first();
  assert.equal((await phoneSender.innerText()).trim(), 'From Angie', 'the phone spells the sender out instead of showing a clipped From');
  assert.notEqual(await phoneSender.evaluate((n) => getComputedStyle(n).textOverflow), 'ellipsis', 'the phone never clips the sender with an ellipsis');
  const phoneSenderFits = await phoneSender.evaluate((n) => [n.scrollWidth, n.clientWidth]);
  assert.ok(phoneSenderFits[0] <= phoneSenderFits[1] + 1, 'the phone lays the sender out in full instead of clipping it: ' + phoneSenderFits.join('/'));
  const phoneSenderBox = await phoneSender.boundingBox();
  assert.ok(phoneSenderBox.width >= 60, 'the sender keeps the room it needs: ' + phoneSenderBox.width);
  assert.ok(phoneArrivalBox.y >= phoneRow.y - 1 && phoneArrivalBox.y + phoneArrivalBox.height <= phoneRow.y + phoneRow.height + 1, 'the arrival time stays inside the row');
  assert.ok(phoneOpenBox.y >= phoneRow.y - 1 && phoneOpenBox.y + phoneOpenBox.height <= phoneRow.y + phoneRow.height + 1, 'a wrapped button still sits inside the row');
  assert.ok(phoneRow.height <= 96, 'the phone row grows by at most one wrapped line: ' + phoneRow.height);
  assert.ok(phoneOpenBox.x + phoneOpenBox.width <= phoneRow.x + phoneRow.width + 1, 'the button never spills out of the row');
  assert.equal(await dialog.locator('.fileshare-dialog-actions').count(), 0, 'no duplicate footer close on a phone');
  await page.screenshot({path: shot('_fileshare_details_mobile.png')});
  await dialog.getByRole('button', {name: 'Close', exact: true}).first().click();
  await dialog.waitFor({state: 'detached'});
  const again = await detailsRow(page, 'voice-note-from-shenzhen-branch.mp3');
  await page.mouse.click(195, 20);
  await again.waitFor({state: 'detached'});
  const third = await detailsRow(page, 'voice-note-from-shenzhen-branch.mp3');
  await page.keyboard.press('Escape');
  await third.waitFor({state: 'detached'});
  await page.close();
});
