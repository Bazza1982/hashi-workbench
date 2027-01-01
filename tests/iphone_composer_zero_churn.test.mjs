import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { chromium, webkit, expect } from '@playwright/test';

// Clear/undo live in the expanded toolbar now: open it the way a person does.
async function expandComposer(page) {
  if (await page.locator('.panel.composer-expanded').count()) return;
  await page.locator('.composer-expand-toggle').click();
  await page.locator('.panel.composer-expanded').waitFor({ state: 'attached' });
}


// Let CSS size the mobile composer without script writes to the viewport,
// field style or native value during an iOS input session.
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

async function open(t, engine = webkit, mobile = true) {
  const browser = await engine.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext(mobile
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 900 } });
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

for (const [engine, mobile] of [[chromium, false], [webkit, false]]) {
  const limit = 4;
  test(engine.name() + ': desktop composer grows to ' + limit + ' lines, scrolls and shrinks', async t => {
    const page = await open(t, engine, mobile);
    const field = page.locator('.composer-field textarea');
    const measure = () => field.evaluate(node => {
      const panel = node.closest('.composer-layout');
      const bottom = selector => node.getBoundingClientRect().bottom
        - panel.querySelector(selector).getBoundingClientRect().bottom;
      return {
        height: node.offsetHeight, line: parseFloat(getComputedStyle(node).lineHeight),
        overflow: node.scrollHeight - node.clientHeight, scroll: node.scrollTop,
        width: node.offsetWidth,
        buttons: ['.attach-btn', '.send'].map(bottom),
      };
    });
    await field.click();
    await watchForWrites(page);
    await field.fill('first');
    const one = await measure();
    const toggle = page.locator('.composer-expand-toggle');
    assert.deepEqual(one.buttons, [0, 0]);
    await expect(toggle).toBeHidden({ timeout: 1000 });
    assert.equal(one.width, await page.locator('.composer-field').evaluate(el => el.clientWidth));
    for (const lines of [2, 3, 4, 5, 8, 4, 3, 2, 1]) {
      await field.fill(Array.from({ length: lines }, (_, i) => 'line ' + i).join('\n'));
      const box = await measure();
      assert.equal(box.height, one.height + (Math.min(lines, limit) - 1) * one.line, lines + ' lines');
      assert.equal(box.overflow > 0, lines > limit);
      assert.equal(box.width, one.width, 'revealing expand must not rewrap text');
      assert.equal(await toggle.isVisible(), lines >= 2);
      if (lines >= 2) {
        const expand = await toggle.boundingBox();
        const send = await page.locator('.controls-row .send').boundingBox();
        const text = await field.boundingBox();
        assert.ok(expand.x >= text.x + text.width - 1 && Math.abs(expand.y - text.y) <= 1);
        assert.ok(Math.abs(expand.x + expand.width - send.x - send.width) <= 1);
        assert.ok(expand.height >= 24 && expand.y + expand.height <= send.y);
      }
      assert.deepEqual(box.buttons, one.buttons, 'actions stay at the bottom');
    }
    await field.fill('line one\nline two');
    if (mobile) await toggle.tap();
    else await toggle.click();
    await expect(page.locator('.panel.composer-expanded')).toBeVisible();
    await expect(field).toHaveValue('line one\nline two');
    assert.deepEqual(await page.evaluate(() => window.fixture.sends), []);
    const collapse = page.locator('.composer-expanded-collapse');
    if (mobile) await collapse.tap();
    else await collapse.click();
    await field.fill('word '.repeat(mobile ? 50 : 200));
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    // Chromium can leave 2px of line leading below the caret.
    await expect.poll(async () => {
      const { overflow, scroll } = await measure();
      return Math.abs(overflow - scroll);
    }).toBeLessThanOrEqual(2);
    const wrapped = await measure();
    assert.equal(wrapped.height, one.height + (limit - 1) * one.line);
    await expect(toggle).toBeVisible();
    assert.ok(wrapped.scroll > 0, 'caret follows the last wrapped line');
    await field.blur();
    assert.equal((await measure()).height, wrapped.height);
    await field.fill('');
    assert.equal((await measure()).height, one.height);
    await expect(toggle).toBeHidden();
    assert.equal(await page.evaluate(() => window.__writes.fieldStyle), 0);
    assert.deepEqual(page.errors, []);
  });
}

