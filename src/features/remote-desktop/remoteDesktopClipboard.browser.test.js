import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, webkit } from '@playwright/test';

let browser, server, address;
before(async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./remoteDesktopFullscreen.fixture.jsx', import.meta.url))],
    bundle: true, write: false, outdir: 'bundle', format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css')).text;
  server = createServer((req, res) => {
    if (req.url === '/bundle.js') { res.setHeader('content-type', 'text/javascript'); res.end(js); }
    else if (req.url === '/bundle.css') { res.setHeader('content-type', 'text/css'); res.end(css); }
    else {
      res.setHeader('content-type', 'text/html');
      res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<style>html,body{margin:0;height:100%}#root{display:flex;height:100vh}</style>' +
        '<link rel="stylesheet" href="/bundle.css"><div id="root"></div>' +
        '<script type="module" src="/bundle.js"></script>');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  address = 'http://127.0.0.1:' + server.address().port;
  const engine = process.env.HASHI_WORKBENCH_DESKTOP_TEST_BROWSER === 'webkit' ? webkit : chromium;
  browser = await engine.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  await new Promise(resolve => server ? server.close(resolve) : resolve());
});

// Pull and file live in the dock's 'more' panel so the dock keeps its three
// slots; the tests open it exactly the way a user would.
async function openMore(page) {
  const reveal = page.locator('.vd-fullscreen-handle');
  await reveal.waitFor({ timeout: 3000 });
  if (await reveal.getAttribute('aria-expanded') !== 'true') await reveal.click();
  await page.locator('.vd-dock-panel').waitFor({ state: 'visible', timeout: 3000 });
  const more = page.getByRole('button', { name: 'More', exact: true });
  if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
  await page.locator('.vd-dock-extra').waitFor({ state: 'visible', timeout: 3000 });
}

async function ready(page, query = '') {
  await page.goto(address + query);
  await page.waitForFunction(() => window.desktopTest.calls.some(call => call.operation === 'control' && call.mode === 'acquire'), { timeout: 5000 });
  await page.waitForFunction(() => document.querySelector('.vd-stage')?.dataset.controlling === 'true', { timeout: 5000 });
}

test('sending the device clipboard pushes text through the session lease', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await ready(page);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { read: async () => [{ types: ['text/plain'], getType: async () => new Blob(['hello from the phone'], { type: 'text/plain' }) }] },
  }));
  await page.getByRole('button', { name: 'Send clipboard', exact: true }).click();
  await page.waitForFunction(() => window.desktopTest.calls.some(call => call.route === 'clipboard/push' && call.kind === 'text'));
  const pushed = await page.evaluate(() => window.desktopTest.calls.find(call => call.route === 'clipboard/push'));
  assert.equal(pushed.text, 'hello from the phone');
  assert.equal(pushed.auto_paste, true);
  assert.equal(pushed.lease_id, 'lease-a');
  assert.equal(pushed.binary, undefined);
  assert.equal(await page.getByText('Clipboard sent.', { exact: true }).isVisible(), true);
});

test('a pulled remote picture is offered for saving and written to the device clipboard', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await ready(page, '?pullImage');
  await page.evaluate(() => {
    window.desktopTest.writes = 0;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write: async () => { window.desktopTest.writes += 1; }, writeText: async () => { window.desktopTest.writes += 1; } },
    });
    window.ClipboardItem = class { constructor(items) { this.items = items; } };
  });
  await openMore(page);
  await page.getByRole('button', { name: 'Get clipboard', exact: true }).click();
  const card = page.locator('.vd-clipboard-card');
  await card.waitFor({ state: 'visible', timeout: 4000 });
  assert.equal(await card.locator('img').isVisible(), true);
  const link = card.locator('a.vd-clipboard-save');
  assert.equal(await link.isVisible(), true);
  assert.equal(await link.getAttribute('download'), 'remote-clipboard.png');
  assert.equal(await page.evaluate(() => window.desktopTest.writes), 1);
  assert.equal(await page.getByText('Remote clipboard is ready below.', { exact: true }).isVisible(), true);
});

