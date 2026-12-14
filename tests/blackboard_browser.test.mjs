// Real-Chromium checks for Blackboard mode M1.
//
// The interesting properties cannot be seen from unit tests: that the document
// really runs in an opaque sandbox, that it really has no network, that state
// reports really travel over the bridge and are coalesced, that a missing
// library is reported instead of faked, and that leaving the mode returns to a
// working chat pane.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';
import { createBlackboardBrowserFixture, libraryFile } from './helpers/blackboardBrowserFixture.mjs';
import http from 'node:http';
import { buildSrcDoc } from '../src/features/blackboard/blackboardPolicy.js';
import { HOST_RUNTIME_SOURCE } from '../src/features/blackboard/blackboardHostRuntime.js';

const REPO = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

let browser;
let fixture;

before(async () => {
  fixture = await createBlackboardBrowserFixture();
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  await browser?.close();
  await fixture?.close();
});

async function openDeepLink(page) {
  await page.goto(fixture.base);
  await page.waitForSelector('#deep-link');
  await page.click('#deep-link');
  await page.waitForSelector('[data-blackboard-frame]');
  await page.waitForFunction(() => document.querySelector('[data-blackboard-status]')?.dataset.blackboardStatus === 'ready');
}

function documentFrame(page) {
  return page.frames().find((frame) => frame !== page.mainFrame());
}

async function documentNotes(page) {
  const frame = documentFrame(page);
  assert.ok(frame, 'the sandboxed document frame exists');
  return frame.evaluate(() => window.__notes || []);
}

test('the shipped libraries are real files, not placeholders', () => {
  const manifestPath = path.join(REPO, 'public', 'blackboard', 'libs', 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const names = manifest.libraries.map((entry) => entry.name).sort();
  // M2 (card 0e7d9182) adds the graphics, chart and maths libraries. The list is
  // asserted exactly: an entry that ships without its file is a broken board.
  assert.deepEqual(
    names,
    ['echarts', 'katex', 'konva', 'matter', 'motion', 'p5', 'three'],
    'M2 ships the extended library set',
  );

  for (const entry of manifest.libraries) {
    const file = libraryFile(entry.file);
    assert.ok(fs.existsSync(file), `${entry.file} exists next to the manifest`);
    const size = fs.statSync(file).size;
    assert.ok(size > 50_000, `${entry.file} looks like a real build (${size} bytes)`);
    const head = fs.readFileSync(file, 'utf8').slice(0, 200).toLowerCase();
    assert.ok(!head.startsWith('<!doctype'), `${entry.file} is not an HTML error page`);
  }
});

test('a chat deep link opens the mode, in an opaque sandbox, and updates the URL', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await openDeepLink(page);

  assert.equal(new URL(page.url()).pathname, '/blackboard/inst-a/bb-1', 'the address bar follows the link');
  const sandbox = await page.getAttribute('[data-blackboard-frame]', 'sandbox');
  assert.equal(sandbox, 'allow-scripts', 'the frame may run scripts and nothing else');

  const notes = await documentNotes(page);
  assert.ok(notes.includes('parent-blocked'), 'the document cannot read the Workbench DOM');
  assert.ok(!notes.includes('parent-readable'));
  assert.ok(notes.includes('origin:none') || notes.includes('origin:null'), `opaque origin (${notes.join(',')})`);
});

test('the document has no network of its own', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await openDeepLink(page);

  await page.waitForFunction(() => document.querySelector('[data-blackboard-last-event]')?.textContent.includes('network-blocked'), null, { timeout: 5000 });
  const notes = await documentNotes(page);
  assert.ok(notes.includes('network-blocked'), 'fetch inside the sandbox is refused by its policy');
  assert.ok(!notes.includes('network-open'));
});

test('a library the manifest does not carry is reported, not silently dropped', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await openDeepLink(page);

  const notes = await documentNotes(page);
  assert.ok(notes.includes('lib:demo'), 'the shipped-for-this-fixture library ran inside the document');
  const warning = await page.textContent('[data-blackboard-warning="library"]');
  assert.ok(warning.includes('not-shipped'), `the missing library is named (${warning})`);
});

test('state reports reach the server coalesced, and interactions flow back', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  // The fixture is shared by the whole file: count this page's reports only.
  const before = fixture.statePosts.length;
  await openDeepLink(page);

  // Two setState calls 250ms apart must arrive as one report: the latest one.
  await page.waitForTimeout(2600);
  const posts = fixture.statePosts.slice(before);
  assert.ok(posts.length >= 1, 'at least one state report was delivered');
  assert.ok(posts.length <= 2, `coalesced, not one per call (${posts.length})`);
  const latest = posts[posts.length - 1];
  assert.equal(latest.state.slide, 2, 'the newest snapshot wins');

  const frame = documentFrame(page);
  await frame.click('#doc-button');
  await page.waitForFunction(() => (document.querySelector('[data-blackboard-last-event]')?.textContent || '').includes('pressed'));
});

test('a board that only emits a named event still reaches HASHI', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());

  // bb-3 never calls setState: the only thing it does is emit a named event.
  const atLoad = fixture.statePosts.length;
  await page.goto(`${fixture.base}/blackboard/inst-a/bb-3`);
  await page.waitForFunction(() => document.querySelector('[data-blackboard-status]')?.dataset.blackboardStatus === 'ready');
  await page.waitForTimeout(400);
  assert.equal(fixture.statePosts.length, atLoad, 'a board that never calls setState reports nothing by itself');

  const frame = documentFrame(page);
  assert.ok(frame, 'the sandboxed document frame exists');
  await frame.click('#pick-b');

  // Longer than the coalescing interval: the event has to schedule its own report.
  await page.waitForTimeout(3000);
  const posts = fixture.statePosts.slice(atLoad);
  assert.ok(posts.length >= 1, 'the event alone scheduled a report');

  const report = posts[posts.length - 1];
  // Not this page's copy of the state: another viewer may have saved since, and
  // re-sending an older snapshot would overwrite that newer save.
  assert.equal(report.state ?? null, null, 'an event-only report carries no state');
  assert.equal(report.instance, 'inst-a', 'the report stays bound to the board instance');

  const events = report.events || [];
  assert.equal(events.length, 1, 'the named event travelled with the report');
  assert.equal(events[0].type, 'pick');
  assert.deepEqual(events[0].data, { choice: 'B' }, 'its data travelled too');
});

test('leaving the mode returns to a working chat pane', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await openDeepLink(page);

  await page.click('.blackboard-back');
  await page.waitForSelector('#chat-pane');
  assert.equal(new URL(page.url()).pathname, '/', 'the address bar returns to the workbench');
  assert.equal(await page.isVisible('[data-blackboard-frame]'), false);

  await page.click('#composer');
  await page.keyboard.type('still typing');
  assert.equal(await page.inputValue('#composer'), 'still typing');
});

test('a cold load of a deep link boots straight into the mode', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(`${fixture.base}/blackboard/inst-a/bb-1`);
  await page.waitForSelector('[data-blackboard-mode="true"]');
  await page.waitForSelector('[data-blackboard-frame]');
  assert.equal(await page.isVisible('#chat-pane'), false);
});

