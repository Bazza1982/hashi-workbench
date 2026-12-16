import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { SpeechReadingStore } from '../server/speech_reading_store.js';
import { handleSpeechJob } from '../server/speech_jobs.js';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { voiceOwners } from '../src/features/chat-panel/voiceReplyOwner.js';
import { normalizeMessages } from '../src/features/chat-panel/messagePolicy.js';
import { finalVoiceReply, lastSpeakableAssistantReply } from '../src/features/chat-panel/speechPresentation.js';
import { mergeTranscriptMessages } from '../src/features/workbench-runtime/transcriptStatePolicy.js';
import { waveform } from '../src/features/chat-panel/useVoicePeaks.js';
import { chromium, expect } from '@playwright/test';
import { createVoiceStatusBrowserFixture } from './helpers/voiceStatusBrowserFixture.mjs';

test('legacy voice replies require a unique exact answer in the original session', () => {
  const original = { role: 'assistant', content: 'A', sessionId: 's', requestId: 'x' };
  const later = { ...original, requestId: 'y' };
  const saved = { reason: 'voice_reply', source: { session_id: 's', message_key: '' }, preview: 'A' };
  assert.equal(voiceOwners([original], [saved], 's').get(original), saved);
  assert.equal(voiceOwners([original, later], [saved], 's').size, 0);
  assert.equal(voiceOwners([{ ...original, sessionId: 'other' }], [saved], 's').size, 0);
  saved.source.message_key = 'request:x';
  assert.equal(voiceOwners([original, later], [saved], 's').get(original), saved);
});

test('voice ownership follows the feed, merged transcript, frozen window and clean snapshot', () => {
  const raw = { session_id: 's', context_generation: 1, role: 'assistant', kind: 'final', canonical: true,
    content: 'Same text', run_id: 'r', request_id: 'q', message_id: 'msg_live' };
  const [feed] = normalizeMessages([{ ...raw, source: 'frontend-feed:final' }]);
  const [snapshot] = normalizeMessages([{ ...raw, message_ref: 'run:r:assistant', source: 'session-api' }]);
  const [merged] = mergeTranscriptMessages([feed], [{ ...snapshot, messageId: undefined }]);
  const record = { id: 'a', reason: 'voice_reply', preview: raw.content, created_at: '2026-12-14T01:10:00Z',
    source: { session_id: 's', context_generation: '1', message_key: 'msg_live' } };
  assert.equal(finalVoiceReply([feed], 'q').messageRef, 'run:r:assistant');
  assert.equal(lastSpeakableAssistantReply([feed]).messageRef, 'run:r:assistant');
  const later = { ...snapshot, messageId: 'msg_other', messageRef: 'run:other:assistant', requestId: 'q2', runId: 'other' };
  for (const row of [feed, merged, snapshot]) {
    for (const key of ['msg_live', 'run:r:assistant', 'request:q']) {
      const saved = { ...record, source: { ...record.source, message_key: key } };
      assert.equal(voiceOwners([row, later], [saved], 's').get(row), saved);
    }
  }
  assert.equal(voiceOwners([snapshot], [record], 's', { visibleMessages: [feed] }).get(feed), record);
  const unkeyed = { ...record, source: { ...record.source, message_key: '' } };
  assert.equal(voiceOwners([later], [unkeyed], 's', { visibleMessages: [feed] }).size, 0);
  assert.equal(voiceOwners([later], [record], 's').size, 0);
  assert.equal(voiceOwners([snapshot, { ...snapshot }], [record], 's').size, 0);
  for (const fields of [{ sessionId: 'other' }, { contextGeneration: 2 }, { role: 'user' }, { kind: 'provisional' }]) {
    assert.equal(voiceOwners([{ ...snapshot, ...fields }], [record], 's').size, 0);
  }
  const newer = { ...record, id: 'b', created_at: '2026-12-14T01:11:00Z' };
  for (const records of [[record, newer], [newer, record]]) {
    assert.equal(voiceOwners([snapshot], records, 's').get(snapshot), newer);
    assert.equal(voiceOwners([snapshot], records, 's', { activeId: 'a' }).get(snapshot), record);
  }
});

test('peaks track the position of audible samples, including a final partial bin', () => {
  const samples = new Float32Array(101);
  samples[100] = -.8;
  const levels = waveform(samples);
  assert.equal(levels.length, 46);
  assert.equal(levels[45], 100);
  assert.ok(levels.slice(0, -1).every(level => level < 10));
});

const tone = await readFile(new URL('./fixtures/voice-bubble-tone.ogg', import.meta.url));
const entryPoint = fileURLToPath(new URL('./fixtures/voiceBubbleBrowser.jsx', import.meta.url));

