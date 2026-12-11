const SAMPLE_RATE = 16_000;
const MIN_REFERENCE_RMS = 0.0005;
const MIN_MIC_RMS = 0.0005;
const ECHO_CORRELATION_MIN = 0.82;
const ECHO_RESIDUAL_MAX = 0.34;
const NON_ECHO_CORRELATION_MAX = 0.55;
const NON_ECHO_RESIDUAL_MIN = 0.70;

function fitReference(frame, reference, start) {
  const length = frame.length;
  let micMean = 0;
  let referenceMean = 0;
  for (let i = 0; i < length; i += 1) {
    micMean += frame[i];
    referenceMean += reference[start + i];
  }
  micMean /= length;
  referenceMean /= length;
  let dot = 0;
  let micEnergy = 0;
  let referenceEnergy = 0;
  for (let i = 0; i < length; i += 1) {
    const mic = frame[i] - micMean;
    const known = reference[start + i] - referenceMean;
    dot += mic * known;
    micEnergy += mic * mic;
    referenceEnergy += known * known;
  }
  const micRms = Math.sqrt(micEnergy / length);
  const referenceRms = Math.sqrt(referenceEnergy / length);
  if (micEnergy <= 1e-12 || referenceEnergy <= 1e-12) return {
    comparable: false,
    correlation: 0,
    residualRatio: 1,
    micRms,
    referenceRms,
  };
  const gain = dot / referenceEnergy;
  let residualEnergy = 0;
  for (let i = 0; i < length; i += 1) {
    const mic = frame[i] - micMean;
    const known = reference[start + i] - referenceMean;
    const residual = mic - gain * known;
    residualEnergy += residual * residual;
  }
  return {
    comparable: true,
    correlation: Math.abs(dot) / Math.sqrt(micEnergy * referenceEnergy),
    residualRatio: residualEnergy / micEnergy,
    micRms,
    referenceRms,
  };
}

export function createPlaybackEchoGuard({ sampleRate = SAMPLE_RATE, maxDelayMs = 400, decisionDelayMs = 2_000 } = {}) {
  let reference = null;
  let playbackStartSeconds = 0;
  const maxDelaySamples = Math.round(sampleRate * maxDelayMs / 1_000);
  const decisionDelaySamples = Math.round(sampleRate * decisionDelayMs / 1_000);

  const unknown = () => ({ decision: 'unknown', echoOnly: false, correlation: 0, residualRatio: 1, delayMs: null });
  const decided = (decision, values = {}) => ({
    decision,
    echoOnly: decision === 'echo',
    correlation: values.correlation || 0,
    residualRatio: values.residualRatio ?? 1,
    delayMs: values.delayMs ?? null,
  });

  return {
    start(samples, startTimeSeconds) {
      reference = samples instanceof Float32Array ? samples : Float32Array.from(samples || []);
      playbackStartSeconds = Number(startTimeSeconds) || 0;
    },
    stop() {
      reference = null;
      playbackStartSeconds = 0;
    },
    classify(frame, frameEndTimeSeconds) {
      if (!(frame instanceof Float32Array) || !frame.length || !reference?.length) return unknown();
      const elapsedSamples = Math.round((Number(frameEndTimeSeconds) - playbackStartSeconds) * sampleRate);
      if (!Number.isFinite(elapsedSamples) || elapsedSamples <= 0) return unknown();
      if (elapsedSamples < decisionDelaySamples) return unknown();
      const currentStart = elapsedSamples - frame.length;
      if (currentStart - maxDelaySamples >= reference.length) {
        reference = null;
        return unknown();
      }
      const lastDelay = Math.min(maxDelaySamples, currentStart);
      if (lastDelay < 0) return unknown();

      let best = null;
      let quietReferenceWithMic = false;
      const consider = (delaySamples) => {
        const start = currentStart - delaySamples;
        if (start < 0 || start + frame.length > reference.length) return;
        const fit = fitReference(frame, reference, start);
        if (!fit || fit.micRms < MIN_MIC_RMS) return;
        if (fit.referenceRms < MIN_REFERENCE_RMS) {
          quietReferenceWithMic = true;
          return;
        }
        if (!fit.comparable) return;
        if (!best || fit.correlation > best.correlation) best = { ...fit, delaySamples };
      };

      const coarseStep = 16;
      for (let delay = 0; delay <= lastDelay; delay += coarseStep) consider(delay);
      if (best) {
        const begin = Math.max(0, best.delaySamples - coarseStep + 1);
        const end = Math.min(lastDelay, best.delaySamples + coarseStep - 1);
        for (let delay = begin; delay <= end; delay += 1) consider(delay);
      }
      if (!best) return quietReferenceWithMic ? decided('non_echo') : unknown();
      let decision = 'unknown';
      if (best.correlation >= ECHO_CORRELATION_MIN && best.residualRatio <= ECHO_RESIDUAL_MAX) {
        decision = 'echo';
      } else if (best.correlation <= NON_ECHO_CORRELATION_MAX && best.residualRatio >= NON_ECHO_RESIDUAL_MIN) {
        decision = 'non_echo';
      }
      return decided(decision, {
        correlation: best.correlation,
        residualRatio: best.residualRatio,
        delayMs: Math.round(best.delaySamples * 1_000 / sampleRate),
      });
    },
  };
}

export function audioBufferToMono16k(buffer) {
  const sourceRate = Number(buffer?.sampleRate) || SAMPLE_RATE;
  const sourceLength = Number(buffer?.length) || 0;
  const channels = Math.max(1, Number(buffer?.numberOfChannels) || 1);
  if (!sourceLength || typeof buffer?.getChannelData !== 'function') return new Float32Array();
  const channelData = Array.from({ length: channels }, (_, index) => buffer.getChannelData(index));
  const outputLength = Math.max(1, Math.floor(sourceLength * SAMPLE_RATE / sourceRate));
  const output = new Float32Array(outputLength);
  const ratio = sourceRate / SAMPLE_RATE;
  for (let index = 0; index < outputLength; index += 1) {
    const position = index * ratio;
    const left = Math.min(sourceLength - 1, Math.floor(position));
    const right = Math.min(sourceLength - 1, left + 1);
    const mix = position - left;
    let value = 0;
    for (const channel of channelData) value += channel[left] + (channel[right] - channel[left]) * mix;
    output[index] = value / channels;
  }
  return output;
}