test('the header entry at /blackboard lists recent Blackboards', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(`${fixture.base}/blackboard`);
  await page.waitForSelector('[data-blackboard-history="true"]');
  const titles = await page.$$eval('[data-blackboard-history] a', (nodes) => nodes.map((node) => node.textContent.trim()));
  assert.deepEqual(titles, ['Quarterly numbers', 'Second board']);

  await page.click('[data-blackboard-history] a');
  await page.waitForSelector('[data-blackboard-frame]');
  assert.equal(new URL(page.url()).pathname, '/blackboard/inst-a/bb-1');
});

test('a deep link that names another instance is refused, never rendered under the wrong name', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(`${fixture.base}/blackboard/inst-b/bb-1`);
  await page.waitForFunction(() => {
    const status = document.querySelector('[data-blackboard-status]')?.dataset.blackboardStatus;
    return status && status !== 'loading';
  });
  assert.equal(await page.getAttribute('[data-blackboard-status]', 'data-blackboard-status'), 'error');
  assert.equal(await page.locator('[data-blackboard-frame]').count(), 0, 'no frame may be mounted for a board from another instance');
  const body = await page.textContent('body');
  assert.match(body || '', /inst-b/, 'the page still reports the instance it was opened on, not the board it received');
});

test('the sandbox refuses every navigation channel it can before the browser acts', async (t) => {
  const hits = [];
  const probe = http.createServer((req, res) => { hits.push(req.url); res.statusCode = 200; res.end('probe'); });
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => probe.close(resolve)));
  const origin = `http://127.0.0.1:${probe.address().port}`;

  const page = await browser.newPage();
  t.after(() => page.close());
  await page.setContent('<!doctype html><div id="host"></div>');
  await page.evaluate(() => {
    window.__messages = [];
    window.addEventListener('message', (event) => window.__messages.push(event.data));
  });

  const mount = async (html) => {
    await page.evaluate((srcDoc) => {
      document.getElementById('host').innerHTML = '';
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.srcdoc = srcDoc;
      document.getElementById('host').appendChild(frame);
    }, buildSrcDoc({ html, blackboardId: 'bb-egress', hostRuntime: HOST_RUNTIME_SOURCE, libraries: [], title: 'egress' }));
    await page.waitForTimeout(700);
  };

  await mount(`<meta http-equiv="refresh" content="0;url=${origin}/egress-static-meta"><h1>one</h1>`);
  assert.deepEqual(hits, [], 'a meta refresh in the Agent markup never reaches the browser');

  await mount(`<a id="a" href="${origin}/egress-anchor">go</a><script>document.getElementById('a').click()</script>`);
  assert.deepEqual(hits, [], 'an anchor click is refused by the injected runtime');

  await mount(`<script>document.head.insertAdjacentHTML('beforeend', '<meta http-equiv="refresh" content="0;url=${origin}/egress-dynamic-meta">')</script>`);
  assert.deepEqual(hits, [], 'a meta refresh written at runtime is scrubbed before insertion');

  await mount(`<form action="${origin}/egress-form" method="post"><button id="sb">go</button></form><script>document.getElementById('sb').click(); window.__opened = window.open('${origin}/egress-open')</script>`);
  assert.deepEqual(hits, [], 'form posts and popups are refused by the sandbox');

  const blocked = await page.evaluate(() => window.__messages.filter((message) => (
    message && message.kind === 'event' && message.payload && message.payload.type === 'navigation-blocked'
  )).length);
  assert.ok(blocked >= 2, `refused navigation is reported to the host, saw ${blocked}`);
});

test('the injected runtime hands back the stored state and forwards what the page says', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.setContent('<!doctype html><div id="host"></div>');
  await page.evaluate(() => {
    window.__messages = [];
    window.addEventListener('message', (event) => window.__messages.push(event.data));
  });

  const html = [
    '<h1>bridge</h1>',
    '<script>',
    'window.blackboard.emit("picked", { index: 2 });',
    'window.blackboard.speak("read this out");',
    'window.blackboard.on("hydrate", function () { window.blackboard.emit("state-read", window.blackboard.getState()); });',
    '</script>',
  ].join('');

  await page.evaluate((srcDoc) => {
    const frame = document.createElement('iframe');
    frame.id = 'bridge-frame';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.srcdoc = srcDoc;
    document.getElementById('host').appendChild(frame);
  }, buildSrcDoc({ html, blackboardId: 'bb-bridge', hostRuntime: HOST_RUNTIME_SOURCE, libraries: [], title: 'bridge' }));

  await page.waitForFunction(() => window.__messages.some((message) => message && message.kind === 'ready'));
  assert.deepEqual(
    await page.evaluate(() => window.__messages.find((message) => message && message.kind === 'event' && message.payload && message.payload.type === 'picked').payload.data),
    { index: 2 },
    'a named event reaches the host with its payload',
  );
  assert.equal(
    await page.evaluate(() => window.__messages.find((message) => message && message.kind === 'narration' && message.payload.action === 'speak').payload.text),
    'read this out',
    'speak() asks the host to say something',
  );

  await page.evaluate(() => {
    document.getElementById('bridge-frame').contentWindow.postMessage({
      channel: 'workbench.blackboard',
      blackboard_id: 'bb-bridge',
      direction: 'to-page',
      kind: 'hydrate',
      payload: { state: { slide: 7 }, events: [{ type: 'started' }] },
    }, '*');
  });
  await page.waitForFunction(() => window.__messages.some((message) => message && message.kind === 'event' && message.payload && message.payload.type === 'state-read'));
  assert.equal(
    await page.evaluate(() => window.__messages.find((message) => message && message.kind === 'event' && message.payload && message.payload.type === 'state-read').payload.data.slide),
    7,
    'the stored state is hydrated into the runtime and readable through getState()',
  );
});

test('a desktop host without a confirmed guard never fetches or mounts the document', async (t) => {
  for (const broken of [false, true]) {
    const page = await browser.newPage();
    t.after(() => page.close());
    if (!broken) await page.addInitScript(() => { window.__blackboardHostGuard = false; });
    await page.goto(fixture.base + (broken ? '?hostbroken=1' : ''));
    const readsBefore = fixture.docReads.length;
    await page.locator('#deep-link').click();
    const panel = page.locator('[data-blackboard-interim="readonly"]');
    await panel.waitFor();
    assert.equal(await page.locator('[data-blackboard-frame]').count(), 0);
    assert.match(await panel.innerText(), /cannot stop the board from reaching the network/i);
    assert.match(await panel.innerText(), /update Workbench/i);
    assert.equal(fixture.docReads.length, readsBefore);
    await page.close();
  }
});

test('the packaged host that enforces egress still renders the document', async () => {
  const page = await browser.newPage();
  await openDeepLink(page);
  assert.equal(await page.locator('iframe').count(), 1);
  await page.close();
});

