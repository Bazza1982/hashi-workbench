/** Qualified wire codecs. The server selects one; the UI never selects a provider. */
const openaiLive = Object.freeze({
  version: 1, transport: 'webrtc', protocol: 'openai-live-v1', data_channel: 'oai-events',
  decode(event) {
    if (event?.type === 'session.started') return { kind: 'ready', sessionId: event.session?.id };
    const speaker = event?.type === 'session.input_transcript.delta' ? 'user'
      : event?.type === 'session.output_transcript.delta' ? 'assistant' : null;
    if (!speaker) return null;
    return { kind: 'transcript.fragment', detail: {
      provider_event_id: event.event_id, speaker, text: event.delta,
      start_ms: event.start_ms, end_ms: event.end_ms,
    } };
  },
});

const localCascade = Object.freeze({
  version: 1, transport: 'webrtc', protocol: 'cascade-v1', data_channel: 'oai-events',
  decode(event) {
    if (event?.type === 'session.started') return { kind: 'ready', sessionId: event.session?.id };
    if (event?.type === 'output.gate.closed' || event?.type === 'output.gate.opened') {
      const generation = event.generation;
      if (!Number.isSafeInteger(generation) || generation < 0) return null;
      return { kind: event.type, generation };
    }
    return openaiLive.decode(event);
  },
});

const protocols = Object.freeze({ [openaiLive.protocol]: openaiLive, [localCascade.protocol]: localCascade });

export function resolveLiveMediaProtocol(descriptor) {
  // Omitted media is the existing v1 contract during a rolling client upgrade.
  if (descriptor == null) return openaiLive;
  const codec = Object.hasOwn(protocols, descriptor.protocol) ? protocols[descriptor.protocol] : null;
  if (!codec || descriptor.version !== codec.version || descriptor.transport !== codec.transport
      || descriptor.data_channel !== codec.data_channel) throw new Error('live_media_unsupported');
  return codec;
}

export function decodeLiveMediaEvent(event, descriptor) {
  return resolveLiveMediaProtocol(descriptor).decode(event);
}
