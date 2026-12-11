// Preserve both an existing composer draft and an uncertain Safe Voice decision.
// The intent is written before editing so a retry can recognise an interrupted save.
export function saveVoiceTranscriptDraft({ draftKey, scopeKey, pendingId, transcript, currentText, persist, storage = globalThis.localStorage }) {
  if (!draftKey || !scopeKey || !pendingId || typeof transcript !== 'string' || !transcript.trim() || !storage) {
    throw Object.assign(new Error('voice_draft_unavailable'), { code: 'voice_draft_unavailable' });
  }
  const markerKey = `${draftKey}.safe-voice.${encodeURIComponent(pendingId)}`;
  let marker;
  try {
    const raw = storage.getItem(markerKey);
    marker = raw ? JSON.parse(raw) : null;
    if (marker && (marker.scope !== scopeKey || marker.pendingId !== pendingId)) throw new Error('scope');
    if (!marker) {
      const before = typeof currentText === 'string' ? currentText : '';
      marker = { scope: scopeKey, pendingId, before,
        after: before ? `${before}\n${transcript}` : transcript, state: 'prepared' };
      storage.setItem(markerKey, JSON.stringify(marker));
    }
    if (marker.state === 'saved') return markerKey;
    if (marker.state !== 'prepared' || ![marker.before, marker.after].includes(currentText)) {
      throw Object.assign(new Error('voice_draft_changed'), { code: 'voice_draft_changed' });
    }
    if (!persist(marker.after)) throw new Error('persist');
    marker.state = 'saved';
    storage.setItem(markerKey, JSON.stringify(marker));
    return markerKey;
  } catch (error) {
    if (error?.code) throw error;
    throw Object.assign(new Error('voice_draft_unavailable'), { code: 'voice_draft_unavailable' });
  }
}

export function clearVoiceTranscriptDraftMarker(markerKey, storage = globalThis.localStorage) {
  try { storage?.removeItem(markerKey); } catch { /* Saved draft remains usable. */ }
}