test('webkit: a streaming reply defers chat height reads until composition settles', async t => {
  const page = await open(t);
  const field = page.locator('.composer-field textarea');
  await field.focus();
  await page.evaluate(() => {
    const chat = document.querySelector('.chat');
    const height = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight').get;
    window.fixture.heightReads = 0;
    Object.defineProperty(chat, 'clientHeight', { get() {
      window.fixture.heightReads++;
      return height.call(this);
    } });
    document.activeElement.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    window.fixture.setMessages([{ role: 'assistant', messageRef: 'reply', content: 'Streamed reply' }]);
  });
  await expect(page.locator('.chat')).toContainText('Streamed reply');
  // Let the message commit and the following ResizeObserver delivery both run.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => window.fixture.heightReads), 0);
  await field.evaluate(node => node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await expect.poll(() => page.evaluate(() => window.fixture.heightReads)).toBeGreaterThan(0);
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
  await composer.press('Shift+Enter');
  await expandComposer(page);
  await page.locator('.composer-clear-toggle').click();
  await expect(composer).toHaveValue('', 'the clear action is application code and still writes the value');
  await page.waitForTimeout(600);
  await expect(composer).toHaveValue('');
  assert.deepEqual(page.errors, []);
});


for (const [engine, name] of [[webkit, 'webkit'], [chromium, 'chromium']]) {
  test(name + ': mobile command selection and clear/undo do not refocus the composer', async t => {
    const page = await open(t, engine);
    const composer = page.locator('.composer-field textarea');
    await composer.fill('/te');
    await composer.evaluate(node => {
      window.composerFocusCalls = 0;
      const focus = node.focus.bind(node);
      node.focus = (...options) => { window.composerFocusCalls++; focus(...options); };
    });
    await page.getByRole('option', { name: /^\/telegram/ }).tap();
    await expect(composer).toHaveValue('/telegram ');
    assert.equal(await composer.evaluate(node => node.selectionEnd), '/telegram '.length);
    await composer.press('Shift+Enter');
    await expandComposer(page);
    await page.evaluate(() => { window.composerFocusCalls = 0; });
    await page.locator('.composer-clear-toggle').tap();
    await expect(composer).toHaveValue('');
    await expandComposer(page);
    await page.evaluate(() => { window.composerFocusCalls = 0; });
    await page.locator('.composer-clear-toggle').tap();
    await expect(composer).toHaveValue('/telegram \n');
    assert.equal(await composer.evaluate(node => node.selectionEnd), '/telegram \n'.length);
    await expect(composer).toBeFocused();
    await composer.blur();
    await expandComposer(page);
    await page.evaluate(() => { window.composerFocusCalls = 0; });
    await page.locator('.composer-clear-toggle').tap();
    await expandComposer(page);
    await page.evaluate(() => { window.composerFocusCalls = 0; });
    await page.locator('.composer-clear-toggle').tap();
    await expect(composer).toHaveValue('/telegram \n');
    await expect(composer).not.toBeFocused();
    assert.equal(await page.evaluate(() => window.composerFocusCalls), 0);
    assert.deepEqual(await page.evaluate(() => window.fixture.sends), []);
    assert.deepEqual(page.errors, []);
  });

  for (const inputFirst of [true, false]) {
    test(name + ': confirmed Pinyin survives immediate blur or Send (' + (inputFirst ? 'input first' : 'end first') + ')', async t => {
      const page = await open(t, engine);
      const composer = page.locator('.composer-field textarea');
      for (const send of [false, true]) {
        await composer.fill('abc');
        await composer.evaluate((node, { inputFirst, send }) => {
          const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
          const composition = (type, data) => node.dispatchEvent(new CompositionEvent(type, { bubbles: true, data }));
          const input = (value, data, inputType, isComposing) => {
            setValue.call(node, value);
            node.dispatchEvent(new InputEvent('input', { bubbles: true, data, inputType, isComposing }));
          };
          composition('compositionstart', '');
          composition('compositionupdate', 'pin');
          input('abcpin', 'pin', 'insertCompositionText', true);
          if (inputFirst) input('abc拼', '拼', 'insertText', false);
          else composition('compositionend', '拼');
          const button = document.querySelector('button.send');
          if (send) button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          node.blur();
          if (inputFirst) composition('compositionend', '拼');
          if (send) {
            button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
            button.click();
          }
          if (!inputFirst) input('abc拼', '拼', 'insertCompositionText', false);
        }, { inputFirst, send });
        if (send) {
          await expect.poll(() => page.evaluate(() => window.fixture.sends.map(item => item.text))).toEqual(['abc拼']);
          await expect(composer).toHaveValue('');
        } else {
          await expect.poll(() => page.evaluate(() => window.fixture.readDraft())).toBe('abc拼');
          await expect(composer).toHaveValue('abc拼');
        }
        await expect(composer).not.toBeFocused();
      }
      assert.deepEqual(page.errors, []);
    });
  }

  test(name + ': a blur-generated end does not send or save unselected Pinyin', async t => {
    const page = await open(t, engine);
    const composer = page.locator('.composer-field textarea');
    await composer.fill('abc');
    await composer.evaluate(node => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      setValue.call(node, 'abcpin');
      node.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'pin', inputType: 'insertCompositionText', isComposing: true }));
      node.blur();
      node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'pin' }));
      node.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'pin', inputType: 'insertText' }));
      document.querySelector('button.send').click();
    });
    assert.equal(await page.evaluate(() => window.fixture.readDraft()), 'abc');
    assert.deepEqual(await page.evaluate(() => window.fixture.sends), []);
    assert.deepEqual(page.errors, []);
  });
}