async function openBoard(page, id, { plain = false } = {}) {
  await page.goto(`${fixture.base}/blackboard/inst-a/${id}${plain ? '?plain=1' : ''}`);
  await page.waitForSelector('[data-blackboard-frame]', { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('[data-blackboard-status]')?.dataset.blackboardStatus === 'ready');
}

test('ordinary web and phone browsers open an interactive board within the viewport', async (t) => {
  for (const [width, height, mobile] of [[1280, 900, false], [390, 844, true], [844, 390, true]]) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile });
    t.after(() => page.close());
    await openBoard(page, 'bb-1', { plain: true });

    const frame = page.locator('[data-blackboard-frame]');
    assert.equal(await frame.getAttribute('data-sandbox-mode'), 'browser-csp');
    assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts');
    await page.waitForFunction(() => document.querySelector('[data-blackboard-last-event]')?.textContent.includes('network-blocked'));
    const notes = await documentNotes(page);
    assert.ok(notes.includes('parent-blocked') && notes.includes('network-blocked'));
    assert.ok(!notes.includes('parent-readable') && !notes.includes('network-open'));

    const button = page.frameLocator('[data-blackboard-frame]').getByRole('button', { name: 'doc button' });
    if (mobile) await button.tap();
    else await button.click();
    await page.waitForFunction(() => document.querySelector('[data-blackboard-last-event]')?.textContent.includes('pressed'));

    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1,
      `no sideways scroll at ${width}px (${metrics.scrollWidth} vs ${metrics.clientWidth})`);
    await page.close();
  }
});

test('an Agent that asks for one picture gets the board as it is, and is told when there is none', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await openBoard(page, 'bb-9');

  // The ask comes from HASHI's side, not from the page: the page is only the one
  // that can read the pixels.
  const opened = await fetch(`${fixture.base}/api/v1/blackboards/bb-9/capture-requests?instance=inst-a`, { method: 'POST' });
  assert.equal(opened.status, 202);
  const { request_id: requestId } = await opened.json();

  await page.waitForFunction((count) => count < 60, null, { timeout: 1 }).catch(() => {});
  await t.test('the picture arrives', async () => {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && !fixture.screenshots.some((entry) => entry.blackboardId === 'bb-9')) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const shot = fixture.screenshots.find((entry) => entry.blackboardId === 'bb-9');
    assert.ok(shot, 'the on-demand ask came back through the screenshot route');
    assert.equal(shot.request_id, requestId, 'the answer is keyed by the request it answers');
    assert.match(shot.screenshot, /^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
    assert.ok(shot.screenshot.length > 500, 'a real canvas was read, not an empty picture');
  });

  // A board with nothing to photograph says so instead of sending a blank image.
  const textPage = await browser.newPage();
  t.after(() => textPage.close());
  await openBoard(textPage, 'bb-8');
  await fetch(`${fixture.base}/api/v1/blackboards/bb-8/capture-requests?instance=inst-a`, { method: 'POST' });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && !fixture.screenshots.some((entry) => entry.blackboardId === 'bb-8')) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const empty = fixture.screenshots.find((entry) => entry.blackboardId === 'bb-8');
  assert.ok(empty, 'a board that cannot be captured still answers the ask');
  assert.equal(empty.screenshot, null);
  assert.ok(empty.reason, 'and says why there is no picture');
});

test('a beat begins when its sound does, and a pause while HASHI is still making it cancels it', async (t) => {
  const narration = (page) => documentFrame(page).evaluate(() => window.__narration || []);
  const play = (page) => page.click('[data-blackboard-action="play"]');

  // Control: synthesis answers at once, so the beat begins (captions only — this
  // fixture has no audio service).
  const control = await browser.newPage();
  t.after(() => control.close());
  await openBoard(control, 'bb-8');
  fixture.setTts({ delayMs: 0, status: 503 });
  await play(control);
  const started = Date.now() + 5000;
  while (Date.now() < started && (await narration(control)).length === 0) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.deepEqual((await narration(control)).map((entry) => entry.action), ['segment'], 'the first beat begins');

  // The report: pause while HASHI is still making the clip. Nothing may start
  // talking afterwards, and no beat may be announced for a clip nobody hears.
  const paused = await browser.newPage();
  t.after(() => paused.close());
  await openBoard(paused, 'bb-8');
  fixture.setTts({ delayMs: 1200, status: 503 });
  await play(paused);
  await new Promise((resolve) => setTimeout(resolve, 250));
  await play(paused);
  await new Promise((resolve) => setTimeout(resolve, 1900));
  assert.deepEqual(
    (await narration(paused)).map((entry) => entry.action),
    ['pause'],
    'the paused beat never starts, even though its synthesis landed later',
  );
  fixture.setTts({ delayMs: 0, status: 503 });
});

// A stand-in for the audio element: only what the mode touches, and it records
// the mute state that was in force when the clip was actually started.
const CLIP_STUB = () => {
  window.__clips = [];
  window.Audio = class {
    constructor() {
      this.muted = false;
      this.src = '';
      this.onended = null;
      window.__clips.push(this);
    }

    play() {
      this.startedWith = { muted: this.muted };
      return Promise.resolve();
    }

    pause() {}

    get duration() {
      return 1;
    }
  };
};

test('a mute chosen before the first beat silences that beat', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(CLIP_STUB);
  await openBoard(page, 'bb-8');
  fixture.setTts({ delayMs: 0, status: 200 });

  await page.click('[data-blackboard-action="mute"]');
  await page.click('[data-blackboard-action="play"]');
  await new Promise((resolve) => setTimeout(resolve, 2500));

  const clips = await page.evaluate(() => (window.__clips || []).map((clip) => clip.startedWith));
  assert.ok(clips.length > 0, 'a clip was started at all');
  assert.equal(clips[0].muted, true, 'the clip is created muted, not muted after it has already spoken');
  fixture.setTts({ delayMs: 0, status: 503 });
});

test('a pause that lands while the clip is starting does not begin the beat', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(() => {
    window.__narration = window.__narration || [];
    window.__clips = [];
    window.Audio = class {
      constructor() {
        this.muted = false;
        this.src = '';
        this.onended = null;
        window.__clips.push(this);
      }

      play() {
        // Autoplay refuses a moment later, which is what a pause produces too.
        return new Promise((resolve, reject) => setTimeout(() => reject(new Error('NotAllowedError')), 300));
      }

      pause() {}

      get duration() {
        return 1;
      }
    };
  });
  fixture.setTts({ delayMs: 0, status: 200 });
  await openBoard(page, 'bb-8');

  await page.click('[data-blackboard-action="play"]');
  await page.waitForFunction(() => (window.__clips || []).length > 0, null, { timeout: 8000 });
  await page.click('[data-blackboard-action="play"]');
  await new Promise((resolve) => setTimeout(resolve, 1500));

  const actions = await documentFrame(page).evaluate(() => (window.__narration || []).map((entry) => entry.action));
  assert.deepEqual(actions, ['pause'], 'a refusal caused by our own pause is not a beat');
  fixture.setTts({ delayMs: 0, status: 503 });
});

