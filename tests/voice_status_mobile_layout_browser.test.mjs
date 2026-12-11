import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createVoiceStatusBrowserFixture } from './helpers/voiceStatusBrowserFixture.mjs';

let fixture;
before(async () => { fixture = await createVoiceStatusBrowserFixture(); });
after(async () => { await fixture?.close(); });

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  deviceScaleFactor: 3, permissions: ['microphone'] };
const LANDSCAPE = { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true,
  deviceScaleFactor: 3, permissions: ['microphone'] };
const DESKTOP = { viewport: { width: 1280, height: 900 } };

// Sample the painted status blocks for the whole interaction: a transient phase
// such as "Finishing recording…" only exists for a few frames, so the click-and-
// inspect loop cannot catch it.
const SAMPLER = () => {
  window.__statusFrames = [];
  const sample = () => {
    const rects = [...document.querySelectorAll('.voice-recorder-status')].map(element => {
      const rect = element.getBoundingClientRect();
      const stack = element.parentElement?.classList.contains('voice-status-stack') ? element.parentElement : null;
      return { text: element.textContent.trim(), top: rect.top, bottom: rect.bottom,
        left: rect.left, right: rect.right, height: rect.height,
        row: stack ? getComputedStyle(stack).gridRowStart : 'auto',
        clipped: element.scrollHeight > element.clientHeight + 1 };
    });
    const panel = document.querySelector('.panel')?.getBoundingClientRect();
    window.__statusFrames.push({ at: performance.now(), panel: panel && { top: panel.top, bottom: panel.bottom }, rects });
    window.__sampleFrame = requestAnimationFrame(sample);
  };
  sample();
};

function overlapFree(frames) {
  const failures = [];
  for (const frame of frames) {
    const painted = frame.rects.filter(rect => rect.height > 0);
    for (let index = 1; index < painted.length; index += 1) {
      const previous = painted[index - 1], current = painted[index];
      if (current.top < previous.bottom - 0.5 && previous.top < current.bottom - 0.5) {
        failures.push({ a: previous, b: current });
      }
    }
  }
  return failures;
}

async function open(browser, query, options) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(fixture.base + '/' + query);
  await page.waitForFunction(() => window.fixture?.ready === true);
  await page.waitForSelector('.panel .composer-field textarea');
  return { context, page, errors };
}

async function startRecording(page) {
  await page.locator('.panel .voice-recorder-button').focus();
  await page.keyboard.press(' ');
  await page.waitForFunction(() => /Recording/.test(document.querySelector('.voice-recorder-status')?.textContent || ''),
    null, { timeout: 15000 });
}

async function readStatuses(page) {
  return page.evaluate(() => [...document.querySelectorAll('.voice-recorder-status')].map(element => {
    const rect = element.getBoundingClientRect();
    const stack = element.parentElement?.classList.contains('voice-status-stack') ? element.parentElement : null;
    return { text: element.textContent.trim(), row: stack ? getComputedStyle(stack).gridRowStart : 'auto',
      inStack: Boolean(stack), stackOverflow: stack ? stack.scrollHeight > stack.clientHeight + 1 : false,
      visible: rect.height > 0 && getComputedStyle(element).display !== 'none',
      top: rect.top, bottom: rect.bottom, height: rect.height,
      clipped: element.scrollHeight > element.clientHeight + 1,
      buttons: [...element.querySelectorAll('button')].map(button => ({
        text: button.textContent.trim(), disabled: button.disabled,
        bottom: button.getBoundingClientRect().bottom,
      })),
    };
  }));
}

