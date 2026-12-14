const AUDIO_BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;
// Both containers arrive on purpose: the bubble asks for MP3, while a
// provider (or a build without the encoder) still sends Ogg. One decoder
// serves the joined reply and the streamed job the same way.
const AUDIO_TYPES = new Set(['audio/ogg', 'audio/mpeg']);
function audioMatchesType(mediaType, bytes) {
  const code = index => (index < bytes.length ? bytes.charCodeAt(index) : -1);
  if (mediaType === 'audio/ogg') return bytes.startsWith('OggS');
  if (bytes.length < 3) return false;
  if (bytes.startsWith('ID3')) return true;
  return code(0) === 0xff && (code(1) & 0xe0) === 0xe0;
}

export function isLocalSayCommand(value) {
  return /^\/say(?:\s|$)/iu.test(String(value || '').trim());
}

export function parseSaySelection(value) {
  if (!isLocalSayCommand(value)) return null;
  const argument = String(value || '').trim().replace(/^\/say/iu, '').trim();
  if (!argument) return { start: 1, end: 1 };
  if (/^[1-4]$/u.test(argument)) return { start: 1, end: Number(argument) };
  const range = /^([1-4])-([1-4])$/u.exec(argument);
  if (range && Number(range[1]) <= Number(range[2])) {
    return { start: Number(range[1]), end: Number(range[2]) };
  }
  return { invalid: true };
}

function speakableText(message) {
  if (!message || message.role !== 'assistant' || message.activityTransient
      || message.presentationOnly || message.history_eligible === false
      || message.localSpeech) return '';
  const kind = String(message.kind || '').toLowerCase();
  const channel = String(message.channel || '').toLowerCase();
  const source = String(message.source || '').toLowerCase();
  if (['meter-cost', 'system', 'workbench-local-speech'].includes(source)) return '';
  if (kind && kind !== 'final') return '';
  if (channel && channel !== 'final') return '';
  return String(message.plainContent || message.content || '').trim();
}

export function voiceReplyRef(message) {
  // The transcript will replace a live final's message ID with this run reference.
  if (message.source === 'frontend-feed:final' && message.runId) return `run:${message.runId}:assistant`;
  return message.canonicalMessageRef || message.messageRef;
}

export function lastSpeakableAssistantReply(messages = []) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const text = speakableText(message);
    if (text) return { text, messageRef: voiceReplyRef(message) };
  }
  return null;
}

export function lastSpeakableAssistantText(messages) {
  return lastSpeakableAssistantReply(messages)?.text || '';
}

export function selectSayReplies(messages = [], selection = { start: 1, end: 1 }) {
  const newest = [];
  const seen = new Set();
  for (let index = messages.length - 1; index >= 0 && newest.length < selection.end; index -= 1) {
    const message = messages[index];
    const text = speakableText(message);
    if (!text) continue;
    const identity = message.logicalId || message.runId || message.messageRef;
    if (identity && seen.has(identity)) continue;
    if (identity) seen.add(identity);
    newest.push(message);
  }
  return {
    replies: newest.slice(selection.start - 1, selection.end).reverse(),
    available: newest.length,
  };
}

export function selectSayTexts(messages, selection) {
  const { replies, available } = selectSayReplies(messages, selection);
  return { texts: replies.map(speakableText), available };
}

export function finalVoiceReply(messages = [], requestId, runId = null) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const requestMatch = message?.requestId === requestId;
    const runMatch = runId && (message?.runId === runId
      || message?.messageRef === `run:${runId}:assistant`);
    if ((!requestMatch && !runMatch)
        || (message.kind && message.kind !== 'final')
        || (message.channel && message.channel !== 'final')) continue;
    const text = speakableText(message);
    if (text) return { text, messageRef: voiceReplyRef(message) };
  }
  return null;
}

export function finalVoiceReplyText(messages, requestId, runId) {
  return finalVoiceReply(messages, requestId, runId)?.text || '';
}

