/** Local acoustic activity hint for user-first opening. Never interprets intent or executes work. */
export function watchLiveInputActivity(stream, onActivity, env = globalThis) {
  const AudioContext = env.AudioContext || env.webkitAudioContext;
  if (!AudioContext || !env.setInterval) return () => {};
  // Use the reviewed adaptive PCM gate for this one-time opening hint.
  const minimumRms = 0.045;
  const noiseMultiplier = 1.25;
  const calibrationSamples = 12; // 480 ms at 40 ms per sample
  let context; let source; let analyser; let timer; let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer !== undefined) env.clearInterval(timer);
    try { source?.disconnect(); analyser?.disconnect(); } catch {}
    try { Promise.resolve(context?.close()).catch(() => {}); } catch {}
  };
  try {
    context = new AudioContext();
    source = context.createMediaStreamSource(stream);
    analyser = context.createAnalyser(); analyser.fftSize = 1024;
    source.connect(analyser); // No speaker connection: caller audio cannot echo locally.
    const buffer = new Float32Array(analyser.fftSize);
    let consecutive = 0; let reported = false;
    let noiseFloor = minimumRms / noiseMultiplier / 2;
    const calibration = [];
    timer = env.setInterval(() => {
      if (stopped || reported || context.state !== 'running') return;
      if (!stream.getAudioTracks().some(track => track.enabled && track.readyState !== 'ended')) {
        consecutive = 0; return;
      }
      analyser.getFloatTimeDomainData(buffer);
      let squares = 0;
      for (const value of buffer) squares += value * value;
      const rms = Math.sqrt(squares / buffer.length);
      if (calibration.length < calibrationSamples) {
        calibration.push(rms);
        if (calibration.length === calibrationSamples) {
          const ordered = [...calibration].sort((left, right) => left - right);
          noiseFloor = Math.max(0.001, ordered[Math.floor(ordered.length / 2)]);
        }
        return;
      }
      if (rms < Math.max(minimumRms, noiseFloor * noiseMultiplier)) {
        noiseFloor = noiseFloor * 0.96 + rms * 0.04;
        consecutive = 0;
        return;
      }
      consecutive += 1;
      if (consecutive >= 3) { reported = true; onActivity(); }
    }, 40);
    if (context.state === 'suspended') Promise.resolve(context.resume()).catch(() => {});
  } catch { stop(); }
  return stop;
}
