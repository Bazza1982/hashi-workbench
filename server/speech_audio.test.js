import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { joinSpeechAudio } from './speech_audio.js';

const ffmpeg = process.env.HASHI_WORKBENCH_FFMPEG_PATH || 'ffmpeg';
const encoders = spawnSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
const hasLame = encoders.status === 0 && /libmp3lame/u.test(encoders.stdout || '');

async function oggSegment(seconds) {
  const directory = await mkdtemp(path.join(tmpdir(), 'hashi-speech-seg-'));
  try {
    const file = path.join(directory, 'seg.ogg');
    const run = spawnSync(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
      '-c:a', 'libopus', '-b:a', '24k', file]);
    if (run.status !== 0) throw new Error('segment_failed');
    return await readFile(file);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('a joined reply is delivered as MP3 at a speech bitrate', { skip: hasLame ? false : 'ffmpeg without libmp3lame' }, async () => {
  const joined = await joinSpeechAudio((async function* () {
    yield await oggSegment(0.3);
    yield await oggSegment(0.3);
  })());
  assert.equal(joined.media_type, 'audio/mpeg');
  assert.equal(joined.segments, 2);
  const sync = joined.audio[0] === 0xff && (joined.audio[1] & 0xe0) === 0xe0;
  const tagged = joined.audio.subarray(0, 3).toString('latin1') === 'ID3';
  assert.ok(sync || tagged, 'the delivered bytes carry an MP3 frame sync');
  // 64 kbps mono: well below the 96 kbps ceiling the card asks for.
  assert.ok(joined.audio.length < 12000, `expected a small file, got ${joined.audio.length}`);
});
