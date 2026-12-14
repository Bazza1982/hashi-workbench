import { useEffect, useRef, useState } from 'react';
import { ProgressiveSpeechStream } from './progressiveSpeech.js';

const previews = new Map();
export const previewLimit = 2 * 1024 * 1024;

export function waveform(samples) {
  const peaks = Array.from({ length: 46 }, (_, index) => {
    let peak = 0;
    const end = Math.floor(samples.length * (index + 1) / 46);
    for (let i = Math.floor(samples.length * index / 46); i < end; i++)
      peak = Math.max(peak, Math.abs(samples[i]));
    return peak;
  });
  const max = Math.max(.001, ...peaks);
  return peaks.map(value => Math.max(7, Math.round(100 * value / max)));
}

// Decode only visible short clips. Never retain audio samples or start playback for a preview.
export function useVoicePeaks(url, record) {
  const ref = useRef(null);
  const [loaded, setLoaded] = useState(null);
  const count = record?.reason === 'voice_reply' ? 1 : record?.parts?.length || 1;
  const key = record ? JSON.stringify([record.connection_id, record.agent, record.id, count]) : url;
  const size = record?.parts?.slice(0, count).reduce((sum,p) => sum + (p.size_bytes || Infinity), 0);
  const eligible = record?.state === 'completed' && count <= 32 && size > 0 && size <= previewLimit;
  useEffect(() => {
    if (!key || previews.has(key) || (!url && !eligible) || !globalThis.OfflineAudioContext) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      let stream;
      try {
        if (!url) {
          const [connectionId, agent, id] = JSON.parse(key);
          stream = new ProgressiveSpeechStream('/api/agents/' + encodeURIComponent(agent)
            + '/speech/readings/' + encodeURIComponent(id), fetch,
            { persistent: true, connectionId, signal, preview: true });
        }
        const chunks = [], durations = [];
        let length = 0, remaining = previewLimit;
        const context = new OfflineAudioContext(1, 1, 16000);
        for (let index = 0; index < count; index++) {
          const source = url || (await stream.part(index))?.url;
          if (!source || signal.aborted) return;
          const response = await fetch(source, { signal });
          if (!response.ok || Number(response.headers.get('content-length')) > remaining) return;
          const bytes = await response.arrayBuffer();
          remaining -= bytes.byteLength;
          if (remaining < 0 || signal.aborted) return;
          const audio = await context.decodeAudioData(bytes);
          length += audio.length;
          if (signal.aborted || length > 180 * context.sampleRate) return;
          chunks.push(audio.getChannelData(0));
          durations.push(audio.duration);
        }
        const samples = new Float32Array(length);
        let offset = 0;
        for (const chunk of chunks) { samples.set(chunk, offset); offset += chunk.length; }
        const preview = { key, levels: waveform(samples), duration: length / context.sampleRate, durations };
        if (previews.size >= 96) previews.delete(previews.keys().next().value);
        previews.set(key, preview);
        setLoaded(preview);
      } catch { /* Unsupported codecs retain a plain seek bar and native playback. */ }
      finally { stream?.dispose(); }
    }
    if (!globalThis.IntersectionObserver) { void load(); return () => controller.abort(); }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { observer.disconnect(); void load(); }
    });
    observer.observe(ref.current);
    return () => { observer.disconnect(); controller.abort(); };
  }, [key, eligible, url, count]);
  return [ref, previews.get(key) || (loaded?.key === key ? loaded : null)];
}
