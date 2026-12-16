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

async function showFullscreenControls(page) {
  const reveal = page.locator('.vd-fullscreen-handle');
  await reveal.waitFor({ timeout: 3000 });
  if (await reveal.getAttribute('aria-expanded') !== 'true') await reveal.click();
  await page.locator('.vd-dock-panel').waitFor({ state: 'visible', timeout: 3000 });
}

async function showDesktopControls(page) {
  await showFullscreenControls(page);
}

async function showMoreControls(page) {
  await showDesktopControls(page);
  const more = page.getByRole('button', { name: 'More', exact: true });
  if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
  await page.locator('.vd-dock-extra').waitFor({ state: 'visible', timeout: 3000 });
}

async function waitForAutomaticControl(page) {
  await page.waitForFunction(() => window.desktopTest.calls.some(call => call.operation === 'control' && call.mode === 'acquire'));
  await page.waitForFunction(() => document.querySelector('.vd-stage')?.dataset.controlling === 'true');
}

test('fullscreen gives the desktop the entire viewport without toolbar layout space', async t => {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  t.after(() => page.close());
  await page.goto(address);
  await page.locator('.vd-surface img').waitFor();
  await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
  await page.waitForFunction(() => Boolean(document.fullscreenElement));
  await page.waitForFunction(() => {
    const viewport = document.querySelector('.vd-session')?.getBoundingClientRect();
    const surface = document.querySelector('.vd-surface')?.getBoundingClientRect();
    return Boolean(viewport && surface
      && surface.x === viewport.x && surface.y === viewport.y
      && surface.width === viewport.width && surface.height === viewport.height);
  });
  const viewport = await page.locator('.vd-session').boundingBox();
  const surface = await page.locator('.vd-surface').boundingBox();
  assert.deepEqual(surface, viewport, 'Fullscreen controls must overlay the desktop rather than reserve layout space');
  await page.waitForFunction(() => {
    const box = document.querySelector('.vd-surface img').getBoundingClientRect();
    return box.width === 1920 && box.height === 1080;
  });
  const image = await page.locator('.vd-surface img').boundingBox();
  assert.deepEqual(image, viewport, 'A matching aspect ratio fills the viewport with the complete frame');
  await showFullscreenControls(page);
  assert.deepEqual(await page.locator('.vd-surface img').boundingBox(), image);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  assert.deepEqual(await page.locator('.vd-surface img').boundingBox(), image);
});

test('fullscreen controls reveal on hover, auto-hide, and stay open when pinned or using the display picker', async t => {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  t.after(() => page.close());
  await page.clock.install();
  await page.goto(address);
  await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
  const handle = page.locator('.vd-fullscreen-handle');
  await handle.waitFor();
  assert.equal(await handle.getAttribute('aria-expanded'), 'false');
  await handle.hover();
  await page.clock.fastForward(250);
  assert.equal(await handle.getAttribute('aria-expanded'), 'true');
  await page.mouse.move(300, 300);
  await page.clock.fastForward(3200);
  assert.equal(await handle.getAttribute('aria-expanded'), 'false');
  await showFullscreenControls(page);
  await page.getByRole('button', { name: 'Pin controls', exact: true }).click();
  await page.mouse.move(1700, 900);
  await page.clock.fastForward(4000);
  assert.equal(await handle.getAttribute('aria-expanded'), 'true');
  await page.getByRole('button', { name: 'Unpin controls', exact: true }).click();
  await page.locator('.vd-display-picker>summary').focus();
  await page.mouse.move(300, 300);
  await page.clock.fastForward(4000);
  assert.equal(await handle.getAttribute('aria-expanded'), 'true');
  await page.locator('.vd-surface').focus();
  await page.mouse.move(300, 300);
  await page.clock.fastForward(3200);
  assert.equal(await handle.getAttribute('aria-expanded'), 'false');
});

test('fullscreen overlay gestures stay local and frame clicks retain normalized remote coordinates', async t => {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  t.after(() => page.close());
  await page.goto(address);
  await waitForAutomaticControl(page);
  assert.equal(await page.getByRole('button', { name: 'Take control', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
  await showFullscreenControls(page);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'Pin controls', exact: true }).click();
  assert.equal(await page.evaluate(() => window.desktopTest.calls.some(call => call.operation === 'input'
    && ['down', 'up', 'wheel'].includes(call.event.kind))), false);
  await page.waitForFunction(() => document.querySelector('.vd-surface img').getBoundingClientRect().width === 1920);
  await page.mouse.click(480, 648);
  await page.waitForFunction(() => window.desktopTest.calls.some(call => call.operation === 'input' && call.event.kind === 'down'));
  const down = await page.evaluate(() => window.desktopTest.calls.find(call => call.operation === 'input' && call.event.kind === 'down').event);
  assert.ok(Math.abs(down.x - .25) < .001 && Math.abs(down.y - .6) < .001);
  await page.getByRole('button', { name: 'Type text', exact: true }).click();
  await page.locator('textarea').fill('Local editor');
  await page.mouse.move(1700, 900);
  await page.waitForTimeout(3200);
  assert.equal(await page.locator('textarea').isVisible(), true);
  assert.equal(await page.evaluate(() => window.desktopTest.calls.some(call => call.operation === 'input'
    && call.event.kind === 'text' && call.event.text.includes('Local editor'))), false);
  await page.getByRole('button', { name: 'Send text', exact: true }).click();
  await page.waitForFunction(() => window.desktopTest.calls.some(call => call.operation === 'input' && call.event.text === 'Local editor'));
});

test('clipboard transfer sends the device clipboard and denied access falls back to a Ctrl+V capture', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await page.goto(address);
  await waitForAutomaticControl(page);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { readText: async () => 'Text copied on device B' },
  }));
  await page.getByRole('button', { name: 'Send clipboard', exact: true }).click();
  await page.waitForFunction(() => window.desktopTest.calls.some(call => call.route === 'clipboard/push' && call.kind === 'text'));
  await page.getByText('Clipboard sent.', { exact: true }).waitFor({ state: 'visible', timeout: 4000 });

  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { readText: async () => { throw new DOMException('Denied', 'NotAllowedError'); } },
  }));
  await page.getByRole('button', { name: 'Send clipboard', exact: true }).click();
  assert.equal(await page.locator('textarea').isVisible(), true);
  assert.equal(await page.getByText('Clipboard reading is unavailable here. Press Ctrl+V on this screen to send what you copied.', { exact: true }).isVisible(), true);
});