function configure(app, partCount = 1, store) {
  const records = new Map();
  app.get('/api/transcript/alpha/attachments/prompt/recording', (_req, res) => res.type('audio/ogg').send(tone));
  if (store) {
    const jobs = { readingStore: store, jobs: new Map(),
      dependencies: { registry: { active: () => ({ id: 'fixture-connection' }) } } };
    app.delete('/api/agents/:agentId/speech/readings/:jobId', (req, res) =>
      handleSpeechJob(req, res, jobs, 'saved-delete'));
    app.get('/api/agents/:agent/speech/readings', async (req, res) =>
      res.json({ ok: true, ...await store.list(req.query.connection_id, req.params.agent) }));
  }
  app.get('/api/agents/:agent/speech/readings', (req, res) => res.json({
    ok: true, records: [...records.values()].filter(record => record.agent === req.params.agent),
  }));
  app.post('/api/agents/:agent/speech', async (req, res) => {
    const reading = {
      id: randomUUID(),
      agent: req.params.agent, connection_id: req.body.connection_id, source: req.body.source,
      reason: req.body.reason, state: 'completed', created_at: '2026-12-14T01:10:00Z',
      parts: Array.from({ length: partCount }, (_, index) => ({ index, size_bytes: tone.length, media_type: 'audio/ogg' })),
    };
    if (store) {
      const dir = await store.create(reading.connection_id, reading.agent,
        { ...reading, version: 1, sort_key: reading.created_at });
      await writeFile(join(dir, '0.ogg'), tone);
    }
    records.set(reading.id, reading);
    res.status(202).json({ ok: true, protocol: 'speech-parts-v1', job_id: reading.id, reading });
  });
  app.get('/api/agents/:agent/speech/readings/:id', (req, res) => {
    const reading = records.get(req.params.id);
    res.json({ ok: true, protocol: 'speech-parts-v1', state: 'completed', available: partCount, total: partCount,
      parts: reading.parts, reading });
  });
  app.get('/api/agents/:agent/speech/readings/:id/audio', (_req, res) => res.type('audio/ogg')
    .set('x-hashi-audio-offset', '0').set('x-hashi-audio-size', String(tone.length)).send(tone));
}