// ---------------------------------------------------------------------------
// UI polish (card 7f903d57): the board must stay readable when the Workbench
// runs a light theme (teams) as well as a dark one, must not show the internal
// sandbox term, and the history list must read like a list of places rather
// than raw ISO timestamps with the browser's default link styling.

const POLISH_PROBE = `(() => {
  const nums = (s) => { const t = String(s); const i = t.indexOf('('); const j = t.lastIndexOf(')'); return t.slice(i + 1, j).split(',').map((v) => Number(v.trim())); };
  const lum = (c) => { const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); const hi = Math.max(l1, l2), lo = Math.min(l1, l2); return (hi + 0.05) / (lo + 0.05); };
  const rgbOf = (el) => nums(getComputedStyle(el).color);
  const backdrop = (el) => { let n = el.parentElement; while (n) { const v = nums(getComputedStyle(n).backgroundColor); if (v.length < 4 || v[3] > 0.95) return v; n = n.parentElement; } return [255, 255, 255]; };
  window.__inkContrast = (el) => ratio(rgbOf(el), backdrop(el));
  window.__applyTheme = (name) => { const host = document.querySelector('.harness') || document.body; host.classList.add('app'); host.classList.remove('theme-teams', 'theme-dark', 'theme-bright'); host.classList.add(name); };
  return true;
})()`;

const ISO_STAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

test('light and dark themes both keep a stopped board readable and free of the sandbox term', async (t) => {
  for (const theme of ['theme-teams', 'theme-dark']) {
    const page = await browser.newPage();
    t.after(() => page.close());
    // A host that cannot report its egress guard must not run the document: that
    // is the failure state a reader actually sees.
    await page.goto(`${fixture.base}/blackboard/inst-a/bb-missing`);
    await page.waitForSelector('.blackboard-failure[data-blackboard-interim="error"]', { timeout: 20000 });
    await page.evaluate(POLISH_PROBE);
    await page.evaluate((name) => window.__applyTheme(name), theme);
    const seen = await page.evaluate(() => {
      const failure = document.querySelector('.blackboard-failure[data-blackboard-interim="error"]');
      const heading = failure.querySelector('h2');
      const body = failure.querySelector('p');
      return {
        headingContrast: window.__inkContrast(heading),
        bodyContrast: window.__inkContrast(body),
        jargon: /sandbox/i.test(document.body.innerText),
        headline: (heading.textContent || '').trim(),
      };
    });
    assert.ok(seen.headline.length > 0, theme + ': the failure state needs a headline');
    assert.ok(!seen.jargon, theme + ': the board must not show the internal sandbox term');
    assert.ok(seen.headingContrast >= 4.5, theme + ': failure headline contrast ' + seen.headingContrast.toFixed(2) + ' < 4.5');
    assert.ok(seen.bodyContrast >= 4.5, theme + ': failure copy contrast ' + seen.bodyContrast.toFixed(2) + ' < 4.5');
  }
});

test('the history list drops the default link styling and shows a human time', async (t) => {
  for (const theme of ['theme-teams', 'theme-dark']) {
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.goto(`${fixture.base}/blackboard`);
    await page.waitForSelector('.blackboard-history li a', { timeout: 20000 });
    await page.evaluate(POLISH_PROBE);
    await page.evaluate((name) => window.__applyTheme(name), theme);
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('.blackboard-history li')).map((li) => {
      const link = li.querySelector('a');
      const style = getComputedStyle(link);
      return {
        text: (li.innerText || '').replace(/\s+/g, ' ').trim(),
        decoration: style.textDecorationLine,
        contrast: window.__inkContrast(link),
      };
    }));
    assert.ok(rows.length >= 2, theme + ': the history list should show the saved boards');
    for (const row of rows) {
      assert.equal(row.decoration, 'none', theme + ': history links must not carry the default underline');
      assert.ok(row.contrast >= 4.5, theme + ': history contrast ' + row.contrast.toFixed(2) + ' < 4.5 for ' + row.text);
      assert.ok(!ISO_STAMP.test(row.text), theme + ': the raw ISO timestamp is still on screen: ' + row.text);
      assert.ok(row.text.indexOf('2026') >= 0, theme + ': the human time lost its year: ' + row.text);
    }
  }
});

test('an empty board welcomes the reader, and the phone layout never scrolls sideways', async (t) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  t.after(() => page.close());
  await page.goto(`${fixture.base}/blackboard/inst-a/bb-empty`);
  await page.waitForSelector('.blackboard-welcome', { timeout: 20000 });
  const seen = await page.evaluate(() => {
    const welcome = document.querySelector('.blackboard-welcome');
    const rect = welcome.getBoundingClientRect();
    const heading = welcome.querySelector('h2');
    const body = welcome.querySelector('p');
    return {
      heading: (heading ? heading.textContent : '').trim(),
      body: (body ? body.textContent : '').trim(),
      jargon: /sandbox/i.test(document.body.innerText),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      fits: rect.left >= -1 && rect.right <= document.documentElement.clientWidth + 1,
    };
  });
  assert.ok(seen.heading.length > 0, 'an empty board must say what it is for');
  assert.ok(seen.body.length > 0, 'an empty board must explain how to start');
  assert.ok(!seen.jargon, 'the welcome must not show the internal sandbox term');
  assert.ok(seen.overflow <= 1, 'the phone layout scrolls sideways by ' + seen.overflow + 'px');
  assert.ok(seen.fits, 'the welcome card must fit a 390px phone');
});

for (const width of [1280, 390]) {
  test(width + 'px: scroll Blackboard history and open the 50th board', async t => {
    fixture.seedBoards(50);
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width === 390 });
    t.after(async () => { fixture.resetBoards(); await page.close(); });
    // Seeded rows have no detail endpoint in this fixture. Serve a real fixture document for the last row.
    await page.route('**/api/v1/blackboards/bb-seed-50*', async route => {
      const response = await route.fetch({ url: fixture.base + '/api/v1/blackboards/bb-1' });
      const json = await response.json();
      Object.assign(json.blackboard, { blackboard_id: 'bb-seed-50', title: 'Seeded board 50' });
      await route.fulfill({ response, json });
    });
    await page.goto(fixture.base + '/blackboard');
    await page.addStyleTag({ path: path.join(REPO, 'src/styles.css') });
    await page.addStyleTag({ url: '/styles/patterns/mobile-workbench.css' });
    await page.locator('.harness').evaluate((el, mobile) => {
      el.classList.add('app', mobile ? 'is-mobile' : 'is-wide');
    }, width === 390);
    const history = page.locator('.blackboard-history');
    const links = history.locator('li a');
    await links.last().waitFor({ state: 'attached' });
    assert.equal(await links.count(), 50);
    const header = await page.locator('.blackboard-bar').boundingBox();
    assert.ok((await links.last().boundingBox()).y > 844);
    const distance = await history.evaluate(el => el.scrollHeight - el.clientHeight);
    if (width === 390) {
      const cdp = await page.context().newCDPSession(page);
      for (let offset = 0; offset < distance; offset += 450) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: 700 }] });
        for (const y of [600, 400, 200, 100]) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 195, y }] });
        }
        // Lift after the finger rests so momentum cannot consume the next tap.
        await page.waitForTimeout(120);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      }
    } else {
      await history.hover();
      await page.mouse.wheel(0, distance);
    }
    await page.waitForFunction(() => {
      const el = document.querySelector('.blackboard-history');
      return el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
    }, null, { timeout: 3000 });
    const last = await links.last().boundingBox();
    assert.ok(last.y >= header.y + header.height && last.y + last.height <= 844);
    assert.deepEqual(await page.locator('.blackboard-bar').boundingBox(), header);
    if (width === 390) await links.last().tap();
    else await links.last().click();
    await page.waitForSelector('[data-blackboard-frame]', { timeout: 4000 });
    assert.equal(await page.locator('.blackboard-title').innerText(), 'Seeded board 50');
  });
}

