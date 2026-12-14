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
  const key = record ? JSON.stringify([record.connection_id, record.agent, record.id]) : url;
  const size = record?.parts?.[0]?.size_bytes;
  const eligible = record?.state === 'completed' && size > 0 && size <= previewLimit;
  useEffect(() => {
    if (!key || previews.has(key) || (!url && !eligible) || !globalThis.OfflineAudioContext) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      let stream;
      try {
        let source = url;
        if (!source) {
          const [connectionId, agent, id] = JSON.parse(key);
          stream = new ProgressiveSpeechStream('/api/agents/' + encodeURIComponent(agent)
            + '/speech/readings/' + encodeURIComponent(id), fetch,
            { persistent: true, connectionId, signal, preview: true });
          source = (await stream.part(0))?.url;
        }
        if (!source || signal.aborted) return;
        const response = await fetch(source, { signal });
        if (!response.ok || Number(response.headers.get('content-length')) > previewLimit) return;
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength > previewLimit || signal.aborted) return;
        const audio = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes);
        if (signal.aborted) return;
        const preview = { key, levels: waveform(audio.getChannelData(0)), duration: audio.duration };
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
  }, [key, eligible, url]);
  return [ref, previews.get(key) || (loaded?.key === key ? loaded : null)];
}
