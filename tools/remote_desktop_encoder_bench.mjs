// Time the Node-side frame encoder on a captured sequence (route A baseline).
// Frames are supplied by tools/remote_desktop_frame_bench.py --engine legacy --dump DIR.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RemoteDesktopFrameEncoder } from '../server/remote_desktop_frame_encoder.js';

const dir = process.argv[2];
const profile = process.argv[3] || 'smooth';
if (!dir) {
  console.error('usage: node tools/remote_desktop_encoder_bench.mjs <frames-dir> [profile]');
  process.exit(2);
}
const files = readdirSync(dir).filter(name => name.endsWith('.jpg')).sort();

async function run() {
  const encoder = new RemoteDesktopFrameEncoder({ now: () => Date.now(), delta: true, keyframeIntervalMs: 5000 });
  const first = readFileSync(join(dir, files[0]));
  const probe = await encoder.encode(first, { width: 1600, height: 900, view_revision: 'bench' }, { profile });
  encoder.reset();
  const times = [];
  const bytes = [];
  const kinds = [];
  for (const file of files) {
    const jpeg = readFileSync(join(dir, file));
    const started = performance.now();
    const encoded = await encoder.encode(jpeg, { width: 1600, height: 900, view_revision: 'bench' }, { profile });
    times.push(performance.now() - started);
    bytes.push(encoded.payload ? encoded.payload.length : 0);
    kinds.push(encoded.header.encoding);
  }
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  const sorted = [...times].sort((a, b) => a - b);
  console.log(JSON.stringify({
    frames: times.length,
    profile,
    first_frame_encoding: probe.header.encoding,
    encoding_kinds: [...new Set(kinds)],
    mean_ms: Number(mean.toFixed(2)),
    p50_ms: Number(sorted[Math.floor(sorted.length / 2)].toFixed(2)),
    p95_ms: Number(sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)].toFixed(2)),
    max_ms: Number(Math.max(...times).toFixed(2)),
    bytes_mean: Math.round(bytes.reduce((a, b) => a + b, 0) / bytes.length),
  }, null, 2));
}

run().catch(error => { console.error(error); process.exit(1); });