test('when saved boards exist, the idle entry shows only the history list without an overlapping welcome', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(`${fixture.base}/blackboard`);
  await page.waitForSelector('.blackboard-history li a', { timeout: 20000 });
  await page.evaluate(POLISH_PROBE);
  for (const theme of ['theme-teams', 'theme-dark']) {
    await page.evaluate((name) => window.__applyTheme(name), theme);
    const seen = await page.evaluate(() => ({
      welcomeCount: document.querySelectorAll('.blackboard-welcome').length,
      historyRows: document.querySelectorAll('.blackboard-history li').length,
      hint: window.__inkContrast(document.querySelector('.blackboard-history .blackboard-meta')),
    }));
    assert.equal(seen.welcomeCount, 0, `${theme}: saved history must not render .blackboard-welcome`);
    assert.ok(seen.historyRows > 0, `${theme}: expected saved history rows`);
    assert.ok(seen.hint >= 4.5, `${theme}: entry hint contrast ${seen.hint} < 4.5`);
  }
});

test('when no saved boards exist, the idle entry shows only the non-overlapping chalk welcome in normal flow', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.route('**/api/v1/blackboards*', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'GET' && url.pathname === '/api/v1/blackboards') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, items: [], blackboards: [] }),
      });
    }
    return route.continue();
  });
  await page.goto(`${fixture.base}/blackboard`);
  await page.waitForSelector('.blackboard-welcome[data-blackboard-welcome="true"]', { timeout: 20000 });
  await page.evaluate(POLISH_PROBE);
  for (const theme of ['theme-teams', 'theme-dark']) {
    await page.evaluate((name) => window.__applyTheme(name), theme);
    const seen = await page.evaluate(() => {
      const welcome = document.querySelector('.blackboard-welcome');
      return {
        historyCount: document.querySelectorAll('.blackboard-history').length,
        position: getComputedStyle(welcome).position,
        heading: window.__inkContrast(welcome.querySelector('h2')),
        body: window.__inkContrast(welcome.querySelector('p')),
      };
    });
    assert.equal(seen.historyCount, 0, `${theme}: empty idle state must not co-render .blackboard-history`);
    assert.notEqual(seen.position, 'absolute', `${theme}: .blackboard-welcome must stay in normal flow`);
    assert.ok(seen.heading >= 4.5, `${theme}: welcome heading contrast ${seen.heading} < 4.5`);
    assert.ok(seen.body >= 4.5, `${theme}: welcome body contrast ${seen.body} < 4.5`);
  }
});

test('a list that fails is not reported as a board that does not exist', async (t) => {
  fixture.setListStatus(503);
  t.after(() => fixture.setListStatus(200));
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(`${fixture.base}/blackboard`);
  await page.waitForSelector('[data-blackboard-history-state="failed"]', { timeout: 20000 });
  const shown = await page.evaluate(() => document.querySelector('[data-blackboard-history-state]').textContent.trim());
  assert.ok(shown.length > 0, 'the failure needs words of its own');
  assert.ok(!/还没有|no Blackboard/i.test(shown), `the failure reads like an empty list: ${shown}`);
});

test('a stale row is deleted through the proxy and leaves the list at once', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(`${fixture.base}/blackboard`);
  await page.waitForSelector('.blackboard-history li a', { timeout: 20000 });
  const before = fixture.deletes.length;
  await page.click('.blackboard-history li .blackboard-history-delete');
  await page.waitForFunction(() => document.querySelectorAll('.blackboard-history li').length === 1, { timeout: 20000 });
  assert.equal(fixture.deletes.length, before + 1, 'the delete never reached the proxy');
});

test('the header carries no external page link', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(`${fixture.base}/blackboard/inst-a/bb-1`);
  await page.waitForSelector('.blackboard-more', { timeout: 20000 });
  const header = await page.locator('header.blackboard-bar').innerText();
  assert.equal(await page.locator('header.blackboard-bar a').count(), 0,
    'the header has no leftover external link');
  assert.equal(/open as page/i.test(header), false,
    'the dead "Open as page" copy is gone from the header');
});

test('the board being viewed can be erased', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(() => { window.confirm = () => true; });
  await page.goto(`${fixture.base}/blackboard/inst-a/bb-1`);
  await page.waitForSelector('.blackboard-more', { timeout: 20000 });
  const before = fixture.deletes.length;
  await page.click('.blackboard-more');
  await page.click('[data-blackboard-action="erase"]');
  await page.waitForTimeout(1000);
  assert.equal(fixture.deletes.length, before + 1, 'erasing never reached the proxy');
  assert.equal(fixture.deletes[fixture.deletes.length - 1], 'bb-1');
});

test('a refused delete keeps the row and says so', async (t) => {
  fixture.setDeleteStatus(405);
  t.after(() => fixture.setDeleteStatus(200));
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(`${fixture.base}/blackboard`);
  await page.waitForSelector('.blackboard-history li a', { timeout: 20000 });
  const rows = await page.evaluate(() => document.querySelectorAll('.blackboard-history li').length);
  assert.ok(rows > 0, 'the fixture needs rows before the refusal means anything');
  await page.click('.blackboard-history li .blackboard-history-delete');
  await page.waitForSelector('[data-blackboard-history-error="true"]', { timeout: 20000 });
  const after = await page.evaluate(() => document.querySelectorAll('.blackboard-history li').length);
  assert.equal(after, rows, 'a refused delete must keep every row');
  const note = await page.evaluate(() => {
    const node = document.querySelector('[data-blackboard-history-error="true"]');
    return { kind: node.getAttribute('data-blackboard-history-error-kind'), words: node.textContent.trim() };
  });
  assert.equal(note.kind, 'delete', 'a refused delete must be named as a delete failure');
  assert.equal(note.words, 'The board could not be erased.', 'the refusal must use the delete wording');
  assert.ok(!/could not be loaded/i.test(note.words), 'a refused delete is never a failed list read');
});