test('chromium: desktop keyboard command selection and clear/undo keep the composer focused', async t => {
  const page = await open(t, chromium, false);
  const composer = page.locator('.composer-field textarea');
  await composer.fill('/te');
  await expect(page.getByRole('option', { name: /^\/telegram/ })).toBeVisible();
  await composer.press('Enter');
  await expect(composer).toHaveValue('/telegram ');
  await expect(composer).toBeFocused();
  await composer.press('Shift+Enter');
  await expandComposer(page);
  await page.locator('.composer-clear-toggle').click();
  await expect(composer).toHaveValue('');
  await expect(composer).toBeFocused();
  await expandComposer(page);
  await page.locator('.composer-clear-toggle').click();
  await expect(composer).toHaveValue('/telegram \n');
  await expect(composer).toBeFocused();
  assert.deepEqual(await page.evaluate(() => window.fixture.sends), []);
});


test('chromium: a native IME selection followed by Send submits the committed text', async t => {
  const page = await open(t, chromium);
  const composer = page.locator('.composer-field textarea');
  const cdp = await page.context().newCDPSession(page);
  await composer.fill('abc');
  await composer.press('End');
  await composer.evaluate(node => {
    window.fixture.nativeComposition = false;
    node.addEventListener('compositionstart', event => { window.fixture.nativeComposition = event.isTrusted; }, { once: true });
  });
  await cdp.send('Input.imeSetComposition', { text: 'pin', selectionStart: 3, selectionEnd: 3 });
  await expect(composer).toHaveValue('abcpin');
  assert.equal(await page.evaluate(() => window.fixture.nativeComposition), true);
  await cdp.send('Input.insertText', { text: '拼' });
  await page.locator('button.send').tap();
  await expect.poll(() => page.evaluate(() => window.fixture.sends.map(item => item.text))).toEqual(['abc拼']);
  await expect(composer).toHaveValue('');
  assert.deepEqual(page.errors, []);
});


for (const action of ['tap Send', 'leave the field']) {
  test('chromium: unfinished native Pinyin stays out of the draft and send on ' + action, async t => {
    const page = await open(t, chromium);
    const composer = page.locator('.composer-field textarea');
    const cdp = await page.context().newCDPSession(page);
    await composer.fill('abc');
    await composer.press('End');
    await composer.evaluate(node => {
      window.fixture.nativeComposition = false;
      node.addEventListener('compositionstart', event => { window.fixture.nativeComposition = event.isTrusted; }, { once: true });
    });
    await cdp.send('Input.imeSetComposition', { text: 'pin', selectionStart: 3, selectionEnd: 3 });
    await expect(composer).toHaveValue('abcpin');
    assert.equal(await page.evaluate(() => window.fixture.nativeComposition), true);

    if (action === 'tap Send') await page.locator('button.send').tap();
    else await page.locator('main').tap({ position: { x: 20, y: 20 } });
    await expect(composer).not.toBeFocused();
    const settled = await page.evaluate(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
      return { draft: window.fixture.readDraft(), sends: window.fixture.sends };
    });
    assert.deepEqual(settled, { draft: 'abc', sends: [] });
    assert.deepEqual(page.errors, []);
  });
}

