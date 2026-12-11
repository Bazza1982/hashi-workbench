// Preview/unread metadata can arrive before a hidden transcript's next timed
// poll. Fetch its delta now, without clearing the last rendered snapshot.
export function previewNeedsTranscriptSync(state = {}, preview) {
  if (!preview?.indexed || !preview.messageRef) return false;
  if (state.sessionId && preview.sessionId && state.sessionId !== preview.sessionId) return false;
  if (state.contextGeneration != null && preview.contextGeneration != null
      && state.contextGeneration !== preview.contextGeneration) return false;
  return !state.hasTranscriptSnapshot
    || Boolean(state.transcriptGeneration && preview.transcriptGeneration
      && state.transcriptGeneration !== preview.transcriptGeneration)
    || !(state.messages || []).some(message => message.messageRef === preview.messageRef
      || message.canonicalMessageRef === preview.messageRef);
}
