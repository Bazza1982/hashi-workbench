function isFinalAnswer(m) {
  return m.role === 'assistant' && !m.activityTransient && !m.presentationOnly && !m.localSpeech
    && (!m.kind || m.kind === 'final') && (!m.channel || m.channel === 'final') && !m.bodyTruncated;
}

function matchesVoiceSource(m, record, sessionId) {
  const source = record.source;
  if ((m.sessionId || sessionId) !== source.session_id) return false;
  if (source.context_generation != null && source.context_generation !== '' && m.contextGeneration != null
      && String(m.contextGeneration) !== String(source.context_generation)) return false;
  const key = source.message_key;
  if (key) return key === m.messageRef || key === m.messageId || key === m.canonicalMessageRef
    || (Array.isArray(m.identityAliases) && m.identityAliases.includes(key))
    || (isFinalAnswer(m) && m.requestId && key === 'request:' + m.requestId)
    || (isFinalAnswer(m) && m.runId && key === 'run:' + m.runId + ':assistant');
  const text = String(m.plainContent || m.content || '').trim();
  return text && record.preview === text && (!record.text_characters || record.text_characters === text.length);
}

export function isInlineReading(record) {
  return record.reason === 'voice_reply' || (['message_read_aloud', 'say'].includes(record.reason)
    && Boolean(record.source?.message_key && record.source.session_id));
}

// Manual readings may also target user text. Automatic replies require a final answer.
// A historical recording may predate stable request keys. Never guess by order.
export function voiceOwners(messages, readings, sessionId, { visibleMessages = messages, activeId = null } = {}) {
  const owners = new Map();
  const answers = messages.filter(isFinalAnswer);
  const frozen = visibleMessages !== messages ? visibleMessages.filter(isFinalAnswer) : null;
  for (const record of readings) {
    if (!isInlineReading(record) || !record.source?.session_id) continue;
    const manual = record.reason === 'message_read_aloud';
    const matches = m => matchesVoiceSource(m, record, sessionId);
    const candidates = (manual ? messages : answers).filter(matches);
    if (candidates.length !== 1) continue;
    // Scrolling up freezes copies of the rows. Resolve their identities too,
    // without weakening the uniqueness check against the whole transcript.
    const displayed = frozen ? (manual ? visibleMessages : frozen).filter(matches) : candidates;
    if (displayed.length !== 1) continue;
    const [owner] = displayed;
    if (owner !== candidates[0] && !record.source.message_key
        && (!owner.messageRef || owner.messageRef !== candidates[0].messageRef)) continue;
    const prior = owners.get(owner);
    if (!prior || (activeId && record.id === activeId)
        || (prior.id !== activeId && record.created_at > prior.created_at)) {
      owners.set(owner, record);
    }
  }
  return owners;
}
