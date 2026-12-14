// Only bind a recording to one final reply in the original conversation.
// A historical recording may predate stable request keys. Never guess by order.
export function voiceOwners(messages, readings, sessionId) {
  const owners = new Map();
  const answers = messages.filter(m => m.role === 'assistant' && !m.activityTransient
    && !m.presentationOnly && !m.localSpeech && (!m.kind || m.kind === 'final')
    && (!m.channel || m.channel === 'final') && !m.bodyTruncated);
  for (const record of readings) {
    if (record.reason !== 'voice_reply' || !record.source?.session_id) continue;
    const source = record.source;
    const key = source.message_key;
    const matches = answers.filter(m => {
      if ((m.sessionId || sessionId) !== source.session_id) return false;
      if (key) return key === m.messageRef || (m.requestId && key === 'request:' + m.requestId)
        || (m.runId && key === 'run:' + m.runId + ':assistant');
      const text = String(m.plainContent || m.content || '').trim();
      return text && record.preview === text && (!record.text_characters || record.text_characters === text.length);
    });
    if (matches.length !== 1) continue;
    const prior = owners.get(matches[0]);
    if (!prior || record.created_at > prior.created_at) owners.set(matches[0], record);
  }
  return owners;
}
