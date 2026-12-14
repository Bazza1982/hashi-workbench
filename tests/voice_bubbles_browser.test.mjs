import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { createVoiceStatusBrowserFixture } from './helpers/voiceStatusBrowserFixture.mjs';

const tone = await readFile(new URL('./fixtures/voice-bubble-tone.ogg', import.meta.url));
const entryPoint = fileURLToPath(new URL('./fixtures/voiceBubbleBrowser.jsx', import.meta.url));

function configure(app, partCount = 1) {
  const records = new Map();
  app.get('/api/transcript/alpha/attachments/prompt/recording', (_req, res) => res.type('audio/ogg').send(tone));
  app.get('/api/agents/:agent/speech/readings', (req, res) => res.json({
    ok: true, records: [...records.values()].filter(record => record.agent === req.params.agent),
  }));
  app.post('/api/agents/:agent/speech', (req, res) => {
    const reading = {
      id: randomUUID(),
      agent: req.params.agent, connection_id: req.body.connection_id, source: req.body.source,
      reason: req.body.reason, state: 'completed', created_at: '2026-12-14T01:10:00Z',
      parts: Array.from({ length: partCount }, (_, index) => ({ index, size_bytes: tone.length, media_type: 'audio/ogg' })),
    };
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
  test(name + ' plays and seeks both voice sources, stops on chat exit, and keeps reading below chat', async t => {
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
    await expect.poll(() => replyAudio.evaluate(media => media.currentTime)).toBeGreaterThan(.2);
    await response.getByRole('button', { name: 'Pause audio' }).click();
    await expect.poll(() => replyAudio.evaluate(media => media.paused)).toBe(true);
    const replySeek = response.getByRole('slider');
    const track = await replySeek.boundingBox();
    await replySeek.click({ position: { x: track.width / 2, y: track.height / 2 } });
    await expect.poll(() => replyAudio.evaluate(media => media.currentTime)).toBeGreaterThan(3);
    await expect(response.locator('audio[controls]')).toHaveCount(0);
    await response.getByRole('button', { name: 'Text' }).click();
    await expect(response.getByText('We agreed', { exact: false })).toBeVisible();
    await response.getByRole('button', { name: 'Text' }).click();
    await expect(response.getByText('We agreed', { exact: false })).toBeHidden();
    await expect(page.locator('[data-reading-fallback]')).toBeEmpty();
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
    await page.evaluate(() => {
      window.replyAudio = document.querySelector('.msg.assistant audio.msg-voice-player');
      window.voiceFixture.open('beta');
    });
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
    assert.equal(await longAudio.evaluate(media => media.paused), false);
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