test('chromium: explicit native IME confirmation survives blur during compositionend', async t => {
  const page = await open(t, chromium);
  const composer = page.locator('.composer-field textarea');
  const cdp = await page.context().newCDPSession(page);
  for (const confirmed of ['拼', 'pin']) {
    await composer.fill('abc');
    await composer.press('End');
    await cdp.send('Input.imeSetComposition', { text: 'pin', selectionStart: 3, selectionEnd: 3 });
    await expect(composer).toHaveValue('abcpin');
    await composer.evaluate(node => {
      node.addEventListener('compositionend', () => node.blur(), { once: true });
    });
    await cdp.send('Input.insertText', { text: confirmed });
    await expect(composer).not.toBeFocused();
    await expect.poll(() => page.evaluate(() => window.fixture.readDraft())).toBe('abc' + confirmed);
  }
  assert.deepEqual(page.errors, []);
});

test('chromium: an apostrophe added by native confirmation confirms the draft through blur', async t => {
  const page = await open(t, chromium);
  const composer = page.locator('.composer-field textarea');
  const cdp = await page.context().newCDPSession(page);
  await composer.fill('I ');
  await composer.press('End');
  await cdp.send('Input.imeSetComposition', { text: 'dont', selectionStart: 4, selectionEnd: 4 });
  await expect(composer).toHaveValue('I dont');
  await composer.evaluate(node => {
    node.addEventListener('compositionend', () => node.blur(), { once: true });
  });
  await cdp.send('Input.insertText', { text: "don't" });
  await expect(composer).not.toBeFocused();
  await expect.poll(() => page.evaluate(() => window.fixture.readDraft())).toBe("I don't");
  assert.deepEqual(page.errors, []);
});

test('chromium: a space removed by native confirmation still confirms the draft through blur', async t => {
  const page = await open(t, chromium);
  const composer = page.locator('.composer-field textarea');
  const cdp = await page.context().newCDPSession(page);
  await composer.fill('I use ');
  await composer.press('End');
  await cdp.send('Input.imeSetComposition', { text: 'data base', selectionStart: 9, selectionEnd: 9 });
  await expect(composer).toHaveValue('I use data base');
  await composer.evaluate(node => {
    node.addEventListener('compositionend', () => node.blur(), { once: true });
  });
  await cdp.send('Input.insertText', { text: 'database' });
  await expect(composer).not.toBeFocused();
  await expect.poll(() => page.evaluate(() => window.fixture.readDraft())).toBe('I use database');
  assert.deepEqual(page.errors, []);
});

