import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';

// The unified composer: one collapse, one full-screen toggle on both ends.
const here = fileURLToPath(new URL('.', import.meta.url));
const shotDir = process.env.COMPOSER_SHOT_DIR || os.tmpdir();
const previewPath = path.join(shotDir, '_composer_');

const bundled = await build({
  entryPoints: [here + 'fixtures/iphoneComposerZeroChurn.jsx'],
  bundle: true,
  write: false,
  outdir: 'bundle',
  format: 'esm',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  loader: { '.css': 'css' },
});
const js = bundled.outputFiles.find(file => file.path.endsWith('.js')).contents;
const css = bundled.outputFiles.find(file => file.path.endsWith('.css'))?.contents ?? '';

const server = http.createServer((req, res) => {
  if (req.url === '/bundle.js') {
    res.setHeader('Content-Type', 'text/javascript');
    res.end(js);
  } else if (req.url === '/bundle.css') {
    res.setHeader('Content-Type', 'text/css');
    res.end(css);
  } else {
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    res.end(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'
      + '<link rel="stylesheet" href="/bundle.css">'
      + '<div id="root"></div><script type="module" src="/bundle.js"></script>'
    );
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
test.after(() => new Promise(resolve => server.close(resolve)));

async function open(t, viewport, query = '') {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/' + query);
  await page.waitForFunction(() => window.fixture?.ready === true);
  return { page, errors };
}

const field = page => page.locator('.composer-field');
const toggle = page => page.locator('.composer-expand-toggle');

test('chromium: desktop hides expand on one line and opens every tool', async t => {
  const { page, errors } = await open(t, { width: 1280, height: 900 });

  await expect(toggle(page)).toBeHidden();
  await expect(page.locator('#root textarea').first()).toBeVisible();
  assert.equal(await page.locator('.composer-clear-toggle').count(), 0, 'clear/undo stay out of the collapsed bar');
  assert.equal(await page.locator('.composer-expanded-head').count(), 0);
  await page.screenshot({ path: previewPath + 'desktop_collapsed.png' });

  await page.locator('#root textarea').first().fill('写一条长指令\n第二行');
  await toggle(page).click();
  await expect(page.locator('.panel.composer-expanded')).toHaveCount(1);

  const head = page.locator('.composer-expanded-head');
  await expect(head).toBeVisible();
  await expect(head.locator('.composer-expanded-title')).toHaveText('Edit message');
  await expect(page.locator('.controls-row .composer-expanded-meta')).toContainText('10');
  await expect(page.locator('.composer-clear-toggle')).toHaveCount(1);
  await expect(page.locator('#root textarea').first()).toHaveValue('写一条长指令\n第二行');
  await page.screenshot({ path: previewPath + 'desktop_expanded.png' });

  await head.locator('.composer-expanded-collapse').click();
  await expect(page.locator('.panel.composer-expanded')).toHaveCount(0);
  await expect(page.locator('#root textarea').first()).toHaveValue('写一条长指令\n第二行');
  assert.deepEqual(errors, []);
});

test('chromium: phone keeps its expand control on the single line and never overflows', async t => {
  const { page, errors } = await open(t, { width: 390, height: 844 });

  await expect(toggle(page)).toBeVisible();
  assert.equal(await page.locator('.composer-clear-toggle').count(), 0);
  const collapsedOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(collapsedOverflow <= 1, `collapsed page overflows by ${collapsedOverflow}px`);
  await page.screenshot({ path: previewPath + 'phone_collapsed.png' });

  await page.locator('#root textarea').first().fill('手机上也能写长句'.repeat(5));
  await toggle(page).click();
  await expect(page.locator('.panel.composer-expanded')).toHaveCount(1);
  await expect(page.locator('.composer-expanded-head')).toBeVisible();
  const expandedOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(expandedOverflow <= 1, `expanded page overflows by ${expandedOverflow}px`);
  await page.screenshot({ path: previewPath + 'phone_expanded.png' });

  await expect(page.locator('#root textarea').first()).toHaveValue('手机上也能写长句'.repeat(5));
  assert.deepEqual(errors, []);
});


test('chromium: expanding really grows the editor without overlapping chrome', async t => {
  const { page, errors } = await open(t, { width: 1280, height: 900 });
  const field = page.locator('#root .composer-field').first();
  const box = () => page.locator('#root textarea').first().boundingBox();

  await page.getByTestId('composer-input').fill('first\nsecond');
  const collapsed = await box();
  await toggle(page).click();
  await expect(page.locator('#root .composer-expanded-head')).toBeVisible();
  const expanded = await box();

  assert.ok(expanded.height > collapsed.height * 2,
    `expanded textarea ${expanded.height}px is not clearly taller than collapsed ${collapsed.height}px`);

  const head = await page.locator('#root .composer-expanded-head').boundingBox();
  assert.ok(head.y + head.height <= expanded.y + 1,
    `head bottom ${head.y + head.height} overlaps the editor top ${expanded.y}`);

  const tools = await page.locator('#root .controls-row').first().boundingBox();
  assert.ok(tools.y >= expanded.y + expanded.height - 1,
    `tool row top ${tools.y} overlaps the editor bottom ${expanded.y + expanded.height}`);

  const fieldBox = await field.boundingBox();
  assert.ok(fieldBox.height >= expanded.height,
    'the expanded field must contain the editor');

  let clearToggle = page.locator('#root .composer-clear-toggle');
  if (await clearToggle.count() === 0) {
    await page.locator('#root textarea').first().fill('draft for the overlap check');
    clearToggle = page.locator('#root .composer-clear-toggle');
  }
  await expect(clearToggle).toBeVisible();
  const clearPosition = await clearToggle.evaluate(el => getComputedStyle(el).position);
  assert.equal(clearPosition, 'static',
    'the clear button must be a flow child of the toolbar, never absolutely placed');
  const clearBox = await clearToggle.boundingBox();
  assert.ok(clearBox.y >= tools.y && clearBox.y + clearBox.height <= tools.y + tools.height + 1,
    'clear belongs in the toolbar below the editor');
  await expect(page.locator('.composer-expanded-saved')).toBeVisible();
  const savedBox = await page.locator('#root .composer-expanded-saved').boundingBox();
  const overlaps = clearBox.x < savedBox.x + savedBox.width - 1
    && savedBox.x < clearBox.x + clearBox.width - 1
    && clearBox.y < savedBox.y + savedBox.height - 1
    && savedBox.y < clearBox.y + clearBox.height - 1;
  assert.equal(overlaps, false,
    `the clear button overlaps the saved note: ${JSON.stringify({ clearBox, savedBox })}`);
  assert.deepEqual(errors, []);
});
test('chromium: typing and replying keep exactly one action and are captured', async t => {
  for (const [name, viewport] of [
    ['desktop', { width: 1280, height: 900 }],
    ['phone', { width: 390, height: 844 }],
  ]) {
    const typing = await open(t, viewport);
    await typing.page.locator('.composer-field textarea').fill('Message in progress');
    await typing.page.screenshot({ path: previewPath + name + '_typing.png' });
    assert.equal(await typing.page.locator('button.send').count(), 1,
      name + ': typing keeps the send arrow');
    assert.equal(await typing.page.locator('.stop-chat-request').count(), 0,
      name + ': typing shows no stop button');
    assert.deepEqual(typing.errors, []);
    await typing.page.close();

    const replying = await open(t, viewport, '?replying=1');
    await replying.page.screenshot({ path: previewPath + name + '_replying.png' });
    assert.equal(await replying.page.locator('.stop-chat-request').count(), 1,
      name + ': a reply in flight keeps the stop button');
    assert.equal(await replying.page.locator('button.send').count(), 0,
      name + ': a reply in flight hides the send arrow');
    assert.deepEqual(replying.errors, []);
    await replying.page.close();
  }
});

test('chromium: a reply in flight leaves one action circle, never two', async t => {
  const { page, errors } = await open(t, { width: 390, height: 844 }, '?replying=1');
  // The attach and expand controls stay; the rule is that exactly ONE action
  // circle (send or stop) may sit on the right while a reply runs.
  const circles = await page.locator('.controls-row button').evaluateAll(buttons => buttons
    .filter(button => !/attach-btn|composer-expand-toggle/.test(button.className))
    .map(button => button.getBoundingClientRect())
    .filter(box => box.width >= 36 && box.height >= 36 && box.width <= 72 && box.height <= 72)
    .length);
  assert.equal(circles, 1, 'the phone must not show a microphone beside a stop button');
  assert.deepEqual(errors, []);
});

test('chromium: the collapsed editor stays one line and no action sits on the header text', async (t) => {
  for (const [name, viewport, maxHeight] of [
    ['desktop', { width: 1280, height: 900 }, 46],
    ['phone', { width: 390, height: 844 }, 44],
  ]) {
    const { page, errors } = await open(t, viewport);
    const editor = await page.locator('.composer-field textarea').first().evaluate(el => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return { height: Math.round(rect.height), padLeft: parseFloat(style.paddingLeft), padding: parseFloat(style.paddingTop) + parseFloat(style.borderTopWidth), line: parseFloat(style.lineHeight),
        radius: getComputedStyle(el.closest('.composer-layout')).borderRadius,
        token: style.getPropertyValue('--ui-chat-composer-radius').trim() };
    });
    assert.ok(editor.height <= maxHeight, `${name}: the collapsed field is ${editor.height}px, not a single line`);
    assert.ok(editor.height >= 38, `${name}: the collapsed field shrank to ${editor.height}px`);
    assert.ok(editor.padLeft <= 16, `${name}: ${editor.padLeft}px of gutter is still reserved on the left`);
    assert.equal(editor.radius, editor.token, name + ': theme owns input corners');
    assert.ok(Math.abs(editor.padding * 2 + editor.line - editor.height) <= 1,
      name + ': the single line is vertically centered');
    const left = await toggle(page).boundingBox();
    const text = await page.locator('.composer-field textarea').boundingBox();
    const send = await page.locator('.controls-row .send').boundingBox();
    assert.ok(send.x >= text.x + text.width - 1 && Math.abs(send.y - text.y) <= 1);
    if (name === 'desktop') assert.equal(left, null);
    else assert.ok(left, 'phone keeps the expand control reachable on its single line');

    await page.locator('.composer-field textarea').first().fill('草稿\n第二行');
    await toggle(page).click();
    await expect(page.locator('.composer-expanded-head')).toBeVisible();
    await expect(page.locator('.composer-expanded-saved')).toBeVisible();
    const overlap = await page.evaluate(() => {
      const saved = document.querySelector('.composer-expanded-saved').getBoundingClientRect();
      return [...document.querySelectorAll('.composer-clear-toggle')].map(el => {
        const rect = el.getBoundingClientRect();
        const width = Math.min(rect.right, saved.right) - Math.max(rect.left, saved.left);
        const height = Math.min(rect.bottom, saved.bottom) - Math.max(rect.top, saved.top);
        return Math.round(Math.max(0, width) * Math.max(0, height));
      });
    });
    assert.deepEqual(overlap, [0], `${name}: a clear control overlaps the header text`);
    assert.deepEqual(errors, []);
  }
});

test('chromium: the expanded bar keeps the command picker usable', async t => {
  const { page, errors } = await open(t, { width: 1280, height: 900 });
  await page.getByTestId('composer-input').fill('first\nsecond');
  await toggle(page).click();
  await page.locator('#root textarea').first().fill('/');
  await expect(page.locator('.panel.composer-expanded')).toHaveCount(1);

  const picker = page.locator('.command-picker');
  await expect(picker).toBeVisible();
  const display = await picker.evaluate(el => getComputedStyle(el).display);
  assert.notEqual(display, 'none', 'the expanded bar must not hide the command picker');

  const option = page.locator('.command-picker-options [role="option"]').first();
  await expect(option).toBeVisible();
  const box = await option.boundingBox();
  assert.ok(box && box.height >= 16, 'an option must keep a tappable height while expanded');

  await option.click();
  const value = await page.locator('#root textarea').first().inputValue();
  assert.ok(value.trim().length > 0, 'picking an option writes the command into the field');
  await expect(picker).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test('chromium: a failed draft write is visible in the expanded header', async t => {
  const { page, errors } = await open(t, { width: 1280, height: 900 });
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException('quota', 'QuotaExceededError'); };
  });
  await page.getByTestId('composer-input').fill('first\nsecond');
  await toggle(page).click();
  await expect(page.locator('.panel.composer-expanded')).toHaveCount(1);
  await page.locator('#root textarea').first().fill('quota exceeded draft');

  const status = page.locator('.composer-draft-status');
  await expect(status).toBeVisible();
  assert.equal(await status.getAttribute('role'), 'alert', 'a failed write is announced, not swallowed');

  const statusText = (await status.innerText()).trim();
  const headText = (await page.locator('.composer-expanded-saved').innerText()).trim();
  assert.equal(headText, statusText, 'the header repeats the real save state');
  assert.ok(!/自动保存|auto-saved/i.test(headText), 'a failed write must never claim it was saved');
  assert.deepEqual(errors, []);
});

test('composer keeps the draft, preview and removal available across layouts', async t => {
  for (const [width, height] of [[1280, 900], [390, 844], [320, 600]]) {
    const { page, errors } = await open(t, { width, height });
    const input = page.locator('[data-testid="composer-input"]');
    await input.fill('周六去海边看电影。');
    const files = page.locator('input[type=file]').first();
    await files.setInputFiles([
      { name: 'poster.png', mimeType: 'image/png', buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') },
      { name: 'brief.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') },
    ]);
    const tray = page.getByTestId('attachment-tray');
    await expect(tray).toBeVisible();
    if (width > 600) await expect(toggle(page)).toBeHidden();
    else await expect(toggle(page)).toBeVisible();
    await input.fill('周六去海边看电影。\n晚上见。');
    await toggle(page).click();
    await expect(tray).toBeVisible();
    await expect(tray).toContainText('brief.pdf');
    const box = await input.boundingBox();
    const strip = await tray.boundingBox();
    const tools = await page.locator('.controls-row').boundingBox();
    assert.ok(strip.y >= box.y + box.height - 1 && tools.y >= strip.y + strip.height - 1);
    assert.ok(tools.y + tools.height <= height && strip.x + strip.width <= width);
    assert.ok(await input.evaluate(el => {
      const css = getComputedStyle(el);
      return parseFloat(css.paddingTop) <= 18 && parseFloat(css.paddingRight) <= 18;
    }), 'the old overlaid buttons must not reserve a gutter');
    await page.getByTestId('attachment-open').first().click();
    await expect(page.locator('.attachment-lightbox-image')).toBeVisible();
    const overlay = await page.getByTestId('attachment-lightbox').boundingBox();
    assert.deepEqual(overlay, { x: 0, y: 0, width, height });
    await page.keyboard.press('Escape');
    await expect(page.locator('.attachment-lightbox')).toHaveCount(0);
    await page.getByTestId('attachment-remove').last().click();
    await expect(page.getByTestId('attachment-tile')).toHaveCount(1);
    await page.locator('.composer-expanded-collapse').click();
    await expect(tray).toBeVisible();
    await expect(input).toHaveValue('周六去海边看电影。\n晚上见。');
    assert.deepEqual(errors, []);
  }
});

test('phone: draft PDF renders in the editor and returns focus on close', async t => {
  const { page, errors } = await open(t, { width: 390, height: 844 });
  // Serve the same worker that the Workbench build puts under fileshare-pdf-assets.
  await page.route('**/fileshare-pdf-assets/pdf.worker.min.mjs', route => route.fulfill({
    path: path.resolve(here, '../node_modules/pdfjs-dist/build/pdf.worker.min.mjs'),
    contentType: 'application/javascript',
  }));
  const sample = await page.context().newPage();
  await sample.setContent('<h1>Film night</h1><p>Meet by the sea at sunset.</p>');
  const buffer = await sample.pdf();
  await sample.close();
  const input = page.getByTestId('composer-input');
  await input.fill('Film\nnight');
  await toggle(page).click();
  await input.fill('Check the invitation');
  await page.locator('input[type=file]').setInputFiles({ name: 'brief.pdf', mimeType: 'application/pdf', buffer });
  const opener = page.getByTestId('attachment-open');
  await opener.click();
  await expect(page.locator('.attachment-lightbox-pdf [data-pdf-rendered] canvas')).toBeVisible();
  await page.getByTestId('attachment-lightbox-close').click();
  await expect(opener).toBeFocused();
  await expect(input).toHaveValue('Check the invitation');
  await page.getByTestId('attachment-remove').click();
  await expect(page.getByTestId('attachment-tray')).toHaveCount(0);
  await expect(input).toHaveValue('Check the invitation');
  assert.deepEqual(errors, []);
});

test('expanded image shortcut filters images without changing the next upload', async t => {
  const { page, errors } = await open(t, { width: 1280, height: 900 });
  await page.getByTestId('composer-input').fill('first\nsecond');
  await toggle(page).click();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('.composer-image').click();
  await expect(page.locator('input[type=file]')).toHaveAttribute('accept', 'image/*');
  await (await chooser).setFiles([]);
  await page.locator('.attach-btn').click();
  const upload = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: /upload files/i }).click();
  await expect(page.locator('input[type=file]')).toHaveAttribute('accept', '');
  await (await upload).setFiles([]);
  assert.deepEqual(errors, []);
});
