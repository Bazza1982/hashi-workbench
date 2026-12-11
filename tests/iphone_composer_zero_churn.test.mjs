import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { webkit, expect } from '@playwright/test';

// iPhone Safari regression for the composer. The native UIKit input session
// (Pinyin candidates, autocorrection) survives typing only while nothing
// relayouts the page or the field, so this suite asserts the shipped surface
// writes *nothing* to the page or the composer while the keyboard owns it:
// no --mobile-viewport-* writes, no field box writes, no value rewrites.
const bundled = await build({
  entryPoints: [fileURLToPath(new URL('./fixtures/iphoneComposerZeroChurn.jsx', import.meta.url))],
  bundle: true, write: false, outdir: 'bundle', format: 'esm', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
});
const js = bundled.outputFiles.find(file => file.path.endsWith('.js')).contents;
const css = bundled.outputFiles.find(file => file.path.endsWith('.css')).contents;
const server = http.createServer((req, res) => {
  if (req.url === '/bundle.js') {
    res.setHeader('Content-Type', 'text/javascript');
    res.end(js);
  } else if (req.url === '/bundle.css') {
    res.setHeader('Content-Type', 'text/css');
    res.end(css);
  } else {
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
      + '<link rel="stylesheet" href="/bundle.css"><div id="root"></div>'
      + '<script type="module" src="/bundle.js"></script>');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
test.after(() => new Promise(resolve => server.close(resolve)));
const address = 'http://127.0.0.1:' + server.address().port;

async function open(t) {
  const browser = await webkit.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const viewport = new EventTarget();
    Object.assign(viewport, { height: 844, offsetTop: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  });
  await page.goto(address + '/#wb/chats/ime-fixture');
  await page.locator('.composer-field textarea').waitFor();
  page.errors = errors;
  return page;
}

// Counts every write the page makes to the layout root, the field box and the
// field value. A native keystroke never goes through these paths, so any count
// above zero is the app stepping on the input session.
async function watchForWrites(page) {
  await page.evaluate(() => {
    const textarea = document.querySelector('.composer-field textarea');
    const app = document.querySelector('.app');
    const doc = document.documentElement;
    window.__writes = { documentStyle: 0, appStyle: 0, fieldStyle: 0, fieldValue: 0 };
    const owner = new Map();
    for (const [node, key] of [[doc, 'documentStyle'], [app, 'appStyle'], [textarea, 'fieldStyle']]) {
      owner.set(node.style, key);
      new MutationObserver(records => {
        window.__writes[key] += records.length;
      }).observe(node, { attributes: true, attributeFilter: ['style'] });
    }
    const countFor = style => {
      const key = owner.get(style);
      if (key) window.__writes[key] += 1;
    };
    // Mutations above catch `style.height = ...`; the CSSOM methods are not
    // attribute writes on their own, so count those calls separately.
    const proto = CSSStyleDeclaration.prototype;
    for (const method of ['setProperty', 'removeProperty']) {
      const original = proto[method];
      proto[method] = function patched(...args) {
        countFor(this);
        return original.apply(this, args);
      };
    }
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    Object.defineProperty(textarea, 'value', {
      configurable: true,
      get() { return descriptor.get.call(this); },
      set(next) { window.__writes.fieldValue += 1; descriptor.set.call(this, next); },
    });
  });
}

const textWidth = node => {
  const style = getComputedStyle(node);
  return node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
};

test('webkit: focus and typing write nothing to the page or the field', async t => {
  const page = await open(t);
  const composer = page.locator('.composer-field textarea');
  await watchForWrites(page);
  await composer.click();
  // 0ms - 2000ms after focus: the old 416ms relayout timer lived here.
  await page.waitForTimeout(2000);
  assert.deepEqual(await page.evaluate(() => window.__writes), {
    documentStyle: 0, appStyle: 0, fieldStyle: 0, fieldValue: 0,
  }, 'focusing the field must write nothing');

  await page.keyboard.type('wo xi huan zhe ge shu ru fa');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('second line while composing');
  await page.waitForTimeout(500);

  assert.deepEqual(await page.evaluate(() => window.__writes), {
    documentStyle: 0, appStyle: 0, fieldStyle: 0, fieldValue: 0,
  }, 'typing must not write the page, the field box or the field value');
  assert.equal(
    await composer.evaluate(node => node.value),
    'wo xi huan zhe ge shu ru fa\nsecond line while composing',
    'the native typing still lands in the field',
  );
  assert.deepEqual(
    await page.evaluate(() => [
      document.querySelector('.app').style.getPropertyValue('--mobile-viewport-height'),
      document.querySelector('.app').style.getPropertyValue('--mobile-viewport-top'),
      document.querySelector('.app').getAttribute('data-short-viewport'),
    ]),
    ['', '', null],
    'the container is never re-measured from script',
  );
  assert.deepEqual(page.errors, []);
});

test('webkit: the first character leaves the composer text width untouched', async t => {
  const page = await open(t);
  const composer = page.locator('.composer-field textarea');
  await composer.click();
  const before = await composer.evaluate(node => {
    const style = getComputedStyle(node);
    return node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  });
  await page.keyboard.type('w');
  await page.waitForTimeout(400);
  const after = await composer.evaluate(textWidth);
  assert.equal(after, before, 'typing the first character must not change the text width');
  assert.deepEqual(page.errors, []);
});

test('webkit: the composer keeps one box while eight lines scroll inside it', async t => {
  const page = await open(t);
  const composer = page.locator('.composer-field textarea');
  await composer.click();
  const boxBefore = await composer.evaluate(node => node.getBoundingClientRect().height);
  await composer.fill(Array.from({ length: 8 }, (_, index) => 'line ' + index).join('\n'));
  await page.waitForTimeout(600);
  const boxAfter = await composer.evaluate(node => node.getBoundingClientRect().height);
  assert.equal(boxAfter, boxBefore, 'eight lines must not resize the field');
  const overflow = await composer.evaluate(node => ({ scroll: node.scrollHeight, client: node.clientHeight }));
  assert.ok(overflow.scroll > overflow.client, 'the longer text scrolls inside the field instead of being clipped');
  await composer.blur();
  await page.waitForTimeout(600);
  assert.equal(
    await composer.evaluate(node => node.getBoundingClientRect().height), boxBefore,
    'leaving the field does not settle it to a different height either',
  );
  assert.deepEqual(page.errors, []);
});

test('webkit: a composition never relocates the page', async t => {
  const page = await open(t);
  const composer = page.locator('.composer-field textarea');
  await watchForWrites(page);
  await composer.click();
  await page.evaluate(() => {
    const node = document.querySelector('.composer-field textarea');
    node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    node.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'ni' }));
    node.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'ni hao' }));
    node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你好' }));
  });
  await page.waitForTimeout(1500);
  assert.deepEqual(await page.evaluate(() => window.__writes), {
    documentStyle: 0, appStyle: 0, fieldStyle: 0, fieldValue: 0,
  }, 'a composition must not write the page, the field box or the field value');
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA',
    'the field keeps the input session across the composition');
  assert.deepEqual(page.errors, []);
});

test('webkit: an applied edit still reaches the field', async t => {
  const page = await open(t);
  const composer = page.locator('.composer-field textarea');
  await composer.click();
  await page.keyboard.type('draft to clear');
  await expect(composer).toHaveValue('draft to clear');
  await page.locator('.composer-clear-toggle').click();
  await expect(composer).toHaveValue('', 'the clear action is application code and still writes the value');
  await page.waitForTimeout(600);
  await expect(composer).toHaveValue('');
  assert.deepEqual(page.errors, []);
});
