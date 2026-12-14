// Engine tiers the Remote Desktop viewer can offer.
//
// Classic is the whole-frame JPEG path. Turbo Tiles is the source-side
// dirty-rect protocol (HASHI engine_mode="turbo_tiles").
export const ENGINE_CLASSIC = 'classic';
export const ENGINE_TURBO_TILES = 'turbo_tiles';
export const ENGINE_GPU_VIDEO = 'gpu_video';
export const ENGINE_PREFERENCE_KEY = 'hashi.desktop.engine';

const TIERS = [
  { id: ENGINE_CLASSIC, label: 'engineClassic' },
  { id: ENGINE_TURBO_TILES, label: 'engineTurbo' },
  { id: ENGINE_GPU_VIDEO, label: 'engineGpu' },
];

/** Real engines and their availability on the current connection. */
export function engineTiers({ turboTiles = false, gpuVideo = false } = {}) {
  return TIERS.map(tier => ({
    ...tier,
    available: (tier.id !== ENGINE_TURBO_TILES || turboTiles === true)
      && (tier.id !== ENGINE_GPU_VIDEO || gpuVideo === true),
  }));
}

/** The tiers a selector may enable for this connection. */
export function availableEngines(capabilities = {}) {
  return engineTiers(capabilities).filter(tier => tier.available).map(tier => tier.id);
}

export function isDesktopEngine(value) {
  return TIERS.some(tier => tier.id === value);
}

export function engineLabel(value, text) {
  return text[TIERS.find(tier => tier.id === value)?.label];
}

/** Coerce a persisted or requested engine onto what the connection can run. */
export function normalizeEngine(value, capabilities = {}) {
  return availableEngines(capabilities).includes(value) ? value : ENGINE_CLASSIC;
}

export const METRIC_WINDOW_MS = 2000;

/**
 * Sliding-window frame metrics for the HUD. Pure: every sample carries the time
 * it arrived, so a test drives it without a clock.
 */
export function createFrameMetrics({ windowMs = METRIC_WINDOW_MS } = {}) {
  const samples = [];
  let lastAt = 0;
  const prune = at => {
    const cutoff = at - windowMs;
    while (samples.length && samples[0].at < cutoff) samples.shift();
  };
  return {
    observe({ at, bytes = 0, latencyMs = 0, encoding = '', visible = true } = {}) {
      if (!Number.isFinite(at)) return;
      lastAt = at;
      // A static receipt (`unchanged`) is not a new picture: it keeps the clock
      // honest so the window drains, but it never raises FPS or counted bytes.
      if (visible) {
        samples.push({
          at,
          bytes: Number.isFinite(bytes) ? bytes : 0,
          latencyMs: Number.isFinite(latencyMs) ? latencyMs : 0,
          encoding: encoding || '',
        });
      }
      prune(at);
    },
    reset() { samples.length = 0; },
    snapshot(at = lastAt) {
      prune(at);
      const last = samples[samples.length - 1];
      if (!last) return { fps: 0, latencyMs: 0, kbps: 0, encoding: '' };
      const frames = samples.length;
      // A single sample cannot measure a rate: dividing its bytes by the 1 ms
      // sentinel would report a burst that never happened, so an idle screen
      // reads 0 KB/s instead.
      const span = last.at - samples[0].at;
      const bytes = samples.reduce((sum, sample) => sum + sample.bytes, 0);
      const rate = frames > 1 && span > 0;
      const fps = rate ? Math.round(((frames - 1) * 1000 / span) * 10) / 10 : 0;
      const kbps = rate ? Math.round((bytes / span) * 1000 / 1024 * 10) / 10 : 0;
      return { fps, latencyMs: Math.round(last.latencyMs), kbps, encoding: last.encoding };
    },
  };
}

/** Compact HUD line for the last accepted picture. */
export function hudText(metrics = {}, { transport, engineLabel } = {}) {
  const fps = Number(metrics?.fps) || 0;
  const latency = Number(metrics?.latencyMs) || 0;
  const kbps = Number(metrics?.kbps) || 0;
  const channel = { websocket: 'WS', http: 'HTTP' }[transport];
  return [channel, engineLabel, `${fps.toFixed(1)} FPS`, `${Math.round(latency)} ms`, `${kbps.toFixed(0)} KB/s`].filter(Boolean).join(' · ');
}