test('a refused delete speaks chinese instead of blaming the list', async (t) => {
  fixture.setDeleteStatus(405);
  t.after(() => fixture.setDeleteStatus(200));
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(`${fixture.base}/blackboard?language=zh-CN`);
  await page.waitForSelector('.blackboard-history li .blackboard-history-delete', { timeout: 20000 });
  const rows = await page.evaluate(() => document.querySelectorAll('.blackboard-history li').length);
  assert.ok(rows > 0, 'the fixture needs rows before the refusal means anything');
  await page.click('.blackboard-history li .blackboard-history-delete');
  await page.waitForSelector('[data-blackboard-history-error-kind="delete"]', { timeout: 20000 });
  const note = await page.evaluate(() => document.querySelector('[data-blackboard-history-error="true"]').textContent.trim());
  assert.equal(note, '这块黑板没能擦掉。', 'the chinese refusal must name the deletion');
  assert.ok(!note.includes('已保存的黑板没能读取'), 'a refused delete never claims the list could not be read');
  const kept = await page.evaluate(() => document.querySelectorAll('.blackboard-history li').length);
  assert.equal(kept, rows, 'a refused delete keeps every row');
});

test('a refused erase keeps the board on screen and says so', async (t) => {
  fixture.setDeleteStatus(405);
  t.after(() => fixture.setDeleteStatus(200));
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(() => { window.confirm = () => true; });
  await page.goto(`${fixture.base}/blackboard/inst-a/bb-1`);
  await page.waitForSelector('.blackboard-more', { timeout: 20000 });
  const before = fixture.deletes.length;
  await page.click('.blackboard-more');
  await page.click('[data-blackboard-action="erase"]');
  await page.waitForSelector('[data-blackboard-action-error="erase"]', { timeout: 20000 });
  assert.equal(fixture.deletes.length, before + 1, 'the attempt must reach the proxy');
  const reason = ((await page.textContent('[data-blackboard-action-error="erase"]')) || '').trim();
  assert.equal(reason, 'The board could not be erased.',
    'a refused erase names the localized reason');
  assert.equal(/Blackboard request failed/i.test(reason), false,
    'the raw HTTP text never reaches the screen');
  const kept = await page.evaluate(() => ({
    frame: !!document.querySelector('iframe.blackboard-frame'),
    erase: !!document.querySelector('[data-blackboard-action="erase"]'),
    generic: !!document.querySelector('[data-blackboard-interim="error"]'),
  }));
  assert.equal(kept.frame, true, 'a refused erase must leave the board mounted');
  assert.equal(kept.erase, true, 'a refused erase must leave the action usable');
  assert.equal(kept.generic, false, 'a refused erase is not a board that failed to open');
});

test('a chinese board keeps the bar clean and names the refusal in chinese', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(() => { window.confirm = () => true; });
  await page.goto(`${fixture.base}/blackboard/inst-a/bb-1?language=zh-CN`);
  await page.waitForSelector('.blackboard-more', { timeout: 20000 });

  const chrome = await page.evaluate(() => ({
    links: document.querySelectorAll('a.blackboard-open, .blackboard-open').length,
    body: document.body.innerText,
  }));
  assert.equal(chrome.links, 0, 'the chinese header carries no open-as-page link');
  assert.equal(/Open as page|openExternally/i.test(chrome.body), false, 'no english leftover in the chinese chrome');
  assert.ok(chrome.body.includes('\u8fd4\u56de\u804a\u5929'), 'the chinese chrome really speaks chinese');

  fixture.setDeleteStatus(405);
  t.after(() => fixture.setDeleteStatus(200));
  await page.click('.blackboard-more');
  await page.click('[data-blackboard-action="erase"]');
  await page.waitForSelector('[data-blackboard-action-error="erase"]', { timeout: 20000 });
  const reason = ((await page.textContent('[data-blackboard-action-error="erase"]')) || '').trim();
  assert.equal(reason, '\u8fd9\u5757\u9ed1\u677f\u6ca1\u80fd\u64e6\u6389\u3002',
    'a refused erase names the localized chinese reason');
  assert.equal(/Blackboard request failed/i.test(reason), false,
    'the raw HTTP text never reaches a chinese screen');
});

test('a refused erase does not follow the reader to the next board', async (t) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  fixture.resetBoards();
  t.after(() => page.close());
  await page.addInitScript(() => { window.confirm = () => true; });
  await page.goto(`${fixture.base}/blackboard`);
  await page.waitForSelector('[data-blackboard-history="true"]', { timeout: 20000 });
  await page.click('a[href="/blackboard/inst-a/bb-1"]');
  await page.waitForSelector('.blackboard-more', { timeout: 20000 });
  fixture.setDeleteStatus(405);
  await page.click('.blackboard-more');
  await page.click('[data-blackboard-action="erase"]');
  await page.waitForSelector('[data-blackboard-action-error="erase"]', { timeout: 10000 });
  // Back to the list and into another board without reloading the page: the
  // mode keeps its React state across an in-page navigation.
  // In-page navigation: the shell keeps the same mode instance and only swaps
  // the board it points at, which is exactly how a refusal used to follow.
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.href = '/blackboard/inst-a/bb-3';
    document.body.appendChild(link);
    link.click();
  });
  await page.waitForSelector('h1 .blackboard-title:text-is("Pick one")', { timeout: 20000 });
  await page.waitForSelector('.blackboard-more', { timeout: 20000 });
  assert.equal(await page.locator('[data-blackboard-action-error="erase"]').count(), 0,
    'the next board must not show the previous refusal');
  // Coming back to the board that was refused must not resurrect the refusal.
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.href = '/blackboard/inst-a/bb-1';
    document.body.appendChild(link);
    link.click();
  });
  await page.waitForSelector('h1 .blackboard-title:text-is("Quarterly numbers")', { timeout: 20000 });
  assert.equal(await page.locator('[data-blackboard-action-error="erase"]').count(), 0,
    'reopening a board starts from a clean state');
  fixture.setDeleteStatus(200);
});

test('a refusal that lands after the reader moved on stays with its board', async (t) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  fixture.resetBoards();
  t.after(() => page.close());
  await page.addInitScript(() => { window.confirm = () => true; });
  fixture.setDeleteStatus(405);
  fixture.setDeleteDelay(1200);
  await page.goto(`${fixture.base}/blackboard`);
  await page.waitForSelector('[data-blackboard-history="true"]', { timeout: 20000 });
  await page.click('a[href="/blackboard/inst-a/bb-1"]');
  await page.waitForSelector('.blackboard-more', { timeout: 20000 });
  await page.click('.blackboard-more');
  await page.click('[data-blackboard-action="erase"]');
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.href = '/blackboard/inst-a/bb-3';
    document.body.appendChild(link);
    link.click();
  });
  await page.waitForSelector('h1 .blackboard-title:text-is("Pick one")', { timeout: 20000 });
  await page.waitForTimeout(1600);
  assert.equal(await page.locator('[data-blackboard-action-error="erase"]').count(), 0,
    'a late refusal must not surface on another board');
  fixture.setDeleteStatus(200);
  fixture.setDeleteDelay(0);
});