export function decodeSpeechPayload(payload) {
  if (payload?.ok === true && payload?.skipped === true) return null;
  const content = String(payload?.content_b64 || '');
  const mediaType = String(payload?.media_type || '');
  if (payload?.ok !== true || !AUDIO_TYPES.has(mediaType)
      || !content || !AUDIO_BASE64.test(content)) throw new Error('speech_response_invalid');
  let bytes;
  try {
    bytes = globalThis.atob(content);
  } catch {
    throw new Error('speech_response_invalid');
  }
  if (!audioMatchesType(mediaType, bytes)
      || (payload.size_bytes != null && Number(payload.size_bytes) !== bytes.length)) {
    throw new Error('speech_response_invalid');
  }
  return {
    dataUrl: `data:${mediaType};base64,${content}`,
    profile: String(payload.profile || ''),
    provider: String(payload.provider || ''),
    fallbackFrom: String(payload.fallback_from || ''),
    fallbackReasonCode: String(payload.fallback_reason_code || ''),
    fallbackReason: String(payload.fallback_reason || ''),
    voiceName: String(payload.voice_name || ''),
    language: String(payload.language || ''),
    languageConfidence: Number.isFinite(Number(payload.language_confidence))
      ? Number(payload.language_confidence) : null,
    languageScores: payload.language_scores && typeof payload.language_scores === 'object'
      ? { ...payload.language_scores } : {},
    adaptedFromVoice: String(payload.adapted_from_voice || ''),
    adaptationReason: String(payload.adaptation_reason || ''),
    styleRequested: String(payload.style_requested || ''),
    styleApplied: typeof payload.style_applied === 'boolean' ? payload.style_applied : null,
    styleReason: String(payload.style_reason || ''),
    notice: String(payload.notice || ''),
    requestId: String(payload.request_id || ''),
    sizeBytes: bytes.length,
  };
}

function speechPause(milliseconds, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const cancel = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

export async function requestWorkbenchSpeech(
  agentId,
  text,
  reason,
  sourceLanguageOrFetch = '',
  fetchImpl = fetch,
  { signal, pollIntervalMs = 750 } = {},
) {
  const legacyFetch = typeof sourceLanguageOrFetch === 'function' ? sourceLanguageOrFetch : null;
  const sourceLanguage = legacyFetch ? '' : String(sourceLanguageOrFetch || '').trim();
  const requester = legacyFetch || fetchImpl;
  const controller = new AbortController();
  const abort = () => controller.abort();
  const headers = { 'Content-Type': 'application/json', 'X-HASHI-Speech': '1' };
  let jobPath = '';
  let deleting = false;
  const cleanup = () => {
    if (!jobPath || deleting) return;
    deleting = true;
    try {
      Promise.resolve(requester(jobPath, {
        method: 'DELETE', headers, keepalive: true, signal: AbortSignal.timeout(30000),
      })).catch(() => {});
    } catch { /* The server lease also cancels abandoned delivery. */ }
  };
  const leave = () => { abort(); cleanup(); };
  signal?.addEventListener('abort', leave, { once: true });
  globalThis.addEventListener?.('pagehide', leave);
  const step = (url, options = {}) => requester(url, {
    ...options, headers,
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
  });
  const responseJson = async response => {
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload || payload.ok !== true) {
      const code = String(payload?.error_code || payload?.code || `HTTP_${response.status}`);
      const detail = String(payload?.error_message || payload?.error || code);
      throw Object.assign(new Error(detail), {
        code, status: response.status,
        providerFailures: Array.isArray(payload?.provider_failures)
          ? payload.provider_failures.map(failure => ({ ...failure })) : [],
      });
    }
    return payload;
  };
  try {
    if (signal?.aborted) controller.abort();
    controller.signal.throwIfAborted();
    const response = await step(`/api/agents/${encodeURIComponent(agentId)}/speech`, {
      method: 'POST',
      body: JSON.stringify({ text, reason, source_language: sourceLanguage, delivery: 'job' }),
    });
    let payload = await responseJson(response);
    if (response.status !== 202) return decodeSpeechPayload(payload);
    if (!/^[0-9a-f-]{36}$/u.test(String(payload.job_id || ''))) {
      throw new Error('speech_response_invalid');
    }
    jobPath = `/api/agents/${encodeURIComponent(agentId)}/speech/jobs/${payload.job_id}`;
    for (;;) {
      payload = await responseJson(await step(jobPath));
      if (payload.state === 'completed') break;
      if (payload.state !== 'running') throw new Error('speech_response_invalid');
      await speechPause(pollIntervalMs, controller.signal);
    }
    const result = payload.result;
    if (result?.skipped) return decodeSpeechPayload(result);
    const size = Number(result?.size_bytes);
    if (!Number.isSafeInteger(size) || size <= 0 || !AUDIO_TYPES.has(String(result?.media_type || ''))) {
      throw new Error('speech_response_invalid');
    }
    const binary = [];
    const received = [];
    for (let offset = 0; offset < size;) {
      const part = await step(jobPath + '/audio?offset=' + offset);
      if (!part.ok) await responseJson(part);
      const bytes = new Uint8Array(await part.arrayBuffer());
      if (!bytes.length || bytes.length > 256 * 1024 || offset + bytes.length > size
          || Number(part.headers.get('x-hashi-audio-offset')) !== offset
          || Number(part.headers.get('x-hashi-audio-size')) !== size) {
        throw new Error('speech_response_invalid');
      }
      received.push(bytes);
      for (let start = 0; start < bytes.length; start += 16384) {
        binary.push(String.fromCharCode(...bytes.subarray(start, start + 16384)));
      }
      offset += bytes.length;
    }
    if (result.sha256 && globalThis.crypto?.subtle) {
      const complete = new Uint8Array(size);
      let offset = 0;
      for (const bytes of received) { complete.set(bytes, offset); offset += bytes.length; }
      const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', complete));
      const actual = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
      if (actual !== result.sha256) throw new Error('speech_response_invalid');
    }
    return decodeSpeechPayload({ ...result, content_b64: globalThis.btoa(binary.join('')) });
  } finally {
    signal?.removeEventListener('abort', leave);
    globalThis.removeEventListener?.('pagehide', leave);
    cleanup();
  }
}