for (const [name, contextOptions] of [
  ['desktop', { viewport: { width: 1280, height: 900 } }],
  ['mobile', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
]) {
  for (const reason of ['message_read_aloud', 'voice_reply']) {
    test(name + ' ' + reason + ' voice footer preserves long text width and follows the latest message', async t => {
      const fixture = await createVoiceStatusBrowserFixture({ entryPoint, configure });
      t.after(() => fixture.close());
      const browser = await chromium.launch({ headless: true,
        executablePath: process.env.WORKBENCH_TEST_CHROMIUM_PATH || undefined,
        args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
      t.after(() => browser.close());
      const page = await browser.newPage(contextOptions);
      await page.goto(fixture.base + '?long');
      const row = page.locator('[data-message-key="answer"]');
      const body = row.locator('.message-copy-content');
      await body.waitFor();
      const measure = () => body.evaluate(el => [el.offsetWidth, el.offsetHeight, getComputedStyle(el).fontSize]);
      const before = await measure();
      await page.evaluate(value => window.voiceFixture.generate(value).then(() => null), reason);
      const play = row.locator('.voice-bubble-toggle');
      await expect(play).toBeVisible();
      assert.deepEqual(await measure(), before);
      await expect.poll(() => play.evaluate(button => {
        const msg = button.closest('.msg');
        return button.getBoundingClientRect().top >= msg.querySelector('.message-copy-content').getBoundingClientRect().bottom
          && button.getBoundingClientRect().bottom <= msg.closest('.chat').getBoundingClientRect().bottom + 1;
      })).toBe(true);
      if (process.env.WORKBENCH_VOICE_SCREENSHOTS) await page.screenshot({
        path:join(process.env.WORKBENCH_VOICE_SCREENSHOTS, name+'-footer.png') });
      const toggle = row.locator('.voice-bubble-text-toggle');
      await toggle.click();
      await expect(body).toBeHidden();
      await toggle.click();
      assert.deepEqual(await measure(), before);
      const chat = page.locator('.chat[data-voice-transcript="active"]');
      await chat.hover();
      await page.mouse.wheel(0, -240);
      await expect(page.locator('.chat-jump-to-latest')).toBeVisible();
      await chat.evaluate(el => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const top = await chat.evaluate(el => el.scrollTop);
      assert.ok(top > 0);
      await page.evaluate(value => window.voiceFixture.generate(value).then(() => null), reason);
      await expect(row.locator('audio.msg-voice-player')).toHaveCount(1);
      await expect(page.locator('.chat-jump-to-latest')).toBeVisible();
      assert.equal(await chat.evaluate(el => el.scrollTop), top);
    });
  }

  test(name + ' floating player clears navigation and stays operable after dragging', async t => {
    const fixture = await createVoiceStatusBrowserFixture({ entryPoint, configure: app => configure(app, 2) });
    t.after(() => fixture.close());
    const browser = await chromium.launch({ headless: true,
      executablePath: process.env.WORKBENCH_TEST_CHROMIUM_PATH || undefined,
      args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
    t.after(() => browser.close());
    const page = await browser.newPage(contextOptions);
    page.setDefaultTimeout(4000);
    await page.goto(fixture.base + '?rich');
    await page.evaluate(() => window.voiceFixture.generate('message_read_aloud').then(() => null));
    const audio = page.locator('[data-message-key="answer"] audio.msg-voice-player');
    await expect.poll(() => audio.evaluate(a => a.currentTime)).toBeGreaterThan(.1);
    await audio.evaluate(a => { window.original = a; window.voiceFixture.away(true); });
    const dock = page.locator('.reading-dock:visible');
    const clear = () => dock.evaluate(el => {
      const r = el.getBoundingClientRect();
      const bar = document.querySelector('.ticker-footer, .mobile-bottom-nav');
      return r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= (document.fullscreenElement || document.querySelector('.vd-page-fullscreen-shell') ? innerHeight : bar.getBoundingClientRect().top)
        && [...el.querySelectorAll('button')].filter(b => b.getClientRects().length).every(b => {
          const box = b.getBoundingClientRect();
          return b.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        });
    });
    await expect.poll(clear).toBe(true);
    await page.locator('.ticker-footer, .mobile-bottom-nav').evaluate(el => {
      el.style.flex = '0 0 112px';
      el.style.height = '112px';
    });
    await expect.poll(clear).toBe(true);
    if (name === 'desktop') {
      await page.locator('.canvas-layout').evaluate(el => el.requestFullscreen());
      await expect.poll(clear).toBe(true);
      await page.evaluate(() => document.exitFullscreen());
      await expect.poll(clear).toBe(true);
    }
    const handle = dock.getByRole('button', { name: 'Move player' });
    const { x, y } = await handle.boundingBox();
    if (name === 'mobile') {
      const cdp = await page.context().newCDPSession(page);
      for (const [type, offset] of [['touchStart', 0], ['touchMove', -140], ['touchEnd', null]]) {
        await cdp.send('Input.dispatchTouchEvent', { type,
          touchPoints: offset === null ? [] : [{x:x+12, y:y+15+offset}] });
      }
    } else {
      await page.mouse.move(x + 12, y + 15);
      await page.mouse.down();
      await page.mouse.move(x + 180, y - 140);
      await page.mouse.up();
    }
    await expect.poll(async () => (await handle.boundingBox()).y).toBeLessThan(y - 90);
    if (name === 'desktop') {
      const before = await handle.boundingBox();
      await page.evaluate(() => window.voiceFixture.full(true));
      await expect(page.locator('body > .vd-page-fullscreen-shell')).toBeVisible();
      await expect.poll(clear).toBe(true);
      await page.mouse.move(before.x + 12, before.y + 15);
      await page.mouse.down();
      await page.mouse.move(before.x - 90, before.y - 60);
      await page.mouse.up();
      await expect.poll(async () => (await handle.boundingBox()).x).toBeLessThan(before.x - 50);
      await dock.locator('.voice-bubble-toggle').click();
      await expect.poll(() => page.evaluate(() => window.original.paused)).toBe(true);
      await dock.locator('.voice-bubble-toggle').click();
      await page.evaluate(() => window.voiceFixture.full(false));
      await expect.poll(() => handle.boundingBox()).toEqual(before);
      assert.ok(await dock.locator('audio.msg-voice-player').evaluate(a => a === window.original && !a.paused));
    }
    await handle.press('ArrowDown');
    await expect.poll(clear).toBe(true);
    await dock.locator('.voice-bubble-toggle').click();
    await expect.poll(() => page.evaluate(() => window.original.paused)).toBe(true);
    await dock.locator('.voice-bubble-toggle').click();
    await dock.locator('.reading-return').click();
    await expect(dock).toHaveCount(0);
    assert.equal(await audio.evaluate(a => a === window.original && !a.paused), true);
    for (const mode of ['blackboard', 'deep', 'supervision']) {
      await page.evaluate(m => window.voiceFixture.visit(m), mode);
      await expect(page.locator('[data-view="' + (mode === 'deep' ? 'blackboard' : mode) + '"]')).toBeVisible();
      if (mode === 'deep') await expect(page).toHaveURL(/\/blackboard\/msi\//);
      await dock.locator('.reading-return').click();
      await expect(page.locator('.workbench-screen')).toBeVisible();
      await expect(page).not.toHaveURL(/\/blackboard\//);
      await expect(page.locator('[data-message-key="answer"]')).toBeVisible();
      assert.ok(await audio.evaluate(a => a === window.original && !a.paused));
    }
    await page.evaluate(() => window.voiceFixture.away(true));
    await page.setViewportSize({ width: 350, height: 440 });
    await expect.poll(clear).toBe(true);
    await page.evaluate(() => window.voiceFixture.full(true));
    await expect(page.locator('body > .vd-page-fullscreen-shell')).toBeVisible();
    await dock.getByRole('button', { name: 'Close player' }).click();
    await expect(dock).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.original.paused)).toBe(true);
  });

  test(name + ' manual reading uses one player in the message and across navigation', async t => {
    const fixture = await createVoiceStatusBrowserFixture({ entryPoint, configure: app => configure(app, 2) });
    t.after(() => fixture.close());
    const browser = await chromium.launch({ headless: true,
      executablePath: process.env.WORKBENCH_TEST_CHROMIUM_PATH || undefined,
      args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
    t.after(() => browser.close());
    const page = await browser.newPage(contextOptions);
    page.setDefaultTimeout(4500);
    let jobs = 0;
    page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/speech')) jobs++; });
    await page.goto(fixture.base + '?rich');
    const row = page.locator('[data-message-key="answer"]');
    const read = async () => {
      await row.locator('strong').first().click({ button: 'right' });
      await page.getByRole('menuitem', { name: /read aloud/i }).click();
    };
    await expect(row.locator('.voice-bubble')).toHaveCount(0);
    await read();
    const bubble = row.locator('.voice-bubble');
    await expect(bubble).toHaveCount(1, { timeout: 2200 });
    const audio = bubble.locator('audio.msg-voice-player');
    const mini = page.locator('.reading-dock:visible');
    await expect.poll(() => audio.evaluate(a => a.currentTime)).toBeGreaterThan(.2);
    await expect(mini).toHaveCount(0);
    await expect(row.locator('.reading-heading, audio[controls]')).toHaveCount(0);
    await expect(bubble.locator(name === 'mobile' ? 'button[data-resource-copy]' : 'a')).toContainText('Notes');
    await expect(bubble.locator('pre')).toContainText('const day');
    await expect(bubble.locator('.voice-bubble-time')).toContainText('0:16');
    await expect(bubble.locator('.voice-bubble-wave span')).toHaveCount(46);
    const shots = process.env.WORKBENCH_VOICE_SCREENSHOTS;
    if (shots) await page.screenshot({path:join(shots, name+'-inline.png')});
    await bubble.getByRole('slider').fill('10');
    await expect.poll(() => audio.evaluate(a => a.dataset.speechPart)).toBe('1');
    await expect.poll(() => audio.evaluate(a => a.currentTime)).toBeGreaterThan(1.8);
    await bubble.locator('.voice-bubble-rate').click();
    await audio.evaluate(a => { window.original = a; window.startAt = a.currentTime; window.voiceFixture.open('beta'); });
    await expect(mini).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => window.original.currentTime - window.startAt)).toBeGreaterThan(.2);
    assert.ok(await mini.evaluate(el => el.getBoundingClientRect().height <= 60 && el.scrollWidth <= el.clientWidth + 1
      && getComputedStyle(el).position === 'fixed'));
    await expect.poll(() => mini.evaluate(el => {
      const field = [...document.querySelectorAll('.composer-field')].find(f => f.getClientRects().length);
      return field && el.getBoundingClientRect().bottom <= field.getBoundingClientRect().top;
    })).toBe(true);
    if (shots) await page.screenshot({path:join(shots, name+'-mini.png')});
    await mini.getByRole('button', { name: /back to reading/i }).click();
    await expect.poll(() => audio.evaluate(a => a === window.original && !a.paused && a.playbackRate === 1.5)).toBe(true);
    await expect(mini).toHaveCount(0);
    await bubble.locator('.voice-bubble-toggle').click();
    await read();
    await expect.poll(() => audio.evaluate(a => !a.paused)).toBe(true);
    assert.equal(jobs, 1);
    await audio.evaluate(a => { a.currentTime = a.duration - .6; window.voiceFixture.open('beta'); });
    await expect.poll(() => page.evaluate(() => window.original.ended)).toBe(true);
    await expect(mini).toHaveCount(0);
    await page.evaluate(() => window.voiceFixture.open('alpha'));
    await expect(bubble).toBeVisible();
    await page.reload();
    await expect(bubble.locator('.voice-bubble-time')).toContainText('0:16');
    assert.equal(jobs, 1);
  });

  test(name + ' keeps a playing voice reply during transcript refresh', async t => {
    const fixture = await createVoiceStatusBrowserFixture({ entryPoint, configure });
    t.after(() => fixture.close());
    const browser = await chromium.launch({ headless: true,
      executablePath: process.env.WORKBENCH_TEST_CHROMIUM_PATH || undefined,
      args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
    t.after(() => browser.close());
    const page = await browser.newPage(contextOptions);
    page.setDefaultTimeout(5000);
    const key = name === 'mobile' ? 'legacy' : 'request';
    const url = fixture.base + '?refresh=' + key;
    let syntheses = 0;
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().endsWith('/speech')) syntheses++;
    });
    await page.goto(url);
    await page.waitForFunction(() => Boolean(window.voiceFixture));
    await page.evaluate(() => window.voiceFixture.generate('voice_reply').then(() => null));
    const bubble = page.locator('.msg.assistant .voice-bubble');
    const audio = bubble.locator('audio.msg-voice-player');
    await expect.poll(() => audio.evaluate(el => el.currentTime)).toBeGreaterThan(.25);
    await bubble.getByRole('button', { name: 'Playback speed 1×' }).click();
    await bubble.getByRole('button', { name: 'Hide text' }).click();
    await audio.evaluate(el => {
      window.originalAudio = el;
      window.mark = el.currentTime;
      window.pauses = 0;
      el.addEventListener('pause', () => window.pauses++);
      window.voiceFixture.refresh();
    });
    await expect(page.locator('.msg.user .voice-bubble')).toHaveCount(1);
    const owner = page.locator('[data-message-key="run:run_abc:assistant"]');
    await expect(owner).toHaveCount(1);
    assert.equal(await owner.locator('.voice-bubble').count(), 1, 'recording stays on the canonical reply');
    await expect.poll(() => audio.evaluate(el => el.currentTime - window.mark)).toBeGreaterThan(.2);
    assert.deepEqual(await audio.evaluate(el => [el === window.originalAudio, el.paused, window.pauses,
      el.playbackRate]), [true, false, 0, 1.5]);
    await expect(bubble.getByRole('button', { name: 'Text' })).toHaveAttribute('aria-expanded', 'false');
    await bubble.getByRole('button', { name: 'Pause audio' }).click();
    await expect.poll(() => audio.evaluate(el => el.paused)).toBe(true);
    await page.evaluate(() => window.voiceFixture.refresh(false));
    await expect(page.locator('[data-message-key="msg_live"] .voice-bubble')).toHaveCount(1);
    await page.evaluate(() => {
      window.voiceFixture.refresh();
      window.voiceFixture.append();
    });
    await expect(page.locator('[data-message-key="next"]')).toHaveCount(1);
    assert.equal(await audio.evaluate(el => el === window.originalAudio && el.paused), true);

    // A fresh page has no live event or merge aliases. Restore only on explicit Play.
    await page.goto(url + '&snapshot');
    await expect(bubble.getByRole('button', { name: 'Play audio' })).toBeVisible();
    await bubble.getByRole('button', { name: 'Play audio' }).click();
    await expect.poll(() => audio.evaluate(el => el.currentTime)).toBeGreaterThan(.2);
    assert.equal(syntheses, 1);
  });

  test(name + ' plays and seeks both voice sources, pauses on chat switch, and keeps the same player across pages', async t => {
    const fixture = await createVoiceStatusBrowserFixture({ entryPoint, configure });
    t.after(() => fixture.close());
    const browser = await chromium.launch({ headless: true,
      executablePath: process.env.WORKBENCH_TEST_CHROMIUM_PATH || undefined,
      args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
    t.after(() => browser.close());
    const context = await browser.newContext(contextOptions);
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(fixture.base);
    const user = page.locator('.msg.user .voice-bubble');
    const userAudio = user.locator('audio');
    await expect(user.getByRole('button', { name: 'Play audio' })).toBeVisible();
    await expect(user.getByRole('button', { name: 'Text' })).toHaveAttribute('aria-expanded', 'false');
    const compact = await user.boundingBox();
    assert.ok(compact.width <= 210 && compact.height <= 60, JSON.stringify(compact));
    await expect(user).not.toContainText('internal-202612140042.ogg');
    assert.equal(await userAudio.getAttribute('src'), null, 'recording remains deferred until Play');
    await user.getByRole('button', { name: 'Play audio' }).click();
    await expect.poll(() => userAudio.evaluate(media => media.currentTime)).toBeGreaterThan(.2);
    await user.getByRole('button', { name: 'Playback speed 1×' }).click();
    assert.equal(await userAudio.evaluate(media => media.playbackRate), 1.5);
    const seek = user.getByRole('slider', { name: 'Playback position' });
    await seek.fill('4');
    await expect.poll(() => userAudio.evaluate(media => media.currentTime)).toBeGreaterThanOrEqual(4);
    await user.getByRole('button', { name: 'Text' }).click();
    await expect(user.getByText('Could you summarize', { exact: false })).toBeVisible();
    await page.evaluate(() => { window.userAudio = document.querySelector('.msg.user audio'); window.voiceFixture.open('beta'); });
    await expect.poll(() => page.evaluate(() => window.userAudio.paused)).toBe(true);
    await page.evaluate(() => window.voiceFixture.open('alpha'));

    await page.evaluate(() => window.voiceFixture.generate('voice_reply').then(() => undefined));
    const response = page.locator('.msg.assistant .voice-bubble');
    const replyAudio = response.locator('audio.msg-voice-player');
    await expect(response).toHaveCount(1);
    await expect(response.locator('time')).toHaveText(/\d+:\d{2}/);
    await expect(response.locator('.voice-bubble-wave span')).toHaveCount(46);
    await expect(page.locator('.reading-history .voice-bubble')).toHaveCount(0);
    await expect.poll(() => replyAudio.evaluate(media => media.currentTime)).toBeGreaterThan(.2);
    await response.getByRole('button', { name: 'Pause audio' }).click();
    await expect.poll(() => replyAudio.evaluate(media => media.paused)).toBe(true);
    const replySeek = response.getByRole('slider');
    const track = await replySeek.boundingBox();
    await replySeek.click({ position: { x: track.width / 2, y: track.height / 2 } });
    await expect.poll(() => replyAudio.evaluate(media => media.currentTime)).toBeGreaterThan(3);
    await expect(response.locator('audio[controls]')).toHaveCount(0);
    await expect(response.getByText('We agreed', { exact: false })).toBeVisible();
    await response.getByRole('button', { name: 'Hide text' }).click();
    await expect(response.getByText('We agreed', { exact: false })).toBeHidden();
    await expect(page.locator('[data-reading-fallback]')).toBeEmpty();
    await page.evaluate(() => window.voiceFixture.append());
    await expect(page.locator('[data-message-key="next"]')).toBeVisible();
    await expect(page.locator('[data-message-key="answer"] .voice-bubble')).toHaveCount(1);
    await expect(page.locator('.reading-history .voice-bubble')).toHaveCount(0);
    const boxes = await page.locator('.voice-bubble:visible').evaluateAll(elements => elements.map(element => {
      const rect = element.getBoundingClientRect();
      const track = element.querySelector('.voice-bubble-track').getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: track.width, viewport: innerWidth };
    }));
    assert.equal(boxes.length, 2);
    assert.ok(boxes.every(box => box.left >= 0 && box.right <= box.viewport && box.width >= 100), JSON.stringify(boxes));
    if (process.env.WORKBENCH_VOICE_SCREENSHOTS) {
      await page.screenshot({ path: join(process.env.WORKBENCH_VOICE_SCREENSHOTS, '616f1efc-voice-' + name + '.png') });
    }

    await response.getByRole('button', { name: 'Play audio' }).click();
    await expect.poll(() => replyAudio.evaluate(media => media.paused)).toBe(false);
    await replyAudio.evaluate(a => { window.replyAudio = a; window.voiceFixture.away(true); });
    const floatingReply = page.locator('.reading-dock:visible');
    await expect(floatingReply).toBeVisible();
    assert.equal(await floatingReply.locator('audio.msg-voice-player').evaluate(a => a === window.replyAudio && !a.paused), true);
    await floatingReply.locator('.reading-return').click();
    await expect(floatingReply).toHaveCount(0);
    assert.equal(await replyAudio.evaluate(a => a === window.replyAudio && !a.paused), true);
    if (name === 'mobile') for (const pane of ['details', 'controls']) {
      await page.evaluate(p => window.voiceFixture.pane(p), pane);
      await expect(floatingReply).toBeVisible();
      assert.ok(await floatingReply.locator('audio.msg-voice-player').evaluate(a => a === window.replyAudio && !a.paused));
      await floatingReply.locator('.reading-return').click();
      await expect(floatingReply).toHaveCount(0);
    }
    await page.evaluate(() => window.voiceFixture.open('beta'));
    await expect.poll(() => page.evaluate(() => window.replyAudio.paused)).toBe(true);
    await expect(page.locator('[data-reading-fallback]')).toBeEmpty();

    await page.evaluate(() => window.voiceFixture.generate('message_read_aloud').then(() => undefined));
    const dock = page.locator('[data-reading-fallback] .reading-dock.is-compact');
    await expect(dock).toBeVisible();
    const longAudio = dock.locator('audio.msg-voice-player');
    await expect.poll(() => longAudio.evaluate(media => media.currentTime)).toBeGreaterThan(.2);
    assert.equal(await dock.evaluate(element => Boolean(element.closest('[data-reading-fallback]')?.previousElementSibling
      ?.classList.contains('workbench-screen'))), true);
    await page.evaluate(() => window.voiceFixture.open('alpha'));
    await expect(dock).toBeHidden();
    assert.equal(await replyAudio.evaluate(media => media.paused), false);
    await page.evaluate(() => window.voiceFixture.open('beta'));
    await dock.getByRole('button', { name: 'Close player' }).click();
    await expect(dock).toHaveCount(0);
    assert.deepEqual(errors, []);
  });
}

function longRecording() {
  const sampleRate = 32000;
  const seconds = 450;
  const block = Buffer.alloc(sampleRate * 2);
  for (let i = 0; i < sampleRate; i++) {
    block.writeInt16LE(Math.round(5000 * Math.sin(2 * Math.PI * 440 * i / sampleRate)), i * 2);
  }
  const wave = Buffer.alloc(44 + block.length * seconds);
  wave.write('RIFF', 0);
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(sampleRate, 24);
  wave.writeUInt32LE(block.length, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write('data', 36);
  wave.writeUInt32LE(wave.length - 44, 40);
  for (let offset = 44; offset < wave.length; offset += block.length) block.copy(wave, offset);
  return wave;
}

test('scrolling up keeps the active voice attached through a refresh and a return to latest', async t => {
  const fixture = await createVoiceStatusBrowserFixture({ entryPoint, configure });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true,
    executablePath: process.env.WORKBENCH_TEST_CHROMIUM_PATH || undefined,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(5000);
  await page.goto(fixture.base + '?refresh=run&history');
  await page.waitForFunction(() => Boolean(window.voiceFixture));
  const created = page.waitForRequest(req => req.url().endsWith('/speech') && req.method() === 'POST');
  await page.evaluate(() => window.voiceFixture.generate('voice_reply').then(() => null));
  assert.equal((await created).postDataJSON().source.message_key, 'run:run_abc:assistant');
  const audio = page.locator('.msg.assistant audio.msg-voice-player');
  await expect.poll(() => audio.evaluate(el => el.currentTime)).toBeGreaterThan(.25);
  await page.locator('.chat[data-voice-transcript="active"]').hover();
  await page.mouse.wheel(0, -250);
  const jump = page.locator('.chat-jump-to-latest');
  await expect(jump).toBeVisible();
  await audio.evaluate(el => {
    window.originalAudio = el;
    window.mark = el.currentTime;
    window.voiceFixture.refresh();
    window.voiceFixture.append();
  });
  await expect(jump).toBeVisible();
  await expect(page.locator('[data-message-key="next"]')).toHaveCount(0);
  await expect.poll(() => audio.evaluate(el => el.currentTime - window.mark)).toBeGreaterThan(.2);
  await jump.click();
  await expect(page.locator('[data-message-key="next"]')).toBeVisible();
  assert.equal(await audio.evaluate(el => el === window.originalAudio && !el.paused), true);
  await expect(page.locator('[data-message-key="run:run_abc:assistant"] .voice-bubble')).toHaveCount(1);
});

test('mobile plays a recording larger than the inline limit using the authorized download response', async t => {
  const wave = longRecording();
  assert.ok(wave.length > 25 * 1024 ** 2);
  const requests = [];
  const fixture = await createVoiceStatusBrowserFixture({ entryPoint, configure(app) {
    app.get('/api/transcript/alpha/attachments/prompt/recording', (req, res) => {
      requests.push(req.query.download);
      if (req.query.download !== '1') return res.status(409).json({ error: 'visible attachment exceeds the allowed size limit' });
      return res.type('audio/wav').set('Content-Disposition', 'attachment; filename="fixture-long.wav"').send(wave);
    });
  } });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.WORKBENCH_TEST_CHROMIUM_PATH || undefined,
    args: ['--mute-audio'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.goto(fixture.base);
  const bubble = page.locator('.msg.user .voice-bubble');
  await expect(bubble.getByRole('button', { name: 'Play audio' })).toBeVisible();
  assert.deepEqual(requests, []);
  await bubble.getByRole('button', { name: 'Play audio' }).click();
  const audio = bubble.locator('audio');
  await expect.poll(() => audio.evaluate(media => media.currentTime)).toBeGreaterThan(0.2);
  assert.ok(requests.length && requests.every(mode => mode === '1'), JSON.stringify(requests));
  await expect(bubble.locator('.voice-bubble-time')).toContainText('/ 7:30');
  await expect(bubble).not.toContainText('fixture-long.wav');
});

test('mobile labels the current part and uses its time range across a real segment transition', async t => {
  const fixture = await createVoiceStatusBrowserFixture({ entryPoint, configure: app => configure(app, 2) });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.WORKBENCH_TEST_CHROMIUM_PATH || undefined,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.goto(fixture.base);
  await page.waitForFunction(() => Boolean(window.voiceFixture));
  await page.evaluate(() => window.voiceFixture.generate('voice_reply').then(() => undefined));
  const bubble = page.locator('.msg.assistant .voice-bubble');
  const audio = bubble.locator('audio.msg-voice-player');
  const first = bubble.getByRole('slider', { name: /Part 1 of 2/ });
  await expect(first).toBeVisible();
  await expect(bubble.locator('.voice-bubble-time')).toContainText('Part 1 of 2');
  const track = await first.boundingBox();
  await first.click({ position: { x: track.width - 10, y: track.height / 2 } });
  await expect(audio).toHaveAttribute('data-speech-part', '1');
  const second = bubble.getByRole('slider', { name: /Part 2 of 2/ });
  await expect(second).toBeVisible();
  await expect(bubble.locator('.voice-bubble-time')).toHaveText(/Part 2 of 2.*0:0[0-3] \/ 0:08/);
  await expect(second).toHaveAttribute('max', /^8\./);
  await expect.poll(() => audio.evaluate(media => media.currentTime)).toBeGreaterThan(0.2);
  const secondTrack = await second.boundingBox();
  await second.click({ position: { x: secondTrack.width / 2, y: secondTrack.height / 2 } });
  await expect.poll(() => audio.evaluate(media => media.currentTime)).toBeGreaterThan(3);
  await bubble.getByRole('button', { name: 'Pause audio' }).click();
  await expect.poll(() => audio.evaluate(media => media.paused)).toBe(true);
  await second.click({ position: { x: secondTrack.width / 5, y: secondTrack.height / 2 } });
  await expect.poll(() => audio.evaluate(media => media.currentTime)).toBeLessThan(2);
  await expect(audio).toHaveAttribute('data-speech-part', '1');
  await expect(bubble.locator('.voice-bubble-time')).toHaveText(/Part 2 of 2.*0:01 \/ 0:08/);
  if (process.env.WORKBENCH_VOICE_SCREENSHOTS) {
    await page.screenshot({ path: join(process.env.WORKBENCH_VOICE_SCREENSHOTS, '616f1efc-voice-multipart-mobile.png') });
  }
});

test('compact voice controls follow the chat palette in every theme', async t => {
  const fixture = await createVoiceStatusBrowserFixture({ entryPoint, configure });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.WORKBENCH_TEST_CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
  await page.goto(fixture.base);
  await page.waitForFunction(() => window.voiceFixture != null);
  await page.evaluate(() => window.voiceFixture.generate('voice_reply').then(() => null));
  await expect(page.locator('.msg.assistant .voice-bubble-wave span')).toHaveCount(46);
  for (const theme of ['dark', 'bright', 'cli', 'apple2', 'nintendo', 'win32', 'atm',
    'whatsapp', 'wechat', 'telegram', 'teams', 'jp-green']) {
    await page.evaluate(name => window.voiceFixture.theme(name), theme);
    await page.waitForSelector('.theme-' + theme);
    await page.evaluate(() => Promise.all(document.getAnimations()
      .filter(animation => animation instanceof CSSTransition)
      .map(animation => animation.finished.catch(() => {}))));
    const results = await page.locator('.voice-bubble').evaluateAll(nodes => {
      const ctx = document.createElement('canvas').getContext('2d');
      function luminance(color) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const rgb = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => {
          const v = value / 255;
          return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
        });
        return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
      }
      const contrast = (a, b) => (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      return nodes.map(node => {
        const css = getComputedStyle(node);
        const bg = luminance(css.backgroundColor);
        const expected = css.getPropertyValue(node.closest('.user') ? '--ui-chat-user-bubble' : '--ui-chat-agent-bubble');
        const color = selector => luminance(getComputedStyle(node.querySelector(selector)).color);
        const accent = luminance(getComputedStyle(node.querySelector('.voice-bubble-toggle')).backgroundImage
          .match(/(?:color|rgb)\([^)]+\)/)[0]);
        return { palette: bg === luminance(expected), text: contrast(bg, color('.voice-bubble-meta')),
          icon: contrast(accent, color('.voice-bubble-toggle')), button: contrast(bg, accent),
          fits: node.querySelector('.voice-bubble-meta').offsetHeight <= 30
            && node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth };
      });
    });
    if (process.env.WORKBENCH_VOICE_SCREENSHOTS) {
      await page.screenshot({ path: join(process.env.WORKBENCH_VOICE_SCREENSHOTS, 'voice-' + theme + '.png') });
    }
    assert.equal(results.length, 2);
    for (const r of results) assert.ok(r.palette && r.fits && r.text >= 4.5 && r.button >= 3 && r.icon >= 3,
      theme + JSON.stringify(r));
  }
});

for (const reason of ['voice_reply','message_read_aloud']) for (const touch of [false, true]) {
  test(reason + ' ' + (touch ? 'long press' : 'right click') + ' deletes only saved reply audio and preserves text after reload', async t => {
    const root = await mkdtemp(join(tmpdir(), 'wb-voice-delete-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const store = new SpeechReadingStore({ root });
    const fixture = await createVoiceStatusBrowserFixture({ entryPoint, configure: app => configure(app, 1, store) });
    t.after(() => fixture.close());
    const browser = await chromium.launch({ executablePath: process.env.WORKBENCH_TEST_CHROMIUM_PATH || undefined,
      args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: touch ? 390 : 1280, height: 844 }, isMobile: touch, hasTouch: touch });
    page.setDefaultTimeout(3500);
    await page.goto(fixture.base);
    await page.waitForFunction(() => !!window.voiceFixture);
    await page.evaluate(value => window.voiceFixture.generate(value).then(() => null), reason);
    const bubble = page.locator('.msg.assistant .voice-bubble');
    const audio = await bubble.locator('audio.msg-voice-player').elementHandle();
    await expect.poll(() => audio.evaluate(a => a.paused)).toBe(false);
    const [record] = (await store.list('fixture-connection', 'alpha')).records;
    const clip = join(store.directory('fixture-connection', 'alpha', record.id), '0.ogg');
    async function open() {
      const target = bubble.locator('.voice-bubble-time');
      if (!touch) await target.click({ button: 'right' });
      else {
        const rect = await target.boundingBox();
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart',
          touchPoints: [{ x: rect.x + 3, y: rect.y + 5 }] });
        await page.getByRole('menuitem', { name: 'Delete voice' }).waitFor();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await cdp.detach();
      }
    }
    const remove = page.getByRole('menuitem', { name: 'Delete voice' });
    await open();
    page.once('dialog', d => d.dismiss());
    await remove.click();
    await expect(bubble).toBeVisible();
    assert.deepEqual(await readFile(clip), tone);
    if (!touch) {
      await page.route('**/speech/readings/' + record.id + '?*', route =>
        route.request().method() === 'DELETE'
          ? route.fulfill({ status: 503, json: { ok: false } }) : route.continue());
      await open();
      page.once('dialog', d => d.accept());
      await remove.click();
      await expect(page.getByRole('alert').filter({ hasText: 'Could not delete' })).toBeVisible();
      await expect(bubble).toBeVisible();
      assert.deepEqual(await readFile(clip), tone);
      assert.equal(await audio.evaluate(a => a.paused), true);
      await page.unrouteAll();
      await page.reload();
      await expect(bubble).toBeVisible();
    }
    await open();
    page.once('dialog', d => d.accept());
    await remove.click();
    await expect(bubble).toHaveCount(0);
    if (touch) assert.equal(await audio.evaluate(a => a.paused), true);
    await assert.rejects(readFile(clip), { code: 'ENOENT' });
    await page.reload();
    await expect(page.locator('[data-message-key="answer"]')).toContainText('We agreed');
    await expect(page.locator('.msg.user .voice-bubble')).toBeVisible();
    await expect(bubble).toHaveCount(0);
  });
}

for (const mobile of [false, true]) {
  test('rich reply survives automatic playback, end and replay on ' + (mobile ? 'mobile' : 'desktop'), async t => {
    const fixture = await createVoiceStatusBrowserFixture({ entryPoint, configure });
    t.after(() => fixture.close());
    const browser = await chromium.launch({ executablePath: process.env.WORKBENCH_TEST_CHROMIUM_PATH || undefined,
      args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: mobile ? 390 : 1280, height: 844 },
      isMobile: mobile, hasTouch: mobile });
    page.setDefaultTimeout(3500);
    // Capture the browser's clipboard payload without touching the host clipboard.
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: {
      async write(items) { window.copied = await (await items[0].getType('text/plain')).text(); },
      async writeText(text) { window.copied = text; },
    } }));
    await page.goto(fixture.base + '?rich');
    const reply = page.locator('[data-message-key="answer"]');
    const bubble = reply.locator('.voice-bubble');
    const audio = bubble.locator('audio.msg-voice-player');
    async function checkRichText(parent) {
      await expect(parent.locator('strong')).toHaveText('Meeting');
      await expect(parent.locator(mobile ? 'button[data-resource-copy]' : 'a[href="https://example.org/notes"]'))
        .toContainText('Notes');
      await expect(parent.locator('pre code')).toHaveText('const day = 2;');
      await page.evaluate(() => { window.copied = ''; });
      await parent.locator('.chat-code-toolbar button').click();
      await expect.poll(() => page.evaluate(() => window.copied?.trim())).toBe('const day = 2;');
      if (mobile) {
        await parent.locator('button[data-resource-copy]').click();
        await expect.poll(() => page.evaluate(() => window.copied)).toBe('https://example.org/notes');
      }
      await expect(reply.locator('pre')).toHaveCount(1);
    }
    await checkRichText(reply);
    await page.evaluate(() => window.voiceFixture.generate('voice_reply').then(() => null));
    await expect.poll(() => audio.evaluate(a => !a.paused && a.currentTime > 0)).toBe(true);
    await checkRichText(bubble);
    await bubble.locator('.voice-bubble-text-toggle').click();
    await expect(reply.locator('strong')).toBeHidden();
    await bubble.locator('.voice-bubble-text-toggle').click();
    await expect(reply.locator('strong')).toBeVisible();
    await audio.evaluate(a => { a.currentTime = a.duration - .15; });
    await expect(bubble.locator('..')).toHaveAttribute('data-speech-state', 'ended');
    await checkRichText(bubble);
    await page.reload();
    await checkRichText(bubble);
    await bubble.locator('.voice-bubble-toggle').click();
    await expect.poll(() => audio.evaluate(a => !a.paused && a.currentTime > 0)).toBe(true);
    await checkRichText(bubble);
  });
}