test('a loaded board keeps the bar quiet, and the instance line only diagnoses', async (t) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  fixture.resetBoards();
  t.after(() => page.close());
  await page.goto(`${fixture.base}/blackboard/inst-a/bb-1`);
  await page.waitForSelector('.blackboard-more', { timeout: 20000 });
  assert.equal(await page.locator('[data-blackboard-instance="true"]').count(), 0,
    'a healthy board has no instance subtitle');
  const actions = await page.locator('.blackboard-reload').innerText();
  assert.equal(/reload/i.test(actions), false, 'reload is an icon, not a text button');
  assert.equal(await page.locator('.blackboard-reload[aria-label]').count(), 1,
    'the reload control stays reachable by its accessible name');
  await page.goto(`${fixture.base}/blackboard/inst-a/bb-missing`);
  await page.waitForSelector('[data-blackboard-interim="error"]', { timeout: 20000 });
  assert.equal(await page.locator('[data-blackboard-instance="true"]').count(), 1,
    'a broken board still names the instance for diagnosis');
});

test('a late erase success never pulls a reader off another board', async (t) => {
  fixture.resetBoards();
  fixture.setDeleteStatus(200);
  fixture.setDeleteDelay(1200);
  t.after(() => {
    fixture.setDeleteStatus(200);
    fixture.setDeleteDelay(0);
    fixture.resetBoards();
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  t.after(() => page.close());
  await page.addInitScript(() => { window.confirm = () => true; });
  await openBoard(page, 'bb-1');
  await page.click('.blackboard-more');
  await page.click('[data-blackboard-action="erase"]');
  // Move to another board while the delete is still in flight. A
  // `/blackboard/...` anchor is routed in-app (no unload), so the request lives on.
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.href = '/blackboard/inst-a/bb-3';
    link.id = 'switch-board';
    document.body.appendChild(link);
    link.click();
  });
  await page.waitForFunction(() => new URL(location.href).pathname === '/blackboard/inst-a/bb-3', null, { timeout: 15000 });
  await page.waitForFunction(
    () => document.querySelector('[data-blackboard-status]')?.dataset.blackboardStatus === 'ready',
    null,
    { timeout: 15000 }
  );
  await page.waitForTimeout(2000);
  assert.ok(fixture.deletes.includes('bb-1'), 'the erase must have been sent for the board it was asked for');
  assert.equal(
    new URL(page.url()).pathname,
    '/blackboard/inst-a/bb-3',
    'a late 200 pulled the reader off the board they had moved to'
  );
  assert.equal(await page.locator('[data-blackboard-frame]').count(), 1, 'the board they moved to must stay on screen');
});