for (const [engine, mobile] of [[chromium, false], [webkit, true]]) {
  test(engine.name() + ': inline run questions stay in the turn and submit without a new chat message', async t => {
    const page = await open(t, engine, mobile);
    const question = {
      question_id: 'q2', request_id: 'r2', session_id: 'session-ime', agent_id: 'ime-fixture',
      context_generation: 1, state: 'pending', question: 'Which topic?',
      allow_free_text: true, options: [{ id: 'ai', label: 'AI news', description: 'New models and research' }],
    };
    const posts = [];
    await page.route('**/api/workbench/events', route => route.fulfill({
      contentType: 'text/event-stream', body: ': connected\n\n',
    }));
    await page.route('**/api/run-questions/**', async route => {
      if (route.request().method() === 'POST') {
        posts.push(route.request().postDataJSON());
        if (mobile && posts.length === 1) return route.abort();
        question.answer = posts.at(-1);
        question.state = 'consumed';
        return route.fulfill({ json: { ok: true, question } });
      }
      await route.fulfill({ json: { ok: true, questions: [
        { ...question, question_id: 'q1', request_id: 'r1', state: 'consumed', question: 'Earlier?',
          answer: { option_id: 'ai' } },
        { ...question, question_id: 'foreign', context_generation: 2 }, question,
      ] } });
    });
    await page.goto(address + '/?questions=1&replying=1');
    const chat = page.locator('.chat');
    const pending = chat.locator('form.run-question-card');
    await pending.waitFor({ timeout: 2500 });
    assert.equal(await page.locator('.chat-decision-dock .run-question-card, .typing-indicator').count(), 0);
    assert.equal(await chat.locator('.run-question-card').count(), 2);
    const transcript = await chat.innerText();
    assert.ok(transcript.indexOf('AI news') > transcript.indexOf('First request'));
    assert.ok(transcript.indexOf('AI news') < transcript.indexOf('First result'));
    assert.ok(await pending.evaluate(el => el.clientHeight >= el.scrollHeight - 1 && el.closest('.chat').scrollWidth <= el.closest('.chat').clientWidth));
    const send = pending.locator('[type=submit]');
    await expect(send).toBeDisabled();
    await page.getByTestId('composer-input').fill('untouched draft');
    if (mobile) {
      await pending.locator('[data-custom-answer]').tap();
      await pending.locator('textarea').fill('Ocean science');
      await send.tap();
      await pending.locator('[role=status]').waitFor();
      await send.tap();
    } else {
      await pending.locator('label').first().click();
      await send.click();
    }
    const saved = chat.locator('details.run-question-card').last();
    await expect(saved.locator('summary')).toContainText(mobile ? 'Ocean science' : 'AI news');
    await saved.locator('summary').click();
    await expect(saved).toContainText('Which topic?');
    await expect(chat.locator('.typing-indicator')).toBeVisible();
    assert.equal(posts.length, mobile ? 2 : 1);
    if (mobile) assert.deepEqual(posts[0], posts[1]);
    assert.equal(posts[0].option_id, mobile ? null : 'ai');
    assert.equal(posts[0].text, mobile ? 'Ocean science' : '');
    await expect(page.getByTestId('composer-input')).toHaveValue('untouched draft');
    assert.deepEqual(await page.evaluate(() => window.fixture.sends), []);
    assert.deepEqual(page.errors, []);
  });
}

for (const count of [1, 2]) {
  test('a tall question keeps Submit visible after scrolling with ' + count + ' pending', async t => {
    const page = await open(t, chromium, true);
    const options = Array.from({ length: 14 }, (_, i) => ({ id: String(i), label: 'Item ' + i }));
    options.push({ id: 'stop:1', label: 'Stop', system_action: 'stop' });
    const question = {
      question_id: 'q3', request_id: 'r2', session_id: 'session-ime', agent_id: 'ime-fixture',
      context_generation: 1, state: 'pending', question: 'Choose the next step', allow_free_text: true, options,
    };
    const questions = count === 1 ? [question] : [
      { ...question, question_id: 'first', question: 'First question', options: options.slice(0, 2) },
      question,
    ];
    let posted;
    await page.route('**/api/run-questions/**', async route => {
      if (route.request().method() === 'POST') {
        posted = route.request().postDataJSON();
        question.state = 'answered';
        question.answer = { option_id: posted.option_id, system_action: 'stop', text: 'internal instruction' };
        return route.fulfill({ json: { ok: true, question } });
      }
      return route.fulfill({ json: { ok: true, questions } });
    });
    await page.goto(address + '/?questions=1&replying=1');
    const cards = page.locator('form.run-question-card');
    await expect(cards).toHaveCount(count);
    await expect(cards.first().locator('legend')).toBeInViewport();
    const card = cards.last();
    const chat = page.locator('.chat');
    if (count === 2) {
      await card.locator('label').first().tap();
      await expect(card.locator('input').first()).toBeChecked();
      // Move focus off the radio so focus protection cannot mask a jump.
      await chat.focus();
    }
    await chat.hover();
    const step = 120;
    const remaining = await chat.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    assert.ok(remaining > step);
    for (let moved = 0; moved < remaining; moved += step) {
      const before = await chat.evaluate(el => el.scrollTop);
      await page.mouse.wheel(0, step);
      await page.waitForFunction(top => document.querySelector('.chat').scrollTop !== top, before);
    }
    // Let React resume following and the browser finish layout before any locator can scroll.
    await chat.evaluate(async () => {
      for (let frame = 0; frame < 5; frame++) await new Promise(requestAnimationFrame);
    });
    assert.ok(await chat.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop <= 1));
    await expect(card.locator('[type=submit]')).toBeInViewport({ ratio: 1 });
    if (count === 2) {
      await expect(card.locator('input').first()).toBeChecked();
      return;
    }
    await card.locator('[data-custom-answer]').tap();
    await card.locator('textarea').fill('discarded text');
    await card.locator('[data-action="stop"]').tap();
    await card.locator('[type=submit]').tap();
    const summary = page.locator('details.run-question-card');
    await expect(summary).toContainText('Stop immediately');
    assert.equal(posted.option_id, 'stop:1');
    assert.equal(posted.text, '');
    assert.doesNotMatch(await summary.textContent(), /internal instruction/);
  });
}