test('multi-display checkboxes form one controllable canvas for cross-screen dragging', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await page.goto(address+'/?multiDisplay');
  await waitForAutomaticControl(page);
  await page.locator('.vd-display-picker > summary').click();
  const first = page.getByRole('checkbox', { name:/1 · 1600×900 · Primary/ });
  const second = page.getByRole('checkbox', { name:/2 · 1600×900/ });
  assert.equal(await first.isChecked(), true);
  assert.equal(await second.isChecked(), false);
  const initialViews = await page.evaluate(() => window.desktopTest.calls.filter(call => call.operation === 'view'));
  assert.equal(initialViews[0].options.display_id, 'display-a');
  await second.check();
  await page.waitForFunction(() => window.desktopTest.calls.some(call => call.operation === 'view' && call.options.display_ids?.length === 2));
  await page.waitForFunction(() => document.querySelector('.vd-display-picker > summary')?.textContent.includes('2 displays selected') && !document.querySelector('.vd-view-pending'));

  await second.uncheck();
  await page.waitForFunction(() => window.desktopTest.calls.some(call => call.operation === 'view' && call.options.display_id === 'display-a'));
  assert.equal(await first.isDisabled(), true);
  await page.waitForFunction(() => document.querySelector('.vd-display-picker > summary')?.textContent.includes('Display 1') && !document.querySelector('.vd-view-pending'));
  assert.match(await page.locator('.vd-display-picker > summary').innerText(), /Display 1/);
  await second.check();
  await page.waitForFunction(() => window.desktopTest.calls.filter(call => call.operation === 'view' && call.options.display_ids?.length === 2).length >= 2);
  await page.waitForFunction(() => document.querySelector('.vd-stage')?.dataset.controlling === 'true');

  await page.locator('.vd-display-picker > summary').click();
  const image = page.locator('.vd-surface img');
  const box = await image.boundingBox();
  const before = await page.evaluate(() => window.desktopTest.calls.length);
  await page.mouse.move(box.x+box.width*.25,box.y+box.height*.5);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*.75,box.y+box.height*.5,{steps:8});
  await page.mouse.up();
  await page.waitForFunction(start => window.desktopTest.calls.slice(start).some(call => call.operation === 'input' && call.event.kind === 'up'), before);
  const events = await page.evaluate(start => window.desktopTest.calls.slice(start).filter(call => call.operation === 'input').map(call => call.event), before);
  assert.equal(events.some(event => event.kind === 'down' && event.x < .5), true);
  assert.equal(events.some(event => event.kind === 'move' && event.x > .5), true);
  assert.equal(events.some(event => event.kind === 'up'), true);
});

test('the touch display picker stays visible above the remote frame', async t => {
  const page = await browser.newPage({ viewport: { width: 844, height: 390 } });
  t.after(() => page.close());
  await page.goto(address+'/?multiDisplay&mobile');
  await waitForAutomaticControl(page);
  await showDesktopControls(page);
  await page.locator('.vd-display-picker > summary').click();
  const menu = page.locator('.vd-display-menu');
  await menu.waitFor({ state:'visible' });
  assert.equal(await page.locator('.vd-dock-panel').evaluate(element => getComputedStyle(element).overflow), 'visible');
  const menuOwnsHitTarget = await menu.locator('label').first().evaluate(label => {
    const box = label.getBoundingClientRect();
    const target = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return Boolean(target && label.contains(target));
  });
  assert.equal(menuOwnsHitTarget, true);
});
test('blur and temporary page hiding preserve the session and control lease', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  t.after(() => page.close());
  await page.goto(address);
  await waitForAutomaticControl(page);
  await page.clock.install();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.clock.fastForward(11000);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable:true, value:true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.fastForward(2000);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable:true, value:false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.fastForward(1000);
  const calls = await page.evaluate(() => window.desktopTest.calls);
  assert.equal(calls.some(call => call.operation === 'control' && call.mode === 'release'), false);
  assert.equal(calls.some(call => call.operation === 'close'), false);
  assert.equal(calls.some(call => call.operation === 'input' && call.event.kind === 'reset'), true);
  assert.equal(await page.locator('.vd-stage').evaluate(element => element.dataset.controlling), 'true');
  assert.equal(await page.locator('.vd-surface img').isVisible(), true);
});

test('the compact shortcut picker sends balanced Windows key combinations', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await page.goto(address);
  await waitForAutomaticControl(page);
  await page.getByRole('button', { name: 'Type text', exact: true }).click();
  await page.getByLabel('Shortcut', { exact: true }).selectOption('win_l');
  assert.equal(await page.getByRole('option', { name: 'Ctrl + Alt + Delete', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Send shortcut', exact: true }).click();
  await page.waitForFunction(() => window.desktopTest.calls.filter(call => call.operation === 'input').some(call =>
    call.event.kind === 'lock'));
  const events = await page.evaluate(() => window.desktopTest.calls.filter(call => call.operation === 'input').map(call => call.event));
  assert.deepEqual(events.slice(-2).map(event => [event.kind, event.key]), [
    ['reset', undefined], ['lock', undefined],
  ]);
  assert.equal(events.some(event => event.key === 'KeyL'), false,
    'Win + L never types the L into the focused window');
});

test('fullscreen can be left by a visible button or Escape without closing the desktop or sending remote Escape', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await page.goto(address);
  await waitForAutomaticControl(page);
  await page.getByRole('button', { name: 'Fullscreen', exact: true }).click({ timeout: 2000 });
  await page.waitForFunction(() => document.fullscreenElement?.classList.contains('vd-session'));
  await showFullscreenControls(page);
  assert.equal(await page.getByRole('button', { name: 'Exit fullscreen' }).isVisible(), true);
  await page.getByRole('button', { name: 'Exit fullscreen' }).click();
  await page.waitForFunction(() => document.fullscreenElement === null);
  await page.locator('.vd-session:not(.is-immersive)').waitFor();
  await showMoreControls(page);
  assert.equal(await page.getByRole('button', { name: 'Disconnect' }).isVisible(), true);

  await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
  await page.waitForFunction(() => Boolean(document.fullscreenElement));
  await page.locator('.vd-surface').focus();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.fullscreenElement === null);
  const calls = await page.evaluate(() => window.desktopTest.calls);
  assert.equal(calls.filter(call => call.operation === 'open').length, 1);
  assert.equal(calls.filter(call => call.operation === 'close').length, 0);
  assert.equal(calls.some(call => call.operation === 'input' && call.event?.key === 'Escape'), false,
    JSON.stringify(calls.filter(call => call.operation === 'input' && call.event?.key === 'Escape')));
});

test('the control handle and revealed exit control stay reachable in a narrow fullscreen layout', async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  await page.goto(address + '/?mobile');
  await page.getByRole('button', { name: 'Fullscreen', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
  await page.waitForFunction(() => Boolean(document.fullscreenElement));
  await showFullscreenControls(page);
  const exit = page.getByRole('button', { name: 'Exit fullscreen' });
  const box = await exit.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 390);
  if (process.env.HASHI_DESKTOP_FULLSCREEN_SCREENSHOT) {
    await page.screenshot({ path: process.env.HASHI_DESKTOP_FULLSCREEN_SCREENSHOT });
  }
  await exit.click();
  await page.waitForFunction(() => document.fullscreenElement === null);
  await page.locator('.vd-session:not(.is-immersive)').waitFor();
  await showMoreControls(page);
  assert.equal(await page.getByRole('button', { name: 'Disconnect' }).isVisible(), true);
});