test('a late erase success after leaving the mode never steers the page', async (t) => {
  fixture.resetBoards();
  fixture.setDeleteStatus(200);
  fixture.setDeleteDelay(1200);
  t.after(() => {
    fixture.setDeleteStatus(200);
    fixture.setDeleteDelay(0);
    fixture.resetBoards();
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  t.after(() => page.close());
  await page.addInitScript(() => { window.confirm = () => true; });
  await openBoard(page, 'bb-1');
  await page.click('.blackboard-more');
  await page.click('[data-blackboard-action="erase"]');
  // Leaving the mode unmounts the board and the shell is a chat again. The
  // DELETE is still in flight; its late 200 must not steer the page back.
  await page.click('.blackboard-back');
  await page.waitForFunction(() => new URL(location.href).pathname === '/', null, { timeout: 15000 });
  await page.waitForTimeout(2000);
  assert.ok(fixture.deletes.includes('bb-1'), 'the erase must have been sent for the board it was asked for');
  assert.equal(
    new URL(page.url()).pathname,
    '/',
    'a late 200 must not pull the reader back once the mode is gone'
  );
  assert.equal(await page.locator('[data-blackboard-frame]').count(), 0, 'the board must stay closed');
});

test('erasing the board you are looking at still returns to the list', async (t) => {
  fixture.resetBoards();
  fixture.setDeleteStatus(200);
  fixture.setDeleteDelay(0);
  t.after(() => fixture.resetBoards());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  t.after(() => page.close());
  await page.addInitScript(() => { window.confirm = () => true; });
  await openBoard(page, 'bb-1');
  await page.click('.blackboard-more');
  await page.click('[data-blackboard-action="erase"]');
  await page.waitForFunction(() => new URL(location.href).pathname === '/blackboard', null, { timeout: 15000 });
  assert.equal(new URL(page.url()).pathname, '/blackboard', 'erasing the board you are on must return to the list');
  assert.equal(
    await page.locator('[data-blackboard-action="erase"]').count(),
    0,
    'the list has no board to erase'
  );
});

test('390x844: erase-all keeps sweeping pages until the server is really empty', async (t) => {
  fixture.resetBoards();
  fixture.seedBoards(120);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  t.after(() => fixture.resetBoards());

  await page.goto(`${fixture.base}/blackboard`);
  await page.waitForSelector('.blackboard-history li a', { timeout: 20000 });
  assert.equal(await page.locator('.blackboard-history li a').count(), 50, 'the list endpoint answers one 50-row page');

  const before = fixture.deletes.length;
  page.once('dialog', (dialog) => dialog.accept());
  await page.click('[data-blackboard-action="erase-all"]');

  await page.waitForSelector('[data-blackboard-welcome="true"]', { timeout: 60000 });
  assert.equal(fixture.deletes.length - before, 120, 'one confirm deletes every saved board, page after page');
  assert.equal(fixture.boardsRemaining(), 0, 'the server holds no board afterwards');

  await page.reload();
  await page.waitForSelector('[data-blackboard-welcome="true"]', { timeout: 20000 });
  assert.equal(await page.locator('.blackboard-history li a').count(), 0, 'a reload after the sweep still shows nothing');
  assert.equal(await page.locator('[data-blackboard-action="erase-all"]').count(), 0, 'the erase-all control is gone once nothing is saved');
});

test('390x844: erase-all clears every saved board behind one confirm, and Delete sits in the header', async (t) => {
  fixture.resetBoards();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());

  await page.goto(`${fixture.base}/blackboard`);
  await page.waitForSelector('.blackboard-history li a', { timeout: 20000 });
  const rowsBefore = await page.locator('.blackboard-history li a').count();
  const deletesBefore = fixture.deletes.length;

  // The list owns erasing everything; one confirm, then every row goes.
  page.once('dialog', (dialog) => dialog.accept());
  await page.click('[data-blackboard-action="erase-all"]');
  await page.waitForFunction(
    () => document.querySelectorAll('.blackboard-history li a').length === 0,
    { timeout: 20000 }
  );
  assert.equal(
    fixture.deletes.length - deletesBefore,
    rowsBefore,
    'every saved board was deleted through the same client call the rows use'
  );
  await page.waitForSelector('[data-blackboard-welcome="true"]', { timeout: 20000 });
  assert.equal(
    await page.locator('[data-blackboard-action="erase-all"]').count(),
    0,
    'an empty list has nothing left to erase'
  );

  // The detail page keeps its Delete inside the header menu, never over the board.
  fixture.resetBoards();
  await page.goto(`${fixture.base}/blackboard/inst-a/bb-1`);
  await page.waitForSelector('[data-blackboard-frame]', { timeout: 20000 });
  const geometry = await page.evaluate(() => {
    const bar = document.querySelector('.blackboard-bar');
    const control = document.querySelector('.blackboard-bar .blackboard-more');
    if (!bar || !control) return null;
    const button = control.getBoundingClientRect();
    const header = bar.getBoundingClientRect();
    return {
      label: control.getAttribute('aria-label'),
      floating: document.querySelectorAll('.blackboard-stage .blackboard-erase').length,
      insideHeader: button.top >= header.top - 1
        && button.bottom <= header.bottom + 1
        && button.right <= header.right + 1,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
    };
  });
  assert.ok(geometry, 'the detail page renders a More control in the header');
  assert.equal(geometry.floating, 0, 'nothing floats over the board any more');
  assert.equal(geometry.insideHeader, true, 'the control sits inside the header');
  assert.ok(geometry.label.length > 0, 'the control is labelled');
  assert.ok(geometry.overflow <= 0, 'the phone layout never scrolls sideways');
});

test('390x844: erase-all stays on the instance the user confirmed', async (t) => {
  // A: the instance the page shows. B: another one whose board this page never
  // rendered. The proxy hands the active connection to B right after the first
  // page of A is gone, exactly the drift the sweep must not follow.
  fixture.seedBoards(60, 'inst-a');
  fixture.seedBoards(1, 'inst-b');
  fixture.setActiveInstance('inst-a');
  fixture.switchActiveAfterDeletes(50, 'inst-b');
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  t.after(() => fixture.resetBoards());

  await page.goto(`${fixture.base}/blackboard`);
  await page.waitForSelector('.blackboard-history li a', { timeout: 20000 });

  page.once('dialog', (dialog) => dialog.accept());
  await page.click('[data-blackboard-action="erase-all"]');
  await page.waitForSelector('[data-blackboard-welcome="true"]', { timeout: 60000 });

  assert.equal(fixture.boardsRemaining('inst-a'), 0, 'every board of the confirmed instance goes');
  assert.equal(fixture.boardsRemaining('inst-b'), 1, 'the other instance keeps its board');
  assert.deepEqual(
    fixture.deletesByInstance.filter((entry) => entry.instance === 'inst-b'),
    [],
    'no delete may name the instance this page never showed',
  );
});

test('390x844: a sweep that loses the next page keeps the failure notice', async (t) => {
  fixture.seedBoards(60, 'inst-a');
  fixture.setActiveInstance('inst-a');
  // The first page goes, then the proxy drops the connection: the list can no
  // longer prove the instance is empty.
  fixture.failListAfterDeletes(50, 503);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  t.after(() => fixture.resetBoards());

  await page.goto(`${fixture.base}/blackboard`);
  await page.waitForSelector('.blackboard-history li a', { timeout: 20000 });

  page.once('dialog', (dialog) => dialog.accept());
  await page.click('[data-blackboard-action="erase-all"]');
  await page.waitForSelector('[data-blackboard-history-error="true"]', { timeout: 60000 });

  assert.equal(
    await page.locator('[data-blackboard-history-error-kind="delete"]').count(),
    1,
    'the localized erase failure is what the user sees',
  );
  assert.equal(
    await page.locator('[data-blackboard-welcome="true"]').count(),
    0,
    'the welcome page never stands in for a list that failed to load',
  );
});

test('390x844: deleting the last board through its row ends on the empty list, not on a failure notice', async (t) => {
  fixture.resetBoards();
  fixture.seedBoards(1);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  t.after(() => fixture.resetBoards());

  await page.goto(`${fixture.base}/blackboard`);
  await page.waitForSelector('.blackboard-history li a', { timeout: 20000 });

  const before = fixture.deletes.length;
  await page.click('.blackboard-history [data-blackboard-action="delete-board"]');

  await page.waitForSelector('[data-blackboard-welcome="true"]', { timeout: 20000 });
  assert.equal(fixture.deletes.length - before, 1, 'the row was deleted on the server');
  assert.equal(fixture.boardsRemaining(), 0, 'the server holds no board afterwards');
  assert.equal(
    await page.locator('[data-blackboard-history-state="failed"]').count(),
    0,
    'a successful delete must never be reported as a failed erase'
  );
});

test('390x844: a failed refresh after deleting leaves the list unconfirmed, never empty', async (t) => {
  fixture.resetBoards();
  fixture.seedBoards(51);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  t.after(() => fixture.resetBoards());

  await page.goto(`${fixture.base}/blackboard`);
  await page.waitForSelector('.blackboard-history li a', { timeout: 20000 });
  assert.equal(await page.locator('.blackboard-history li').count(), 50, 'the list answers one page of 50');

  // Every read after the first delete fails, so nothing can confirm what is left.
  fixture.failListAfterDeletes(1);
  for (let left = 49; left >= 0; left -= 1) {
    await page.locator('[data-blackboard-action="delete-board"]').first().click();
    await page.waitForFunction(
      (want) => document.querySelectorAll('.blackboard-history li').length === want,
      left,
      { timeout: 20000 },
    );
  }

  await page.waitForSelector('[data-blackboard-history-state="failed"]', { timeout: 20000 });
  assert.equal(
    await page.locator('[data-blackboard-welcome]').count(),
    0,
    'an unconfirmed list is never presented as empty',
  );
  assert.equal(
    fixture.boardsRemaining('inst-a'),
    1,
    'the board the page never showed is still on the server',
  );
});

test('compact board header keeps the frame and chat return accessible', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async url => { window.copied = url; } } });
    window.confirm = () => false;
  });
  await page.route('**/api/v1/blackboards/bb-1*', async route => {
    const response = await route.fetch();
    const json = await response.json();
    // Neither a library warning nor narration should take space in this layout check.
    Object.assign(json.blackboard, { libraries: [], narration: null, title: 'Long title '.repeat(30) });
    await route.fulfill({ response, json });
  });
  await openDeepLink(page);
  const bar = page.locator('.blackboard-bar');
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const box = await bar.boundingBox();
    assert.equal(box.height, width > 900 ? 44 : 48);
    assert.equal((await page.locator('.blackboard-stage').boundingBox()).y, box.y + box.height);
    assert.ok(await page.locator('.blackboard-back').isVisible());
    assert.equal(await page.locator('.blackboard-back span').isVisible(), width > 900);
    assert.equal(await bar.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  }
  await page.click('.blackboard-title');
  await page.waitForSelector('.blackboard-details');
  await page.keyboard.press('Escape');
  await page.click('.blackboard-more');
  await page.click('[data-blackboard-action="copy"]');
  await page.waitForFunction(() => window.copied === location.origin + '/blackboard/inst-a/bb-1');
  await page.click('[data-blackboard-action="fullscreen"]');
  assert.equal((await page.locator('.blackboard-stage').boundingBox()).height, 844);
  await page.click('.blackboard-restore');
  const before = fixture.deletes.length;
  await page.click('.blackboard-more');
  await page.click('[data-blackboard-action="erase"]');
  assert.equal(fixture.deletes.length, before);
  await page.click('.blackboard-back');
  await page.waitForSelector('#composer');
});