test('dropping a file sends its bytes and tells the user to paste in the remote window', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await ready(page);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File(['hello bytes'], 'notes.txt', { type: 'text/plain' }));
    const stage = document.querySelector('.vd-stage');
    stage.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
    stage.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  });
  await page.waitForFunction(() => window.desktopTest.calls.some(call => call.route === 'clipboard/push' && call.binary === true));
  const pushed = await page.evaluate(() => window.desktopTest.calls.find(call => call.route === 'clipboard/push' && call.binary === true));
  assert.equal(pushed.name, 'notes.txt');
  assert.equal(pushed.auto_paste, 'false');
  assert.equal(pushed.bytes, 11);
  assert.equal(await page.getByText('Written to the remote clipboard — use the Ctrl + V button to paste it there.', { exact: true }).isVisible(), true);
});

test('a device that cannot read its clipboard falls back to a local Ctrl+V capture', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await ready(page);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
  await page.getByRole('button', { name: 'Send clipboard', exact: true }).click();
  await page.getByText('Clipboard reading is unavailable here. Press Ctrl+V on this screen to send what you copied.', { exact: true })
    .waitFor({ state: 'visible', timeout: 4000 });
  assert.equal(await page.locator('textarea').isVisible(), true);
  assert.equal(await page.evaluate(() => window.desktopTest.calls.some(call => call.route === 'clipboard/push')), false);
});

test('a refused pull explains that control is needed and renders nothing', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await ready(page, '?pullDenied');
  await openMore(page);
  await page.getByRole('button', { name: 'Get clipboard', exact: true }).click();
  await page.getByText('Take control first to transfer the clipboard.', { exact: true }).waitFor({ state: 'visible', timeout: 4000 });
  assert.equal(await page.locator('.vd-clipboard-card').count(), 0);
});

// A real chord, not a synthetic event: the browser only emits `paste` while
// Ctrl+V keeps its default action, and the panel's own capture depends on it.
test('a real Ctrl+V keeps its default action and the local clipboard is captured verbatim', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await ready(page);
  await page.evaluate(() => {
    window.desktopTest.keydowns = [];
    document.addEventListener('keydown', event => {
      window.desktopTest.keydowns.push({ key: String(event.key), prevented: event.defaultPrevented });
    });
  });
  await page.locator('.vd-stage').click();
  await page.keyboard.press('Control+v');
  const chords = await page.evaluate(() => window.desktopTest.keydowns.filter(row => row.key.toLowerCase() === 'v'));
  assert.equal(chords.length, 1);
  assert.equal(chords[0].prevented, false, 'the paste gesture must keep its default action');

  const copied = '  indented twice\nand a trailing newline\n';
  await page.evaluate(value => {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    document.querySelector('.vd-stage').dispatchEvent(new ClipboardEvent('paste', {
      clipboardData: data, bubbles: true, cancelable: true,
    }));
  }, copied);
  await page.waitForFunction(() => window.desktopTest.calls.some(call => call.route === 'clipboard/push'), { timeout: 3000 });
  const pushed = await page.evaluate(() => window.desktopTest.calls.filter(call => call.route === 'clipboard/push').pop());
  assert.equal(pushed.kind, 'text');
  assert.equal(pushed.text, copied);
  // The panel rides the selected HASHI target, not a fixed local desktop.
  assert.equal(pushed.connection_id, 'HASHI1');
});

test('a pasted picture is captured as an image push', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await ready(page);
  await page.evaluate(() => {
    const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
    document.querySelector('.vd-stage').dispatchEvent(new ClipboardEvent('paste', {
      clipboardData: data, bubbles: true, cancelable: true,
    }));
  });
  await page.waitForFunction(() => window.desktopTest.calls.some(call => call.route === 'clipboard/push'), { timeout: 3000 });
  const pushed = await page.evaluate(() => window.desktopTest.calls.filter(call => call.route === 'clipboard/push').pop());
  assert.equal(pushed.kind, 'image');
  assert.equal(pushed.mime, 'image/png');
  assert.ok(String(pushed.image_base64 || '').length > 0);
});