test('a brief login frame gap pauses input and retains the control lease',async t=>{
  const page=await browser.newPage({viewport:{width:1100,height:850}});t.after(()=>page.close());
  await page.goto(address+'/?frameGap&locked');
  const image=page.locator('.vd-surface img'); await image.waitFor();
  await waitForAutomaticControl(page);
  const box=await image.boundingBox();
  await page.mouse.click(box.x+box.width*.5,box.y+box.height*.5,{delay:50});
  await page.waitForFunction(()=>window.desktopTest.calls.some(c=>c.operation==='input' && c.event.kind==='down'));
  await page.waitForTimeout(4200);
  assert.equal(await page.getByRole('button',{name:'Release control',exact:true}).count(),0);
  const calls=await page.evaluate(()=>window.desktopTest.calls);
  assert.equal(calls.some(c=>c.operation==='control' && c.mode==='release'),false);
  await showDesktopControls(page);
  await page.getByRole('button',{name:'Type text',exact:true}).click();
  assert.equal(await page.locator('input[type=password]').count(),1);
});

test('a transient stale picture never resizes or shifts the canvas', async t => {
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
  t.after(() => page.close());
  await page.goto(address);
  const image = page.locator('.vd-surface img');
  await image.waitFor();
  await waitForAutomaticControl(page);
  assert.equal(await page.locator('.vd-mode > p.vd-hint').count(), 0,
    'no hint row may sit in the document flow above the canvas');
  await page.evaluate(async () => {
    window.desktopResizeCount = 0;
    window.desktopObserver = new ResizeObserver(entries => { window.desktopResizeCount += entries.length; });
    window.desktopObserver.observe(document.querySelector('.vd-stage'));
    window.desktopObserver.observe(document.querySelector('.vd-surface'));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.desktopResizeCount = 0;
  });
  const stageBefore = await page.locator('.vd-stage').boundingBox();
  const surfaceBefore = await page.locator('.vd-surface').boundingBox();
  const pictureBefore = await image.getAttribute('src');
  const pictureBox = await image.boundingBox();
  await page.evaluate(() => window.desktopTest.setFrameLocked(true));
  const locked = page.locator('.vd-stage-notices [role="status"]').filter({ hasText: /locked/i });
  await locked.waitFor({ state: 'visible' });
  assert.equal(await page.locator('.vd-stage').getAttribute('data-controlling'), 'false');
  assert.equal(await image.getAttribute('src'), pictureBefore, 'the previous picture remains visible during capture refusal');
  assert.deepEqual(await image.boundingBox(), pictureBox);
  assert.deepEqual(await page.locator('.vd-surface').boundingBox(), surfaceBefore);
  assert.deepEqual(await page.locator('.vd-stage').boundingBox(), stageBefore);

  await page.evaluate(() => window.desktopTest.setFrameLocked(false));
  await locked.waitFor({ state: 'hidden' });
  await page.waitForFunction((previous) => {
    const picture = document.querySelector('.vd-surface img');
    return picture?.src !== previous && picture?.naturalWidth > 0 && picture.complete;
  }, pictureBefore);
  await waitForAutomaticControl(page);
  assert.deepEqual(await image.boundingBox(), pictureBox);
  assert.deepEqual(await page.locator('.vd-surface').boundingBox(), surfaceBefore, 'the canvas must stay put when the picture resumes');
  assert.deepEqual(await page.locator('.vd-stage').boundingBox(), stageBefore);
  const resizes = await page.evaluate(() => { window.desktopObserver.disconnect(); return window.desktopResizeCount; });
  assert.equal(resizes, 0, `a transient desktop state must not resize the canvas (observed ${resizes})`);
});

for (const unavailable of ['noFullscreen', 'rejectFullscreen']) {
  test(`phone viewport remains usable when native fullscreen is ${unavailable}`, async t => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    t.after(() => page.close());
    await page.goto(address + '/?mobile&' + unavailable);
    const enter = page.getByRole('button', { name: 'Fullscreen', exact: true });
    await enter.waitFor();
    assert.equal(await enter.isEnabled(), true);
    const enterBox = await enter.boundingBox();
    assert.ok(enterBox && enterBox.x >= 0 && enterBox.x + enterBox.width <= 390);
    await enter.click();
    const expanded = page.locator('.vd-page-fullscreen-shell');
    await expanded.waitFor({ state: 'visible', timeout: 2000 });
    const box = await expanded.boundingBox();
    assert.ok(box && box.x === 0 && box.y === 0 && box.width === 390 && box.height === 844);
    await showFullscreenControls(page);
    const exit = page.getByRole('button', { name: 'Exit fullscreen' });
    assert.equal(await exit.isVisible(), true);
    await exit.click();
    await expanded.waitFor({ state: 'detached', timeout: 2000 });
    const calls = await page.evaluate(() => window.desktopTest.calls);
    assert.equal(calls.filter(call => call.operation === 'open').length, 1);
    assert.equal(calls.filter(call => call.operation === 'close').length, 0);
  });
}

test('ultra smooth is opt-in and sends its profile through the desktop frame API', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await page.goto(address);
  await showMoreControls(page);
  await page.getByLabel('Refresh').waitFor();
  await page.getByLabel('Refresh').selectOption('ultra_smooth');
  await page.waitForFunction(() => window.desktopTest.calls.some(call => call.operation === 'frame' && call.refresh_profile === 'ultra_smooth'));
  const calls = await page.evaluate(() => window.desktopTest.calls);
  assert.equal(calls.find(call => call.operation === 'frame').refresh_profile, undefined);
});

test('the bound computer opens without a target list and a failed open can be retried', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await page.goto(address + '/?failOpen');
  await page.getByRole('button', { name: 'Try again' }).waitFor();
  assert.equal(await page.getByText('Connection failed').isVisible(), true);
  assert.equal(await page.getByRole('button', { name: 'View desktop' }).count(), 0);
  await page.getByRole('button', { name: 'Try again' }).click();
  await waitForAutomaticControl(page);
  const calls = await page.evaluate(() => window.desktopTest.calls);
  assert.deepEqual(calls.filter(call => call.operation === 'open').map(call => call.target.capability_id), ['target-a', 'target-a']);
  assert.equal(calls.filter(call => call.operation === 'view').length, 1);
});

test('a failed open shows the concrete reason and its recovery actions without opening diagnostics', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await page.goto(address + '/?failOpenSettings');
  const panel = page.locator('.vd-connection-panel');
  await panel.waitFor();
  const reason = panel.getByRole('alert');
  await reason.waitFor();
  assert.match(await reason.innerText(), /Desktop settings could not be read/);
  assert.equal(await page.getByText('Connection failed').isVisible(), true);
  assert.equal(await page.locator('.vd-stage').count(), 0, 'a failed open has no session stage to carry the reason');
  assert.equal(await panel.getByRole('button', { name: 'Try again' }).count(), 1);
  assert.equal(await panel.getByRole('button', { name: 'Open System Settings' }).count(), 1);
  assert.equal(await page.evaluate(() => window.desktopTest.calls.some(call => call.operation === 'diagnostics')), false,
    'the reason must be delivered without a diagnostics click');
});