test('phone: every recorder phase stays on its own line while a transcription is pending', async t => {
  const browser = await chromium.launch({ headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  t.after(() => browser.close());
  const { context, page, errors } = await open(browser, '?pending-voice&voice-send=ok', PHONE);
  t.after(() => context.close());

  const pendingOnly = await readStatuses(page);
  assert.equal(pendingOnly.length, 1);
  assert.match(pendingOnly[0].text, /transcribing/i);

  await page.evaluate(SAMPLER);
  await startRecording(page);
  const recording = await readStatuses(page);
  assert.equal(recording.length, 2, 'recording keeps the pending transcription line visible');
  await page.waitForTimeout(1200);
  await page.keyboard.press(' ');
  await page.waitForFunction(() => window.fixture.sends > 0, null, { timeout: 20000 });
  await page.waitForFunction(() => /Recording sent/.test(document.querySelectorAll('.voice-recorder-status')[0]?.textContent || ''),
    null, { timeout: 10000 });
  await page.waitForTimeout(250);
  const frames = await page.evaluate(() => { cancelAnimationFrame(window.__sampleFrame); return window.__statusFrames; });

  assert.deepEqual(errors, []);
  assert.deepEqual(overlapFree(frames), [], 'no sampled frame may paint two status lines on top of each other');
  const dual = frames.filter(frame => frame.rects.filter(rect => rect.height > 0).length === 2);
  assert.ok(dual.length > 0, 'the recorder line and the pending line do coexist during the flow');
  assert.ok(dual.every(frame => frame.rects[0].row === '6' && frame.rects[1].row === '6'),
    'the shared status area owns one grid row and stacks inside it');
  assert.ok(dual.every(frame => frame.rects[0].bottom <= frame.rects[1].top + 0.5), 'the two lines stack, never overlay');
  assert.ok(frames.every(frame => frame.rects.every(rect => !rect.clipped)), 'no status line is clipped');
  assert.ok(frames.every(frame => frame.rects.filter(rect => rect.height > 0).every(rect => rect.top >= (frame.panel?.top ?? rect.top)
    && rect.bottom <= (frame.panel?.bottom ?? rect.bottom) + 0.5)), 'status lines stay inside the chat panel');

  // A phone shows one line per stage: once the same recording is reported by its
  // transcription line, the superseded "Recording sent." notice is not painted.
  const sent = await readStatuses(page);
  const painted = sent.filter(status => status.visible);
  assert.equal(painted.length, 1, 'the phone paints one line per stage: ' + JSON.stringify(sent));
  assert.match(painted[0].text, /transcribing/i);
  assert.equal(painted[0].row, '6');
  assert.ok(!painted[0].clipped, 'the surviving transcription line is readable');
  assert.ok(sent.some(status => !status.visible && /Recording sent/.test(status.text)),
    'the superseded notice stays in the page but takes no line');
});

test('phone: the sent notice returns once the transcription ends and the Run keeps going', async t => {
  const browser = await chromium.launch({ headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  t.after(() => browser.close());
  const { context, page, errors } = await open(browser, '?pending-voice&voice-send=ok', PHONE);
  t.after(() => context.close());
  t.after(() => fixture.setTranscriptionPending(true));

  await startRecording(page);
  await page.waitForTimeout(1200);
  await page.keyboard.press(' ');
  await page.waitForFunction(() => window.fixture.sends > 0, null, { timeout: 20000 });
  await page.waitForFunction(() => /Recording sent/.test(document.querySelectorAll('.voice-recorder-status')[0]?.textContent || ''),
    null, { timeout: 10000 });

  const transcribing = (await readStatuses(page)).filter(status => status.visible);
  assert.equal(transcribing.length, 1, 'one line per stage while transcribing: ' + JSON.stringify(transcribing));
  assert.match(transcribing[0].text, /transcribing/i);

  // The very same recording and the very same in-flight Run: only the
  // transcription step finishes, so the follow-up line leaves the status area.
  fixture.setTranscriptionPending(false);
  await page.waitForFunction(() => {
    const painted = [...document.querySelectorAll('.voice-recorder-status')]
      .filter(element => element.getBoundingClientRect().height > 0 && getComputedStyle(element).display !== 'none');
    return painted.length === 1 && /Recording sent/.test(painted[0].textContent);
  }, null, { timeout: 15000 });

  const settled = await readStatuses(page);
  assert.equal(settled.length, 1, 'the transcription line leaves with its step: ' + JSON.stringify(settled));
  assert.match(settled[0].text, /Recording sent/);
  assert.ok(settled[0].visible, 'the sent feedback is painted instead of an empty status area');
  assert.equal(settled[0].row, '6');
  assert.ok(!settled[0].clipped, 'the surviving sent line stays readable');
  assert.deepEqual(errors, []);
});

test('phone: a failed send keeps its retry and delete actions reachable', async t => {
  const browser = await chromium.launch({ headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  t.after(() => browser.close());
  const { context, page, errors } = await open(browser, '?pending-voice&voice-send=fail', PHONE);
  t.after(() => context.close());

  await startRecording(page);
  await page.waitForTimeout(1200);
  await page.keyboard.press(' ');
  await page.waitForFunction(() => window.fixture.sends > 0, null, { timeout: 20000 });
  await page.waitForFunction(() => /not confirmed|could not/i.test(document.querySelectorAll('.voice-recorder-status')[0]?.textContent || ''),
    null, { timeout: 10000 });

  const statuses = await readStatuses(page);
  assert.equal(statuses.length, 2, 'failed send and pending transcription are both reported');
  assert.ok(statuses.every(status => status.inStack && !status.clipped) && errors.length === 0);
  const retry = statuses[0].buttons.find(button => /send again|retry/i.test(button.text));
  assert.ok(retry, 'the failed line keeps its retry action');
  assert.equal(retry.disabled, false);
  assert.ok(retry.bottom <= 844, 'the retry action is not pushed off screen');

  await page.locator('.voice-recorder-status button', { hasText: /send again|retry/i }).first().click();
  await page.waitForFunction(() => window.fixture.sends > 1, null, { timeout: 10000 });
});

test('phone: the recorder confirmation owns the area alone and keeps its buttons', async t => {
  const browser = await chromium.launch({ headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  t.after(() => browser.close());
  const { context, page, errors } = await open(browser, '?pending-voice&voice-send=confirm', PHONE);
  t.after(() => context.close());

  await startRecording(page);
  await page.waitForTimeout(1200);
  await page.keyboard.press(' ');
  await page.waitForFunction(() => window.fixture.sends > 0, null, { timeout: 20000 });
  await page.waitForSelector('.voice-recorder-status.voice-confirmation', { timeout: 10000 });

  const statuses = await readStatuses(page);
  assert.equal(statuses.length, 1, 'the pending line yields to the recorder confirmation');
  assert.match(statuses[0].text, /fixture transcript/);
  assert.ok(statuses[0].buttons.length >= 2 && !statuses[0].clipped && errors.length === 0);
});

test('landscape phone: two status lines still fit the bounded status row', async t => {
  const browser = await chromium.launch({ headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  t.after(() => browser.close());
  const { context, page, errors } = await open(browser, '?pending-voice&voice-send=ok', LANDSCAPE);
  t.after(() => context.close());

  await startRecording(page);
  await page.waitForTimeout(1200);
  const recording = await readStatuses(page);
  assert.equal(recording.length, 2, 'a recording keeps its own line next to the pending transcription');
  assert.ok(recording.every(status => status.visible && status.inStack && !status.clipped && !status.stackOverflow),
    'both recording-stage lines stay readable in the short viewport: ' + JSON.stringify(recording));
  assert.ok(recording[0].bottom <= recording[1].top + 0.5,
    'the two lines stack instead of overlaying: ' + JSON.stringify(recording));

  await page.keyboard.press(' ');
  await page.waitForFunction(() => window.fixture.sends > 0, null, { timeout: 20000 });
  await page.waitForFunction(() => /Recording sent/.test(document.querySelectorAll('.voice-recorder-status')[0]?.textContent || ''),
    null, { timeout: 10000 });
  const statuses = (await readStatuses(page)).filter(status => status.visible);
  assert.equal(statuses.length, 1, 'the transcription line alone reports the recording after it was sent');
  assert.match(statuses[0].text, /transcribing/i);
  assert.ok(!statuses[0].clipped && !statuses[0].stackOverflow, 'the surviving line stays readable');
  assert.deepEqual(errors, []);
});

test('landscape phone: the single recorder status keeps its actions inside the row', async t => {
  const browser = await chromium.launch({ headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  t.after(() => browser.close());
  // No pending voice: this is the recording stage on its own, the case the
  // bounded 12% status row used to clip.
  const { context, page, errors } = await open(browser, '', LANDSCAPE);
  t.after(() => context.close());

  await startRecording(page);
  await page.waitForTimeout(600);
  const [recording] = await readStatuses(page);
  assert.ok(recording, 'the recorder reports its recording stage');
  assert.equal(recording.row, '6');
  assert.ok(!recording.clipped, 'a single status line is not clipped: ' + JSON.stringify(recording));
  assert.ok(!recording.stackOverflow, 'the status row does not scroll its own actions out of reach');
  const layout = await page.evaluate(() => {
    const stack = document.querySelector('.voice-status-stack');
    const composer = document.querySelector('.panel .composer-field textarea');
    const transcript = document.querySelector('.chat-transcript');
    return { stack: stack.getBoundingClientRect().height, content: stack.scrollHeight,
      composerBottom: composer.getBoundingClientRect().bottom,
      transcriptHeight: transcript?.getBoundingClientRect().height ?? 0,
      viewport: window.innerHeight };
  });
  assert.ok(layout.stack + 0.5 >= layout.content, 'the status row is as tall as its content: ' + JSON.stringify(layout));
  assert.ok(layout.composerBottom <= layout.viewport, 'the composer stays on screen');
  assert.ok(layout.transcriptHeight >= 64, 'the transcript keeps its share of the short viewport');
  const actions = recording.buttons;
  assert.ok(actions.length >= 2, 'recording still offers finish and cancel');
  assert.ok(actions.every(button => button.bottom <= recording.bottom + 0.5),
    'every recording action is fully inside the status row: ' + JSON.stringify(recording));
  assert.ok(actions.every(button => button.bottom <= layout.viewport), 'no action is pushed off screen');
  assert.deepEqual(errors, []);
});

test('desktop: the status area is unchanged and never overlaps', async t => {
  const browser = await chromium.launch({ headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  t.after(() => browser.close());
  const { context, page, errors } = await open(browser, '?pending-voice&voice-send=ok', DESKTOP);
  t.after(() => context.close());

  await startRecording(page);
  await page.waitForTimeout(1200);
  await page.keyboard.press(' ');
  await page.waitForFunction(() => window.fixture.sends > 0, null, { timeout: 20000 });
  await page.waitForFunction(() => /Recording sent/.test(document.querySelectorAll('.voice-recorder-status')[0]?.textContent || ''),
    null, { timeout: 10000 });
  await page.waitForTimeout(250);
  const statuses = await readStatuses(page);
  assert.equal(statuses.length, 2);
  assert.ok(statuses[0].bottom <= statuses[1].top + 0.5, 'desktop stacks the two lines: ' + JSON.stringify(statuses));
  assert.ok(statuses.every(status => status.row === 'auto'), 'desktop keeps automatic placement');

  // Desktop never drops the sent notice; once the transcription line exits the
  // recorder line simply stays alone.
  fixture.setTranscriptionPending(false);
  t.after(() => fixture.setTranscriptionPending(true));
  await page.waitForFunction(() => document.querySelectorAll('.voice-recorder-status').length === 1
    && /Recording sent/.test(document.querySelector('.voice-recorder-status')?.textContent || ''),
  null, { timeout: 15000 });
  assert.deepEqual(errors, []);
});