// The local desktop has no clipboard bridge (501); the typing fallback then
// refuses (422). The page must report the real receipt and keep the text.
test('a refused clipboard keeps the text and never claims it was sent', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await ready(page, '?clipboardUnsupported&textRejected');
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { read: async () => [{ types: ['text/plain'], getType: async () => new Blob(['typed on the phone'], { type: 'text/plain' }) }] },
  }));
  // Open the compose box first: the preserved text must be visible there.
  await page.getByRole('button', { name: 'Type text', exact: true }).click();
  await page.getByRole('button', { name: 'Send clipboard', exact: true }).click();
  await page.waitForFunction(() => window.desktopTest.calls.some(call => JSON.stringify(call).includes('"kind":"text"')), { timeout: 5000 });
  assert.equal(await page.getByText('Clipboard sent.', { exact: true }).isVisible(), false);
  // A 422 refusal proves the text never reached the target: say so, keep it.
  assert.equal(await page.getByText('Text was not sent. Input is paused or control is unavailable; try again.', { exact: true }).isVisible(), true);
  assert.equal(await page.locator('.vd-text-input textarea').inputValue(), 'typed on the phone');
});

// Touch layouts draw no quick-action row, so the receipt itself has to carry the
// remote paste action; this drives it on a phone-sized touch context.
test('a later clipboard text receipt replaces the touch file paste action', async t => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  t.after(() => context.close());
  const page = await context.newPage();
  await ready(page, '?mobile');
  await openMore(page);
  await page.setInputFiles('.vd-file-input', {
    name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello bytes'),
  });
  const fileReceipt = page.locator('.vd-hint', { hasText: 'tap the paste button below' });
  await fileReceipt.getByRole('button', { name: 'Ctrl + V', exact: true }).waitFor({ timeout: 5000 });

  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { read: async () => [{ types: ['text/plain'],
      getType: async () => new Blob(['new clipboard text'], { type: 'text/plain' }) }] },
  }));
  await page.getByRole('button', { name: 'Send clipboard', exact: true }).click();
  const textReceipt = page.locator('.vd-hint', { hasText: 'Clipboard sent.' });
  await textReceipt.waitFor({ state: 'visible', timeout: 5000 });

  const pushes = await page.evaluate(() => window.desktopTest.calls.filter(call => call.route === 'clipboard/push'));
  assert.equal(pushes.length, 2);
  assert.equal(pushes[0].binary, true);
  assert.equal(pushes[1].kind, 'text');
  assert.equal(pushes[1].text, 'new clipboard text');
  assert.equal(pushes[1].auto_paste, true);
  assert.equal(await page.getByRole('button', { name: 'Ctrl + V', exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => window.desktopTest.calls.some(call =>
    call.operation === 'input' && call.event?.kind === 'key_down' && call.event?.key === 'KeyV')), false);
});

test('a file receipt on a touch device carries the paste action it names', async t => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  t.after(() => context.close());
  await ready(page, '?mobile');
  assert.equal(await page.locator('.vd-mode.is-touch').count(), 1);
  assert.equal(await page.locator('.vd-quick-action').count(), 0);
  await openMore(page);
  await page.setInputFiles('.vd-file-input', {
    name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello bytes'),
  });
  const receipt = page.locator('.vd-hint', { hasText: 'tap the paste button below' });
  await receipt.waitFor({ timeout: 5000 });
  const paste = receipt.getByRole('button', { name: 'Ctrl + V', exact: true });
  await paste.waitFor({ timeout: 3000 });
  const keyDowns = () => page.evaluate(() => window.desktopTest.calls
    .filter(call => call.operation === 'input' && call.event?.kind === 'key_down')
    .map(call => call.event.key));
  assert.equal((await keyDowns()).includes('KeyV'), false);
  await paste.click();
  await page.waitForFunction(() => window.desktopTest.calls.some(call =>
    call.operation === 'input' && call.event?.kind === 'key_down' && call.event?.key === 'KeyV'), { timeout: 5000 });
  const pushes = await page.evaluate(() => window.desktopTest.calls.filter(call => call.route === 'clipboard/push').length);
  assert.equal(pushes, 1);
});