test('a hint floating over the canvas never swallows a desktop click', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  t.after(() => page.close());
  await page.goto(address + '/?rejectExitFullscreen');
  await page.locator('.vd-surface img').waitFor();
  await waitForAutomaticControl(page);
  await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
  await page.waitForFunction(() => Boolean(document.fullscreenElement));
  await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).click();
  const notice = page.locator('.vd-stage-notices .vd-error');
  await notice.waitFor();
  assert.match(await notice.innerText(), /Fullscreen is unavailable/);
  assert.equal(await page.evaluate(() => Boolean(document.fullscreenElement)), true, 'the browser refused to leave fullscreen');
  const noticeBox = await notice.boundingBox(), imageBox = await page.locator('.vd-image-wrap').boundingBox();
  const left = Math.max(noticeBox.x, imageBox.x) + 2, right = Math.min(noticeBox.x + noticeBox.width, imageBox.x + imageBox.width) - 2;
  const top = Math.max(noticeBox.y, imageBox.y) + 2, bottom = Math.min(noticeBox.y + noticeBox.height, imageBox.y + imageBox.height) - 2;
  assert.ok(right > left && bottom > top, 'the floating hint overlaps the canvas');
  const x = (left + right) / 2, y = (top + bottom) / 2;
  const hit = await page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y);
    return { inHint: Boolean(element?.closest?.('.vd-stage-notices')), tag: element?.tagName ?? '' };
  }, { x, y });
  assert.equal(hit.inHint, false, 'a pure hint must let pointer events through');
  const before = await page.evaluate(() => window.desktopTest.calls.length);
  await page.mouse.click(x, y);
  await page.waitForFunction(start => window.desktopTest.calls.slice(start)
    .some(call => call.operation === 'input' && call.event.kind === 'down'), before);
});

test('a slow phone swipe moves the pointer without an unintended click; a tap clicks', async t => {
  const page=await browser.newPage({viewport:{width:390,height:844}});
  t.after(()=>page.close());
  await page.goto(address+'/?mobile');
  await page.locator('.vd-surface img').waitFor();
  await waitForAutomaticControl(page);
  await page.evaluate(()=>{
    const element=document.querySelector('.vd-image-wrap');
    element.setPointerCapture=()=>{};element.hasPointerCapture=()=>false;
    const event=(type,x)=>element.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerType:'touch',pointerId:1,clientX:x,clientY:200}));
    event('pointerdown',100);
    for(let x=101;x<=110;x++) event('pointermove',x);
    event('pointerup',110);
  });
  await page.waitForFunction(()=>window.desktopTest.calls.some(call=>call.operation==='input' && call.event.kind==='move'));
  let inputs=await page.evaluate(()=>window.desktopTest.calls.filter(call=>call.operation==='input'));
  assert.equal(inputs.some(call=>['down','up'].includes(call.event.kind)),false);
  await page.evaluate(()=>{
    const element=document.querySelector('.vd-image-wrap');
    for(const type of ['pointerdown','pointerup']) element.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerType:'touch',pointerId:2,clientX:110,clientY:200}));
  });
  await page.waitForFunction(()=>window.desktopTest.calls.some(call=>call.operation==='input' && call.event.kind==='up'));
  inputs=await page.evaluate(()=>window.desktopTest.calls.filter(call=>call.operation==='input'));
  assert.deepEqual(inputs.filter(call=>['down','up'].includes(call.event.kind)).map(call=>call.event.kind),['down','up']);
});

test('a phone update notice does not cover the desktop fullscreen control',async t=>{
  const page=await browser.newPage({viewport:{width:390,height:844}});t.after(()=>page.close());
  await page.goto(address+'/?mobile&noFullscreen&banner');
  const button=page.getByRole('button',{name:'Fullscreen',exact:true});await button.waitFor();
  assert.equal(await button.evaluate(element=>{
    const box=element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
  }),true);
  assert.equal(await page.getByText('A Workbench update is ready.',{exact:true}).isVisible(),true);
  await button.click({timeout:2000});
  await showFullscreenControls(page);
});

test('a touch phone keeps its mouse buttons in a landscape layout',async t=>{
  const page=await browser.newPage({viewport:{width:844,height:390},hasTouch:true});t.after(()=>page.close());
  await page.goto(address+'/?noFullscreen');
  await page.getByRole('button',{name:'Fullscreen',exact:true}).waitFor();
  await showDesktopControls(page);
  assert.equal(await page.getByRole('button',{name:'Left click',exact:true}).count(),1);
  assert.equal(await page.getByRole('button',{name:'Right click',exact:true}).count(),1);
  await page.getByRole('button',{name:'Fullscreen',exact:true}).click();
  await showFullscreenControls(page);
  await page.getByRole('button',{name:'More',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'Left click',exact:true}).isVisible(),true);
});

test('the control dock is a compact draggable overlay that remembers its place', async t => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  t.after(() => page.close());
  await page.goto(address);
  await page.locator('.vd-surface img').waitFor();

  const stage = await page.locator('.vd-stage').boundingBox();
  const surface = await page.locator('.vd-surface').boundingBox();
  assert.ok(Math.abs(stage.height - surface.height) <= 1, 'the desktop surface must fill the stage without reserving toolbar space');
  assert.ok(Math.abs(stage.width - surface.width) <= 1);

  await showDesktopControls(page);
  let panel = await page.locator('.vd-dock-panel').boundingBox();
  let pill = await page.locator('.vd-dock-pill').boundingBox();
  assert.ok(panel.width <= 441, `panel should stay narrow, got ${panel.width}`);
  assert.ok(panel.width < stage.width * 0.34, 'the panel must not span the desktop like the old toolbar');
  assert.ok(panel.height < 220, `panel should stay short, got ${panel.height}`);
  assert.ok(pill.width <= 120 && pill.height <= 36, `collapsed pill must stay small, got ${pill.width}x${pill.height}`);

  let startX = pill.x + 18, startY = pill.y + pill.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(stage.x + 20, stage.y + 30, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(120);
  pill = await page.locator('.vd-dock-pill').boundingBox();
  panel = await page.locator('.vd-dock-panel').boundingBox();
  assert.ok(Math.abs(pill.x - (stage.x + 8)) <= 2, 'pill should dock to the left edge');
  assert.ok(Math.abs(pill.y - (stage.y + 8)) <= 2, 'pill should dock to the top edge');
  assert.ok(panel.x >= stage.x + 7 && panel.y >= stage.y + 7, 'panel must stay inside the stage');
  assert.ok(panel.x + panel.width <= stage.x + stage.width - 7, 'panel must stay inside the stage horizontally');
  assert.ok(panel.y + panel.height <= stage.y + stage.height - 7, 'panel must stay inside the stage vertically');

  const stored = await page.evaluate(() => Object.entries(localStorage)
    .filter(([key]) => key.includes('desktop-controls')).map(([, value]) => JSON.parse(value)));
  assert.equal(stored.length, 1);
  assert.ok(stored[0].x < 0.1 && stored[0].y < 0.1, 'the dropped position is stored as a normalized point');

  await page.reload();
  await page.locator('.vd-surface img').waitFor();
  await showDesktopControls(page);
  const restored = await page.locator('.vd-dock-pill').boundingBox();
  assert.ok(Math.abs(restored.x - pill.x) <= 2 && Math.abs(restored.y - pill.y) <= 2,
    `position must survive a reload, expected ${JSON.stringify(pill)}, got ${JSON.stringify(restored)}`);

  startX = restored.x + 18; startY = restored.y + restored.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(stage.x + stage.width - 20, stage.y + stage.height - 30, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(120);
  pill = await page.locator('.vd-dock-pill').boundingBox();
  panel = await page.locator('.vd-dock-panel').boundingBox();
  assert.ok(Math.abs((pill.x + pill.width) - (stage.x + stage.width - 8)) <= 2, 'pill should dock to the right edge');
  assert.ok(Math.abs((pill.y + pill.height) - (stage.y + stage.height - 8)) <= 2, 'pill should dock to the bottom edge');
  assert.ok(panel.x >= stage.x + 7 && panel.y >= stage.y + 7, 'flipped panel must stay inside the stage');
  assert.ok(panel.x + panel.width <= stage.x + stage.width - 7, 'flipped panel must stay inside the stage horizontally');
  assert.ok(panel.y + panel.height <= stage.y + stage.height - 7, 'flipped panel must stay inside the stage vertically');

  await page.getByRole('button', { name: 'Reset control position' }).click();
  await page.waitForTimeout(120);
  const reset = await page.locator('.vd-dock-pill').boundingBox();
  assert.ok(Math.abs((reset.x + reset.width) - (stage.x + stage.width - 8)) <= 2, 'reset returns to the default bottom-right corner');
  assert.ok(reset.y + reset.height <= stage.y + stage.height - 8 && reset.y + reset.height >= stage.y + stage.height - 60);
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(key => key.includes('desktop-controls')).length), 0);

  await page.mouse.click(stage.x + stage.width / 2, stage.y + stage.height * 0.75);
  await page.waitForTimeout(120);
  assert.equal(await page.locator('.vd-dock-panel').count(), 0, 'a desktop click puts the panel away so input has priority');
  assert.equal(await page.locator('.vd-dock-pill').isVisible(), true);

  await showDesktopControls(page);
  await page.getByRole('button', { name: 'Pin controls' }).click();
  await page.mouse.click(stage.x + stage.width / 2, stage.y + stage.height * 0.75);
  await page.waitForTimeout(120);
  assert.equal(await page.locator('.vd-dock-panel').isVisible(), true, 'a pinned panel stays open');

  const before = await page.locator('.vd-dock-pill').boundingBox();
  await page.getByRole('button', { name: 'Move controls' }).focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(100);
  const after = await page.locator('.vd-dock-pill').boundingBox();
  assert.ok(Math.abs(after.x - before.x + 8) <= 1 && Math.abs(after.y - before.y + 8) <= 1,
    'keyboard arrows nudge the dock for users who cannot drag');
});