for (const engine of [webkit, chromium]) {
  test(engine.name() + ': the phone composer keeps 16px text and fixed sizing without the mobile page class', async t => {
    const page = await open(t, engine, true);
    await page.goto(address + '/?bare-shell=1#wb/chats/ime-fixture');
    await page.locator('.composer-field textarea').waitFor();
    const styles = await page.evaluate(() => {
      const field = document.querySelector('.composer-field textarea');
      const computed = getComputedStyle(field);
      return { fontSize: computed.fontSize, fieldSizing: computed.fieldSizing };
    });
    assert.equal(styles.fontSize, '16px', 'phone inputs stay 16px so iOS never zooms on focus');
    assert.notEqual(styles.fieldSizing, 'content', 'the phone field must not use field-sizing: content');
  });
}

test('chromium: the desktop composer keeps 15px text and grows with field sizing', async t => {
  const page = await open(t, chromium, false);
  const styles = await page.evaluate(() => {
    const field = document.querySelector('.composer-field textarea');
    const computed = getComputedStyle(field);
    return {
      fontSize: computed.fontSize,
      fieldSizing: computed.fieldSizing,
      supports: Boolean(CSS.supports('field-sizing: content')),
    };
  });
  assert.equal(styles.fontSize, '15px');
  if (styles.supports) assert.equal(styles.fieldSizing, 'content');
});
for (const engine of [chromium, webkit]) {
  test(engine.name() + ': mobile composer stays one stable line, scrolls, and keeps its expand control', async t => {
    const page = await open(t, engine, true);
    const field = page.locator('.composer-field textarea');
    const toggle = page.locator('.composer-expand-toggle');
    const measure = () => field.evaluate(node => ({
      height: node.offsetHeight,
      overflow: node.scrollHeight - node.clientHeight,
      scroll: node.scrollTop,
      fieldSizing: getComputedStyle(node).fieldSizing,
    }));
    await field.click();
    await watchForWrites(page);
    await field.fill('first');
    const one = await measure();
    assert.equal(one.fieldSizing, 'fixed', 'the phone field must not use field-sizing: content');
    await expect(toggle).toBeVisible();
    for (const lines of [2, 3, 5, 8, 3, 1]) {
      await field.fill(Array.from({ length: lines }, (_, i) => 'line ' + i).join('\n'));
      const box = await measure();
      assert.equal(box.height, one.height, lines + ' lines keep the single-line field height');
      assert.equal(box.overflow > 0, lines > 1);
    }
    await field.fill(Array.from({ length: 5 }, (_, i) => 'line ' + i).join('\n'));
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await expect.poll(async () => {
      const { overflow, scroll } = await measure();
      return Math.abs(overflow - scroll);
    }).toBeLessThanOrEqual(2);
    await field.fill('line one\nline two');
    await toggle.tap();
    await expect(page.locator('.panel.composer-expanded')).toBeVisible();
    await expect(field).toHaveValue('line one\nline two');
    assert.deepEqual(await page.evaluate(() => window.fixture.sends), []);
    await page.locator('.composer-expanded-collapse').tap();
    await page.waitForTimeout(100);
    await field.fill('');
    assert.equal((await measure()).height, one.height);
    assert.equal(await page.evaluate(() => window.__writes.fieldStyle), 0);
    assert.deepEqual(page.errors, []);
  });
}
for (const engine of [chromium, webkit]) {
  test(engine.name() + ': the first character keeps the action buttons in place', async t => {
    const page = await open(t, engine, true);
    await page.goto(address + '/?voice=1#wb/chats/ime-fixture');
    await page.locator('.composer-field textarea').waitFor();
    await page.locator('.voice-recorder-button').waitFor();
    const field = page.locator('.composer-field textarea');
    await field.click();
    await page.evaluate(() => {
      const row = document.querySelector('.controls-row');
      window.__row = { buttons: [...row.querySelectorAll('button')], added: 0, removed: 0 };
      window.__rowObserver = new MutationObserver(records => {
        for (const record of records) {
          window.__row.added += record.addedNodes.length;
          window.__row.removed += record.removedNodes.length;
        }
      });
      window.__rowObserver.observe(row, { childList: true, subtree: true });
    });
    await page.keyboard.type('w');
    await page.waitForTimeout(300);
    const row = await page.evaluate(() => {
      const element = document.querySelector('.controls-row');
      const buttons = [...element.querySelectorAll('button')];
      const mic = element.querySelector('.voice-recorder-button');
      const send = element.querySelector('button.send');
      const micBox = mic ? mic.getBoundingClientRect() : null;
      const sendBox = send ? send.getBoundingClientRect() : null;
      return {
        added: window.__row.added,
        removed: window.__row.removed,
        sameNodes: buttons.length === window.__row.buttons.length
          && buttons.every((node, index) => node === window.__row.buttons[index]),
        micHidden: Boolean(mic?.hidden),
        micDisplay: mic ? getComputedStyle(mic).display : '',
        micWidth: micBox ? Math.round(micBox.width) : -1,
        sendVisible: Boolean(send) && !send.hidden,
        sendWidth: sendBox ? Math.round(sendBox.width) : 0,
      };
    });
    assert.equal(row.added, 0, 'the first keystroke must not mount a row button');
    assert.equal(row.removed, 0, 'the first keystroke must not unmount a row button');
    assert.ok(row.sameNodes, 'every row button keeps its node');
    assert.equal(row.micHidden, true, 'the microphone slot stays mounted, only hidden');
    assert.equal(row.micDisplay, 'none', 'the hidden microphone takes no room in the row');
    assert.equal(row.micWidth, 0, 'the hidden microphone keeps no box');
    assert.equal(row.sendVisible, true, 'the send arrow takes the row');
    assert.ok(row.sendWidth > 0, 'the visible send arrow has a box');
    assert.deepEqual(page.errors, []);
  });
}