function formatTemplate(template, values) {
  return Object.entries(values).reduce(
    (text, [key, value]) => text.replaceAll(`{${key}}`, String(value || '')),
    String(template || ''),
  );
}

export function formatSpeechFailure(error, ui = {}) {
  const code = String(error?.code || 'speech_generation_failed');
  const status = /^HTTP_([0-9]{3})$/u.exec(code)?.[1];
  const knownReason = ['speech_timeout','tts_timeout'].includes(code) ? ui.messageReadAloudTimeout
    : code === 'speech_cancelled' ? ui.messageReadAloudCancelled
      : ['speech_outcome_unknown','speech_owner_restarted'].includes(code) ? ui.messageReadAloudUncertain
        : code === 'speech_busy' ? ui.messageReadAloudBusy
    : code === 'speech_job_not_found' ? ui.messageReadAloudExpired
      : status ? formatTemplate(ui.messageReadAloudTransportFailed
        || 'The speech request returned HTTP {status} without usable audio.', { status }) : '';
  const reason = knownReason || String(error?.message || '').trim()
    || 'Speech generation failed without a usable reason.';
  return formatTemplate(
    ui.messageReadAloudFailedDetail
      || 'Audio could not be generated: {reason} (error code: {code})',
    { reason, code },
  );
}

export function formatSpeechFallback(asset, ui = {}) {
  if (!asset?.fallbackFrom) return '';
  const primary = String(asset.fallbackFrom || 'primary TTS');
  const fallback = String(asset.provider || 'local TTS');
  const reason = String(asset.fallbackReason || '').trim()
    || String(asset.fallbackReasonCode || 'primary provider failure');
  return formatTemplate(
    ui.messageReadAloudFallback
      || 'Automatically switched from {primary} to {fallback}. Reason: {reason}',
    { primary, fallback, reason },
  );
}

let speechMessageSequence = 0;
export function makeLocalSpeechMessage(asset, label, activityRequestId = null) {
  speechMessageSequence += 1;
  const timestamp = new Date().toISOString();
  return {
    role: 'assistant',
    content: String(asset.notice || ''),
    plainContent: String(asset.notice || ''),
    source: 'workbench-local-speech',
    channel: 'speech',
    kind: 'voice',
    timestamp,
    createdAt: timestamp,
    localSpeech: true,
    activityTransient: true,
    activityRequestId,
    messageRef: `workbench-speech:${asset.requestId || timestamp}:${speechMessageSequence}`,
    attachments: [{
      modality: 'audio',
      kind: 'voice',
      mime_type: 'audio/ogg',
      caption: label,
      size_bytes: asset.sizeBytes,
      localAudioDataUrl: asset.stream ? '' : asset.dataUrl,
      ...(asset.stream ? { localAudioStream: asset.stream } : {}),
    }],
  };
}