test('a held touch drag survives the dock opening and only ends with the drop control', async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  await page.goto(address + '/?mobile');
  await page.locator('.vd-surface img').waitFor();
  await waitForAutomaticControl(page);
  await showDesktopControls(page);
  const image = await page.locator('.vd-surface img').boundingBox();
  const start = await page.evaluate(() => window.desktopTest.calls.length);

  await page.getByRole('button', { name: 'Drag', exact: true }).click();
  await page.waitForFunction(() => window.desktopTest.calls.some(call => call.operation === 'input' && call.event.kind === 'down'));

  await page.locator('.vd-fullscreen-handle').click();
  await page.locator('.vd-dock-panel').waitFor({ state: 'detached' });
  await page.locator('.vd-fullscreen-handle').click();
  await page.locator('.vd-dock-panel').waitFor({ state: 'visible' });

  await page.mouse.move(image.x + image.width * .35, image.y + image.height * .4);
  await page.mouse.move(image.x + image.width * .55, image.y + image.height * .55, { steps: 6 });
  await page.waitForFunction(() => window.desktopTest.calls.some(call => call.operation === 'input' && call.event.kind === 'move'));

  await page.locator('.vd-surface').evaluate(element => element.focus());
  await page.getByRole('button', { name: 'Drop', exact: true }).click();
  await page.waitForFunction(() => window.desktopTest.calls.some(call => call.operation === 'input' && call.event.kind === 'up'));

  const events = await page.evaluate(from => window.desktopTest.calls.slice(from)
    .filter(call => call.operation === 'input').map(call => call.event.kind), start);
  const held = events.slice(events.indexOf('down'));
  assert.deepEqual(held.filter(kind => kind === 'reset'), [],
    'opening the dock or dropping must not release the held remote button: ' + events.join(','));
  assert.deepEqual(events.filter(kind => kind === 'down'), ['down'], events.join(','));
  assert.equal(events.at(-1), 'up', events.join(','));
  await page.getByRole('button', { name: 'Drag', exact: true }).waitFor({ state: 'visible', timeout: 2000 });
  assert.equal(await page.getByRole('button', { name: 'Drag', exact: true }).getAttribute('aria-pressed'), 'false',
    'the control returns to its idle state after the drop');
});

test('the display menu stays inside the desktop stage and follows a moved dock', async t => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  t.after(() => page.close());
  await page.goto(address + '/?fourDisplays');
  await page.locator('.vd-surface img').waitFor();
  await waitForAutomaticControl(page);
  const stage = await page.locator('.vd-stage').boundingBox();
  await showDesktopControls(page);
  await page.locator('.vd-display-picker > summary').click();
  await page.locator('.vd-display-menu').waitFor({ state: 'visible' });
  await page.waitForTimeout(150);

  const inspect = async label => {
    const menu = await page.locator('.vd-display-menu').boundingBox();
    assert.ok(menu.x >= stage.x + 4 && menu.x + menu.width <= stage.x + stage.width - 4,
      `${label}: the menu must not be clipped horizontally, menu ${JSON.stringify(menu)} stage ${JSON.stringify(stage)}`);
    assert.ok(menu.y >= stage.y + 4 && menu.y + menu.height <= stage.y + stage.height - 4,
      `${label}: the menu must not be clipped vertically, menu ${JSON.stringify(menu)} stage ${JSON.stringify(stage)}`);
    assert.equal(await page.locator('.vd-display-menu-header button').isVisible(), true,
      `${label}: the menu header must stay reachable`);
    assert.equal(await page.locator('.vd-display-menu').evaluate(element => {
      const box = element.getBoundingClientRect();
      const target = document.elementFromPoint(box.x + box.width - 24, box.y + box.height - 24);
      return Boolean(target && element.contains(target));
    }), true, `${label}: the menu must own its own hit targets`);
    return menu;
  };

  await inspect('bottom-right dock');
  const pill = await page.locator('.vd-dock-pill').boundingBox();
  await page.mouse.move(pill.x + 18, pill.y + pill.height / 2);
  await page.mouse.down();
  await page.mouse.move(stage.x + stage.width * .3, stage.y + stage.height * .3, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  const menu = await inspect('after moving the dock');
  const summary = await page.locator('.vd-display-picker > summary').boundingBox();
  assert.ok(menu.y >= summary.y + summary.height,
    `the menu must re-place itself below the picker once there is room: ${JSON.stringify(menu)} vs ${JSON.stringify(summary)}`);

  // A fast flick into the bottom-right corner: the dock only reaches its final snapped
  // place on release, so the menu must be re-placed from that position without any
  // further mouse movement.
  const flicked = await page.locator('.vd-dock-pill').boundingBox();
  const grabX = flicked.x + 18, grabY = flicked.y + flicked.height / 2;
  const maxLeft = stage.x + stage.width - flicked.width - 8;
  const maxTop = stage.y + stage.height - flicked.height - 8;
  await page.mouse.move(grabX, grabY);
  await page.mouse.down();
  await page.mouse.move(maxLeft - 10 + 18, maxTop - 10 + flicked.height / 2);
  await page.mouse.up();
  await page.waitForTimeout(250);
  const docked = await page.locator('.vd-dock-pill').boundingBox();
  assert.ok(Math.abs(docked.x + docked.width - (stage.x + stage.width - 8)) <= 2,
    `the drop must snap the dock into the right edge: ${JSON.stringify(docked)}`);
  assert.ok(Math.abs(docked.y + docked.height - (stage.y + stage.height - 8)) <= 2,
    `the drop must snap the dock into the bottom edge: ${JSON.stringify(docked)}`);
  await inspect('after the dock snapped into the corner without another move');
  await page.locator('.vd-display-menu-header button').click();
  await page.locator('.vd-display-menu').waitFor({ state: 'detached' });
});