test('webkit: a hidden stop button leaves the phone composer row in its three-slot grid', async t => {
  const page = await open(t, webkit, true);
  await page.goto(address + '/?voice=1&replying=1#wb/chats/ime-fixture');
  const field = page.locator('.composer-field textarea');
  await field.waitFor();
  await field.click();
  // A draft while a reply is in flight: the stop slot stays mounted but hidden.
  await page.keyboard.type('draft');
  await page.waitForTimeout(300);
  const row = await page.evaluate(() => {
    const stop = document.querySelector('.stop-chat-request');
    const panel = document.querySelector('.panel');
    return {
      stopMounted: Boolean(stop),
      stopHidden: Boolean(stop?.hidden),
      columns: getComputedStyle(panel).gridTemplateColumns.split(' ').filter(Boolean).length,
    };
  });
  assert.equal(row.stopMounted, true, 'the stop slot stays mounted');
  assert.equal(row.stopHidden, true, 'the stop slot is hidden while a draft wants send');
  assert.equal(row.columns, 3, 'a hidden stop button must not claim a fourth column');
  assert.deepEqual(page.errors, []);
});

test('webkit: typing never rewrites the transcript scroll under a focused field', async t => {
  const page = await open(t, webkit, true);
  await page.evaluate(() => window.fixture.setMessages(Array.from({ length: 14 }, (_, index) => ({
    role: 'assistant', messageRef: 'm' + index, content: 'Message ' + index,
  }))));
  await page.waitForTimeout(200);
  const field = page.locator('.composer-field textarea');
  await field.click();
  await page.evaluate(() => {
    const chat = document.querySelector('.chat');
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
    window.__scrollWrites = [];
    Object.defineProperty(chat, 'scrollTop', {
      configurable: true,
      get() { return descriptor.get.call(this); },
      set(next) { window.__scrollWrites.push(Math.round(next)); descriptor.set.call(this, next); },
    });
  });
  // A composition that settles while the field keeps focus re-runs the follow
  // pass with the transcript unchanged: the layout-only pass that used to move
  // the pane under the person's fingers.
  await page.evaluate(() => {
    const node = document.querySelector('.composer-field textarea');
    node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
  });
  await page.waitForTimeout(400);
  await page.keyboard.type('hello');
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => window.__scrollWrites), [],
    'no scroll write may land while the field owns the input session');
  // The pane changing size (composer, keyboard, window) is not new content.
  await page.setViewportSize({ width: 390, height: 700 });
  await page.waitForTimeout(400);
  assert.deepEqual(await page.evaluate(() => window.__scrollWrites), [],
    'a resize is not new content while the field has focus');
  // New content is not a layout tweak: a reply arriving while the field keeps
  // focus still follows to the bottom of the transcript.
  await page.evaluate(() => window.fixture.setMessages(current => [...current,
    { role: 'assistant', messageRef: 'm-focused', content: 'A reply while typing' }]));
  await page.waitForTimeout(300);
  const focusedFollow = await page.evaluate(() => {
    const chat = document.querySelector('.chat');
    return {
      writes: window.__scrollWrites.length,
      focused: document.activeElement === document.querySelector('.composer-field textarea'),
      distance: Math.round(chat.scrollHeight - chat.clientHeight - chat.scrollTop),
    };
  });
  assert.equal(focusedFollow.focused, true, 'the field still owns the input session');
  assert.ok(focusedFollow.writes > 0, 'a reply still scrolls while the field keeps focus');
  assert.ok(focusedFollow.distance <= 2,
    `the focused follow reaches the latest message (distance ${focusedFollow.distance})`);
  await field.blur();
  await page.evaluate(() => window.fixture.setMessages(current => [...current,
    { role: 'assistant', messageRef: 'm-new', content: 'A new reply' }]));
  await page.waitForTimeout(300);
  assert.ok((await page.evaluate(() => window.__scrollWrites)).length > 0,
    'new content still follows the latest message');
  assert.deepEqual(page.errors, []);
});

