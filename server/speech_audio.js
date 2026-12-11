import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// This is an internal request size, never an utterance/text limit. It also
// fits the existing authenticated Remote, provider and native segment budgets.
export function* speechTextParts(text, maximum = 128) {
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maximum, text.length);
    if (end < text.length) {
      const floor = start + Math.floor(maximum / 2);
      let stop = -1;
      for (const mark of ['。', '！', '？', '!', '?', '；', ';', '\n', ' ']) {
        stop = Math.max(stop, text.lastIndexOf(mark, end - 1));
      }
      if (stop >= floor) end = stop + 1;
      // A UTF-16 boundary must never split a surrogate pair.
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    }
    yield text.slice(start, end);
    start = end;
  }
}

async function remux(executable, directory, signal) {
  signal?.throwIfAborted();
  await new Promise((resolve, reject) => {
    const child = spawn(executable, [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'concat', '-safe', '1', '-i', 'parts.txt',
      '-map', '0:a:0', '-c:a', 'copy', '-map_metadata', '-1', 'complete.ogg',
    ], { cwd: directory, windowsHide: true, signal, stdio: ['ignore', 'ignore', 'pipe'] });
    let failure = null;
    let detail = '';
    child.stderr.on('data', value => { detail = (detail + value.toString()).slice(-4096); });
    child.on('error', error => { failure = error; });
    child.on('close', code => {
      if (failure) reject(failure);
      else if (code !== 0) reject(Object.assign(new Error('speech_audio_join_failed'), {
        code: 'speech_audio_join_failed', status: 502,
      }));
      else resolve();
    });
  });
}
// MP3 at speech bitrates is what the chat bubble asks for: much smaller than the
// joined Ogg and playable everywhere. It is a preference, never a requirement - a
// build without libmp3lame keeps the joined Ogg instead of failing the reply.
async function encodeMp3(executable, directory, signal) {
  signal?.throwIfAborted();
  await new Promise((resolve, reject) => {
    const child = spawn(executable, [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', 'complete.ogg',
      '-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', '64k', '-ar', '24000', '-ac', '1',
      '-map_metadata', '-1', 'complete.mp3',
    ], { cwd: directory, windowsHide: true });
    let failure = null;
    child.on('error', error => { failure = error; });
    child.on('close', code => {
      if (failure) reject(failure);
      else if (code !== 0) reject(Object.assign(new Error('speech_audio_mp3_failed'), {
        code: 'speech_audio_mp3_failed', status: 502,
      }));
      else resolve();
    });
  });
}

export async function joinSpeechAudio(segments, {
  signal, executable = process.env.HASHI_WORKBENCH_FFMPEG_PATH || 'ffmpeg',
} = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'hashi-speech-'));
  try {
    const entries = [];
    for await (const audio of segments) {
      signal?.throwIfAborted();
      const filename = String(entries.length).padStart(8, '0') + '.ogg';
      await writeFile(path.join(directory, filename), audio);
      entries.push("file '" + filename + "'");
    }
    if (!entries.length) throw new Error('speech_response_invalid');
    await writeFile(path.join(directory, 'parts.txt'), entries.join('\n') + '\n');
    await remux(executable, directory, signal);
    signal?.throwIfAborted();
    let mediaType = 'audio/ogg';
    let audio = await readFile(path.join(directory, 'complete.ogg'));
    try {
      await encodeMp3(executable, directory, signal);
      audio = await readFile(path.join(directory, 'complete.mp3'));
      mediaType = 'audio/mpeg';
    } catch {
      // Delivering the reply matters more than its container.
      signal?.throwIfAborted();
    }
    return { audio, media_type: mediaType, segments: entries.length };
  } finally {
    // These are processing intermediates, never a speech/recording archive.
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