test('the control dock fits a phone viewport and keeps the composer compact', async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  await page.goto(address + '/?mobile');
  await page.locator('.vd-surface img').waitFor();
  const stage = await page.locator('.vd-stage').boundingBox();

  await page.mouse.click(stage.x + stage.width / 2, stage.y + stage.height * 0.3);
  await page.waitForTimeout(150);
  let pill = await page.locator('.vd-dock-pill').boundingBox();
  assert.ok(pill.width <= 130 && pill.height <= 48, `phone pill must stay small, got ${pill.width}x${pill.height}`);
  assert.ok(pill.x >= 0 && pill.y >= 0 && pill.x + pill.width <= 390 && pill.y + pill.height <= 844);

  await showDesktopControls(page);
  let panel = await page.locator('.vd-dock-panel').boundingBox();
  assert.ok(panel.width <= stage.width, `panel ${panel.width} must fit the ${stage.width}px stage`);
  assert.ok(panel.x >= 0 && panel.x + panel.width <= 390, 'panel must not leave the screen horizontally');
  assert.ok(panel.y >= 0 && panel.y + panel.height <= 844, 'panel must not leave the screen vertically');
  assert.ok(panel.height < 320, `phone panel should stay compact, got ${panel.height}`);

  await page.getByRole('button', { name: 'Type text', exact: true }).click();
  const composer = await page.locator('.vd-dock-panel textarea').boundingBox();
  assert.ok(composer.width <= panel.width - 12, 'the composer follows the panel width instead of the screen width');
  panel = await page.locator('.vd-dock-panel').boundingBox();
  assert.ok(panel.y + panel.height <= 844, 'opening the composer must keep the panel on screen');

  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.locator('.vd-dock-extra').waitFor({ state: 'visible' });
  await page.waitForTimeout(120);
  panel = await page.locator('.vd-dock-panel').boundingBox();
  assert.ok(panel.y + panel.height <= 844, 'expanded details must stay on screen or scroll inside the panel');

  const grip = await page.locator('.vd-dock-toggle').boundingBox();
  await page.mouse.move(grip.x + 14, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(stage.x + 20, stage.y + 30, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(120);
  pill = await page.locator('.vd-dock-pill').boundingBox();
  panel = await page.locator('.vd-dock-panel').boundingBox();
  assert.ok(Math.abs(pill.x - (stage.x + 8)) <= 2 && Math.abs(pill.y - (stage.y + 8)) <= 2,
    `phone pill should reach the top-left corner, got ${JSON.stringify(pill)}`);
  assert.ok(panel.x >= 0 && panel.x + panel.width <= 390 && panel.y >= 0 && panel.y + panel.height <= 844,
    'the panel remains reachable after dragging to the top-left corner');
});


// ---------------------------------------------------------------------------
// Control panel grid
//
// The dock used to wrap: the icon group fell onto a second, mostly empty line
// while the display picker (48px) stood taller than its 28-32px neighbours, so
// every row had its own height and the bottom row looked shoved out of the
// rounded card. These assertions describe the layout we want instead: one
// control height, one gap, rows that share a baseline, and every control inside
// the panel's padding box.
// ---------------------------------------------------------------------------

async function openDockAt(page, query = '') {
  await page.goto(address + '/' + query);
  await page.locator('.vd-surface img').waitFor();
  await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
  await page.waitForFunction(() => Boolean(document.fullscreenElement));
  const handle = page.locator('.vd-fullscreen-handle');
  await handle.waitFor({ timeout: 3000 });
  if (await handle.getAttribute('aria-expanded') !== 'true') await handle.click();
  await page.locator('.vd-dock-panel').waitFor({ state: 'visible', timeout: 3000 });
  await page.waitForTimeout(120);
}

function dockGrid(page) {
  return page.evaluate(() => {
    const panel = document.querySelector('.vd-dock-panel');
    const style = getComputedStyle(panel);
    const box = panel.getBoundingClientRect();
    const pad = { left: parseFloat(style.paddingLeft), right: parseFloat(style.paddingRight),
      top: parseFloat(style.paddingTop), bottom: parseFloat(style.paddingBottom) };
    const round = value => Math.round(value * 100) / 100;
    const controls = [...panel.querySelectorAll('button,select,.vd-display-picker>summary')]
      .filter(element => !element.closest('.vd-dock-extra') && !element.closest('dialog'))
      .map(element => {
        const rect = element.getBoundingClientRect();
        return {
          label: (element.getAttribute('aria-label') || element.textContent || '').trim().slice(0, 24),
          x: round(rect.x - box.x), y: round(rect.y - box.y), right: round(rect.right - box.x),
          bottom: round(rect.bottom - box.y), width: round(rect.width), height: round(rect.height),
        };
      });
    return {
      width: round(box.width), height: round(box.height), pad, controls,
      scrollWidth: panel.scrollWidth, clientWidth: panel.clientWidth,
    };
  });
}

function gridRows(grid) {
  const rows = new Map();
  for (const control of grid.controls) {
    const key = Math.round(control.y);
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key).push(control);
  }
  return [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([y, items]) => ({ y, items }));
}