test('webkit: a follow write that cannot move the pane is not an IME scroll event', async t => {
  const page = await open(t, webkit, true);
  // Short messages: the pane has nowhere to scroll, so the follow pass still
  // writes a position the browser clamps back to where it already was.
  await page.evaluate(() => window.fixture.setMessages([
    { role: 'user', messageRef: 'q1', content: 'Hi' },
    { role: 'assistant', messageRef: 'a1', content: 'Hello' },
  ]));
  await page.waitForTimeout(200);
  const field = page.locator('.composer-field textarea');
  await field.click();
  // Past the keyboard-rise grace, so the follow pass is free to write.
  await page.waitForTimeout(700);
  const writes = () => page.evaluate(() => (window.__workbenchImeDiagnostics?.read() || [])
    .filter(entry => entry.event === 'chat_scroll_write').length);
  const before = await writes();
  await page.evaluate(() => window.fixture.setMessages(current => [...current,
    { role: 'assistant', messageRef: 'a2', content: 'Still too short to scroll' }]));
  await page.waitForTimeout(300);
  const state = await page.evaluate(() => {
    const chat = document.querySelector('.chat');
    return { scrollable: Math.round(chat.scrollHeight - chat.clientHeight), top: Math.round(chat.scrollTop) };
  });
  assert.ok(state.scrollable <= 1, `the transcript has nothing to scroll (${state.scrollable})`);
  assert.equal(await writes(), before,
    'a write that leaves the pane where it was is not an IME scroll event');
  assert.deepEqual(page.errors, []);
});

test('webkit: backspacing two keys to empty on an iPhone reports the wipe', async t => {
  const browser = await webkit.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15'
      + ' (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });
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
  const field = page.locator('.composer-field textarea');
  await field.waitFor();
  await field.click();
  await page.keyboard.type('ab');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(300);
  const incidents = await page.evaluate(() => window.__workbenchImeDiagnostics.incidents()
    .map(item => ({ kind: item.kind, event: item.event })));
  assert.ok(incidents.some(item => item.kind === 'rapid_input_clear_reset'),
    'two keys typed and deleted away is the wipe a person reports: ' + JSON.stringify(incidents));
  const trail = await page.evaluate(() => window.__workbenchImeDiagnostics.timeline(12));
  assert.match(trail, /无组合输入的字母输入/);
  assert.doesNotMatch(trail, /\bab\b/, 'no typed text ever reaches the probe');
  assert.deepEqual(errors, []);
});