function assertDockGrid(grid, label) {
  const rows = gridRows(grid);
  const pad = grid.pad;
  assert.ok(grid.scrollWidth <= grid.clientWidth,
    label + ': the panel must not scroll sideways, ' + grid.scrollWidth + ' > ' + grid.clientWidth);
  for (const control of grid.controls) {
    assert.ok(control.x >= pad.left - 0.5, label + ': ' + control.label + ' starts before the panel padding (' + control.x + ' < ' + pad.left + ')');
    assert.ok(control.right <= grid.width - pad.right + 0.5,
      label + ': ' + control.label + ' runs past the right padding (' + control.right + ' > ' + (grid.width - pad.right) + ')');
    assert.ok(control.bottom <= grid.height - pad.bottom + 0.5,
      label + ': ' + control.label + ' runs past the bottom padding (' + control.bottom + ' > ' + (grid.height - pad.bottom) + ')');
    assert.ok(control.y >= pad.top - 0.5, label + ': ' + control.label + ' starts above the top padding (' + control.y + ')');
  }
  for (const row of rows) {
    const heights = row.items.map(item => item.height);
    const tops = row.items.map(item => item.y);
    const bottoms = row.items.map(item => item.bottom);
    assert.ok(Math.max(...heights) - Math.min(...heights) <= 0.6,
      label + ': row at ' + row.y + ' mixes heights ' + heights.join('/'));
    assert.ok(Math.max(...tops) - Math.min(...tops) <= 0.6 && Math.max(...bottoms) - Math.min(...bottoms) <= 0.6,
      label + ': row at ' + row.y + ' does not share a baseline');
    for (let index = 1; index < row.items.length; index += 1) {
      assert.ok(row.items[index].x >= row.items[index - 1].right - 0.5,
        label + ': ' + row.items[index].label + ' overlaps ' + row.items[index - 1].label);
    }
  }
  const pitch = rows[0].items[0].height + 6;
  for (let index = 1; index < rows.length; index += 1) {
    assert.ok(Math.abs((rows[index].y - rows[index - 1].y) - pitch) <= 0.6,
      label + ': rows are unevenly spaced, expected ' + pitch + ', got ' + (rows[index].y - rows[index - 1].y));
  }
  return rows;
}

test('the control panel keeps one aligned grid inside its padding at every desktop width', async () => {
  // 1920/1440/1280/1024 at 100%, plus the widths a 125% and 150% browser zoom
  // leave behind on the same screens.
  for (const width of [1920, 1536, 1440, 1280, 1152, 1024, 960, 819, 683]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await openDockAt(page, '?fourDisplays');
      const rows = assertDockGrid(await dockGrid(page), width + 'px');
      assert.ok(rows.length >= 2, width + 'px: the panel should stack its nav and its actions');
      assert.equal(rows[0].items.length, 7, width + 'px: the nav row holds the grip, the display picker and the icon group');
    } finally {
      await page.close();
    }
  }
});

test('a phone-width panel stacks the icon group instead of squeezing the display picker', async () => {
  for (const width of [390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 780 }, hasTouch: true });
    try {
      await openDockAt(page, '?mobile');
      const rows = assertDockGrid(await dockGrid(page), width + 'px');
      const iconRow = rows.find(row => row.items.some(item => item.label === 'More'));
      const icons = iconRow.items.filter(item => ['More', 'Pin controls', 'Reset control position'].includes(item.label));
      const mouse = rows.at(-1).items;
      assert.equal(icons.length, 3, width + 'px: the icon group stays on one row');
      assert.equal(mouse.length, 3, width + 'px: the mouse buttons stay on one row');
      assert.ok(Math.max(...icons.map(item => item.width)) - Math.min(...icons.map(item => item.width)) <= 0.6,
        width + 'px: the icon group should split its row evenly, got ' + icons.map(item => item.width).join('/'));
      if (iconRow !== rows[0]) {
        // Stacked: the icon group takes over the column system shared with the mouse row.
        assert.deepEqual(
          icons.map(item => Math.round(item.x)),
          mouse.map(item => Math.round(item.x)),
          width + 'px: the icon group and the mouse buttons should share one column system');
      }
    } finally {
      await page.close();
    }
  }
});

test('phone landscape and portrait keep the dock compact with finger-friendly tap targets', async () => {
  for (const item of [
    { label: 'phone landscape', width: 844, height: 390, maxWidth: 340, maxAreaPct: 22 },
    { label: 'phone portrait', width: 390, height: 844, maxWidth: 344, maxAreaPct: 22 },
  ]) {
    const page = await browser.newPage({ viewport: { width: item.width, height: item.height }, hasTouch: true });
    try {
      await openDockAt(page, '?fourDisplays&mobile');
      const grid = await dockGrid(page);
      const rows = assertDockGrid(grid, item.label);
      const pill = await page.locator('.vd-dock-pill').boundingBox();
      const summary = await page.locator('.vd-display-picker > summary').boundingBox();
      const action = await page.locator('.vd-dock-actions > button').first().boundingBox();
      const areaPct = (grid.width * grid.height) / (item.width * item.height) * 100;
      assert.equal(rows[0].items.length, 7, item.label + ': top bar stays on one sleek row');
      assert.ok(grid.width <= item.maxWidth, `${item.label}: panel width ${grid.width} exceeds ${item.maxWidth}`);
      assert.ok(areaPct <= item.maxAreaPct, `${item.label}: panel area ${areaPct.toFixed(1)}% exceeds ${item.maxAreaPct}%`);
      assert.ok(summary.height >= 36 && summary.height <= 42, `${item.label}: single-line display picker height ${summary.height}`);
      assert.ok(action.height >= 36 && action.height <= 42, `${item.label}: finger-friendly button height ${action.height}`);
      assert.ok(pill.height <= 40, `${item.label}: collapsed pill height ${pill.height}`);
    } finally {
      await page.close();
    }
  }
});

test('the display picker previews keep their 16:9 size in the dock and in the phone sheet', async () => {
  // The one control height belongs to the dock grid. The picker menu is rendered
  // inside the panel too, so a blanket `height` rule used to squash every 16:9
  // preview (and its tap target) down to one control row.
  for (const item of [
    { label: '1440px dock', width: 1440, height: 900, query: '?fourDisplays', touch: false },
    { label: '390px sheet', width: 390, height: 780, query: '?mobile', touch: true },
  ]) {
    const page = await browser.newPage({ viewport: { width: item.width, height: item.height }, hasTouch: item.touch });
    try {
      await openDockAt(page, item.query);
      await page.locator('.vd-dock-nav .vd-display-picker>summary').click();
      await page.locator('.vd-display-open').first().waitFor({ state: 'visible' });
      await page.waitForTimeout(120);
      const menu = await page.evaluate(() => {
        const visible = element => element.getBoundingClientRect().width > 0;
        const previews = [...document.querySelectorAll('.vd-display-open')].filter(visible).map(element => {
          const rect = element.getBoundingClientRect();
          const picture = element.querySelector('.vd-display-thumbnail');
          return { w: rect.width, h: rect.height, picture: picture ? picture.getBoundingClientRect().height : 0 };
        });
        const controls = [...document.querySelectorAll('.vd-display-menu button, .vd-display-menu select, .vd-display-menu label')]
          .filter(visible).map(element => Math.round(element.getBoundingClientRect().height * 10) / 10);
        return { previews, controls };
      });
      assert.ok(menu.previews.length > 0, item.label + ': the picker should show its previews');
      for (const preview of menu.previews) {
        assert.ok(Math.abs(preview.h - preview.w * 9 / 16) <= 1,
          item.label + ': a preview must keep its 16:9 shape, got ' + preview.w + 'x' + preview.h);
        assert.ok(preview.h >= 90, item.label + ': a preview must not collapse into a control row, got ' + preview.h);
        if (preview.picture) {
          assert.ok(preview.picture <= preview.h + 0.5,
            item.label + ': the picture must fit inside its preview button, ' + preview.picture + ' > ' + preview.h);
        }
      }
      assert.ok(Math.min(...menu.controls) >= 32,
        item.label + ': no picker control may shrink below its 32px click area, got ' + menu.controls.join('/'));
    } finally {
      await page.close();
    }
  }
});
test('the keyboard still walks the panel in its original order', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, hasTouch: true });
  try {
    await openDockAt(page, '?fourDisplays');
    await page.getByRole('button', { name: 'Move controls' }).focus();
    const order = [];
    for (let step = 0; step < 14; step += 1) {
      order.push(await page.evaluate(() => {
        const active = document.activeElement;
        return active ? (active.getAttribute('aria-label') || active.textContent || '').trim().slice(0, 24) : '';
      }));
      await page.keyboard.press('Tab');
    }
    const at = label => order.findIndex(entry => entry.startsWith(label));
    assert.equal(order[0], 'Move controls', 'the grip is still the first stop');
    assert.ok(at('Previous display') > 0 && at('Previous display') < at('Type text'));
    assert.ok(at('Type text') < at('More'),
      'the action buttons must stay ahead of the icon group in the tab order: ' + order.join(' | '));
    assert.ok(at('Reset control position') < at('Left click'),
      'the mouse buttons keep following the icon group: ' + order.join(' | '));
  } finally {
    await page.close();
  }
});

test('the desktop panel swaps the on-screen mouse buttons for one-click shortcuts', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await openDockAt(page);
    await waitForAutomaticControl(page);
    assert.equal(await page.locator('.vd-touch-controls').count(), 0,
      'a desktop browser must not spend a row on the on-screen mouse buttons');
    const quick = page.locator('.vd-quick-actions');
    await quick.waitFor();
    assert.deepEqual(
      await quick.locator('button').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))),
      ['Alt + Tab', 'Win + L', 'Win + D', 'Alt + F4', 'Ctrl+Shift+Esc',
        'Ctrl + C', 'Ctrl + V', 'Page ↑', 'Page ↓']);
    assert.deepEqual(await quick.locator('button').evaluateAll(nodes => nodes
      .filter(node => node.scrollWidth > node.clientWidth + 1)
      .map(node => node.textContent)), [], 'every quick label fits its button');
    assert.equal(await page.evaluate(() => {
      const panel = document.querySelector('.vd-dock-panel');
      const panelBox = panel.getBoundingClientRect();
      return [...document.querySelectorAll('.vd-quick-actions button')].every(button => {
        const box = button.getBoundingClientRect();
        const inside = box.left >= panelBox.left - 1 && box.right <= panelBox.right + 1
          && box.top >= panelBox.top - 1 && box.bottom <= panelBox.bottom + 1;
        return inside && button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      });
    }), true, 'every quick action stays inside the panel and is hit-testable');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      0, 'the quick row does not widen the page');
    await page.getByRole('button', { name: 'Alt + Tab', exact: true }).click();
    await page.waitForFunction(() => window.desktopTest.calls.some(call => call.operation === 'input'
      && call.event?.kind === 'key_down' && call.event?.key === 'AltLeft'));
    await page.getByRole('button', { name: 'Page ↓', exact: true }).click();
    await page.waitForFunction(() => window.desktopTest.calls.some(call => call.operation === 'input'
      && call.event?.kind === 'key_down' && call.event?.key === 'PageDown'));
    assert.ok(await page.evaluate(() => window.desktopTest.calls.filter(call => call.operation === 'input')
      .some(call => call.event?.kind === 'key_up' && call.event?.key === 'PageDown')),
      'paging releases the key so it cannot stay stuck');
  } finally {
    await page.close();
  }
});

test('a touchscreen laptop with a trackpad gets the desktop row, not the touch buttons', async () => {
  // The boss's machine: the screen accepts touch (maxTouchPoints > 0) but it is
  // used with a trackpad, so the primary pointer is fine. Emulate that by
  // giving the page touch points and a fine pointer at the same time.
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, hasTouch: true });
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    const fake = query => ({
      matches: !/coarse/.test(query), media: query, onchange: null,
      addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
      dispatchEvent: () => false,
    });
    window.matchMedia = query => (/(pointer|hover)/.test(query) ? fake(query) : real(query));
  });
  try {
    await openDockAt(page);
    assert.equal(await page.evaluate(() => navigator.maxTouchPoints > 0), true,
      'the machine really has touch points, like a touchscreen laptop');
    assert.equal(await page.locator('.vd-touch-controls').count(), 0,
      'a fine pointer means the panel is used with a mouse, so the touch row goes away');
    assert.equal(await page.locator('.vd-quick-actions button').count(), 9,
      'and the one-click row takes its place');
  } finally {
    await page.close();
  }
});

test('a shortcut whose receipt is lost says it may have run instead of asking for a retry', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await openDockAt(page, '?loseKeyAck');
    await page.getByRole('button', { name: 'Page ↓', exact: true }).click();
    // Either notice is enough to finish the wait, so an unpatched panel fails on the text itself.
    await page.waitForFunction(() => /could not be confirmed|Text was not sent/.test(document.querySelector('.vd-dock-panel')?.textContent || ''), null, { timeout: 5000 });
    const panel = await page.locator('.vd-dock-panel').textContent();
    assert.ok(panel.includes('Execution could not be confirmed due to a connection interruption.'),
      'a lost receipt must say the key may already have reached the target: ' + panel);
    assert.ok(panel.includes('It was not replayed automatically.'),
      'and must not invite a blind retry: ' + panel);
    assert.ok(!panel.includes('Text was not sent'),
      'claiming nothing was sent would double-press an executed shortcut: ' + panel);
    const downs = await page.evaluate(() => window.desktopTest.calls
      .filter(call => call.operation === 'input' && call.event.kind === 'key_down' && call.event.key === 'PageDown').length);
    assert.equal(downs, 1, 'the key reached the target once and is never replayed');
    assert.ok(!/send again|try again|retry/i.test(panel),
      'and the panel never tells the user to repeat a shortcut that may have run: ' + panel);
  } finally {
    await page.close();
  }
});


test('a locked screen is named as locked and the tier limit is explained', async t => {
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
  t.after(() => page.close());
  await page.goto(address);
  await page.locator('.vd-surface img').waitFor();
  const statusLine = page.locator('.vd-connection > span');
  await page.waitForFunction(() => document.querySelector('.vd-connection > span')?.textContent.trim() === 'Connected');
  await page.evaluate(() => window.desktopTest.setFrameLocked(true));
  await page.waitForFunction(() => document.querySelector('.vd-connection > span')?.textContent.trim() === 'Screen locked');
  assert.equal((await statusLine.innerText()).trim(), 'Screen locked',
    'a 423 must read as the screen being locked, never as a failed connection');
  await showMoreControls(page);
  const reason = page.locator('[data-engine-reason="turbo-unavailable"]');
  await reason.waitFor({ state: 'visible' });
  assert.match((await reason.innerText()).trim(), /Turbo Tiles/,
    'the selector must say why the higher tier cannot be offered');
  if (process.env.HASHI_DESKTOP_LOCKED_SCREENSHOT) {
    await page.screenshot({ path: process.env.HASHI_DESKTOP_LOCKED_SCREENSHOT });
  }
  await page.evaluate(() => window.desktopTest.setFrameLocked(false));
  await page.waitForFunction(() => document.querySelector('.vd-connection > span')?.textContent.trim() === 'Connected');
});
