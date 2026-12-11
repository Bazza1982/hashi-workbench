import { createHash, randomUUID } from 'node:crypto';
import { joinSpeechAudio, speechTextParts } from './speech_audio.js';
import { connectionKey, prepareLogicalSpeech, postSpeech, speechTask } from './speech_preparation.js';

const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/u;
const SAFE_ID = /^[a-z0-9][a-z0-9_.-]{0,95}$/u;
const SOURCE_LANGUAGE = /^[A-Za-z0-9_-]{1,35}$/u;
const REASONS = new Set(['say', 'voice_reply', 'message_read_aloud']);
// HTTP transport bounds apply; the utterance itself has no character cutoff.
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;
// The delivery chain prefers MP3 for the chat bubble; a provider that still
// answers with Ogg stays valid so neither side has to be upgraded in lockstep.
const AUDIO_TYPES = new Set(['audio/ogg', 'audio/mpeg']);

function audioMatchesType(mediaType, audio) {
  if (mediaType === 'audio/ogg') return audio.subarray(0, 4).equals(Buffer.from('OggS'));
  if (mediaType !== 'audio/mpeg' || audio.length < 3) return false;
  if (audio.subarray(0, 3).toString('latin1') === 'ID3') return true;
  return audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0;
}
const ERROR_MESSAGES = {
  speech_timeout: 'Speech generation exceeded its estimated time budget.',
  speech_cancelled: 'Speech generation was stopped.',
  speech_outcome_unknown: 'Speech was accepted, but its final result could not be confirmed. Generation was not automatically repeated.',
  speech_owner_restarted: 'The speech worker restarted before its result was confirmed. Generation was not automatically repeated.',
  speech_voice_changed: 'The voice selection changed. Start a new reading.',
  speech_expired: 'The temporary speech result expired. Start a new reading.',
  speech_split_required: 'This segment exceeds the native time budget and needs to be split further.',
  speech_agent_invalid: 'The selected Agent identifier is invalid.',
  speech_text_invalid: 'The message has no readable text.',
  speech_reason_invalid: 'This Workbench speech action is not supported.',
  speech_language_invalid: 'The Workbench display language is invalid.',
  speech_connection_unavailable: 'No enabled HASHI connection is available for speech.',
  speech_response_invalid: 'HASHI returned an invalid or unplayable speech asset.',
  speech_connection_changed: 'The HASHI connection changed while speech was being generated. Try again.',
  speech_forbidden: 'The speech request was blocked because it did not come from this Workbench page.',
};

function safeDetail(value, maxLength = 500) {
  return String(value || '')
    .replace(/\b(?:https?|wss?):\/\/[^\s'"<>]+/giu, '[service URL omitted]')
    .replace(/\b(token|key|secret|signature|sig|authorization|sec-ms-gec)\s*[=:]\s*[^\s,;'" ]+/giu, '$1=[redacted]')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, maxLength);
}

function safeId(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return SAFE_ID.test(normalized) ? normalized : '';
}

function safeProviderFailures(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 4).map((failure) => ({
    provider: safeId(failure?.provider),
    code: safeId(failure?.code) || 'tts_provider_failed',
    reason: safeDetail(failure?.reason) || 'The speech provider failed without a reason.',
    retryable: failure?.retryable === true,
  }));
}

function fail(code, status = 400, errorMessage = '', details = {}) {
  const normalizedCode = safeId(code) || 'speech_generation_failed';
  throw Object.assign(new Error(normalizedCode), {
    code: normalizedCode,
    status,
    errorMessage: safeDetail(errorMessage) || ERROR_MESSAGES[normalizedCode]
      || 'Speech generation failed without a usable reason.',
    providerFailures: safeProviderFailures(details.provider_failures),
  });
}

export function prepareSpeechRequest(agentId, body, connection) {
  const agent = String(agentId || '').trim();
  const text = String(body?.text || '').trim();
  const reason = String(body?.reason || 'say').trim().toLowerCase();
  const sourceLanguage = String(body?.source_language || '').trim();
  if (!AGENT_ID.test(agent)) fail('speech_agent_invalid');
  if (!text) fail('speech_text_invalid');
  if (!REASONS.has(reason)) fail('speech_reason_invalid');
  if (sourceLanguage && !SOURCE_LANGUAGE.test(sourceLanguage)) fail('speech_language_invalid');
  if (!connection?.enabled) fail('speech_connection_unavailable', 503);
  if (body?.connection_id && body.connection_id !== connection.id) fail('speech_connection_changed', 409);
  return {
    connectionKey: connectionKey(connection),
    reason,
    voiceBody: { agent },
    speechBody: {
      agent,
      text,
      source_language: sourceLanguage,
      request_id: `workbench-speech-${randomUUID()}`,
    },
  };
}

function validateAudioPayload(payload, requestId) {
  const content = String(payload?.content_b64 || '');
  if (payload?.ok !== true || !AUDIO_TYPES.has(payload?.media_type)
      || payload?.request_id !== requestId || !content || !BASE64.test(content)) {
    fail('speech_response_invalid', 502);
  }
  const audio = Buffer.from(content, 'base64');
  if (!audio.length || !audioMatchesType(payload.media_type, audio)) {
    fail('speech_response_invalid', 502);
  }
  const digest = createHash('sha256').update(audio).digest('hex');
  if (payload.sha256 && payload.sha256 !== digest) fail('speech_response_invalid', 502);
  if (payload.size_bytes != null && Number(payload.size_bytes) !== audio.length) {
    fail('speech_response_invalid', 502);
  }
  const confidence = Number(payload.language_confidence);
  const rawScores = payload.language_scores && typeof payload.language_scores === 'object'
    ? payload.language_scores : {};
  const languageScores = Object.fromEntries(
    ['en', 'zh', 'ja']
      .filter(language => Number.isFinite(Number(rawScores[language])))
      .map(language => [language, Math.max(0, Math.min(1, Number(rawScores[language])))]),
  );
  return {
    ok: true,
    content_b64: content,
    media_type: payload.media_type,
    size_bytes: audio.length,
    sha256: digest,
    profile: String(payload.profile || ''),
    provider: safeId(payload.provider),
    fallback_from: safeId(payload.fallback_from),
    fallback_reason_code: safeId(payload.fallback_reason_code),
    fallback_reason: safeDetail(payload.fallback_reason),
    voice_name: safeDetail(payload.voice_name, 180),
    language: safeId(payload.language),
    language_confidence: Number.isFinite(confidence)
      ? Math.max(0, Math.min(1, confidence)) : null,
    language_scores: languageScores,
    adapted_from_voice: safeDetail(payload.adapted_from_voice, 180),
    adaptation_reason: safeId(payload.adaptation_reason),
    style_requested: safeId(payload.style_requested),
    style_applied: typeof payload.style_applied === 'boolean' ? payload.style_applied : null,
    style_reason: safeId(payload.style_reason),
    performance: {
      requested: payload.performance?.requested === true,
      applied: payload.performance?.applied === true,
      reason: safeId(payload.performance?.reason),
      plan_id: safeId(payload.performance?.plan_id),
      planning_ms: Number.isFinite(payload.performance?.planning_ms) ? payload.performance.planning_ms : null,
      sampled: payload.performance?.sampled === true,
    },
    notice: safeDetail(payload?.notice, 800),
    request_id: requestId,
  };
}

async function upstreamJson(response, fallbackCode) {
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || typeof payload !== 'object' || payload.ok === false) {
    fail(
      String(payload?.code || payload?.error_code || fallbackCode),
      response.status >= 400 && response.status < 600 ? response.status : 502,
      payload?.error || payload?.error_message,
      payload || {},
    );
  }
  return payload;
}

export function speechConnectionKey(connection) {
  return connectionKey(connection);
}

export function validateSpeechIngress(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site'
      || req.headers['x-hashi-speech'] !== '1'
      || (req.method !== 'GET' && req.method !== 'DELETE'
        && !String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json'))) {
    fail('speech_forbidden', 403);
  }
}

export function speechFailurePayload(error) {
  const errorCode = error?.name === 'TimeoutError' ? 'speech_timeout'
    : error?.name === 'AbortError' ? 'speech_cancelled'
    : typeof error?.code === 'string' ? (safeId(error.code) || 'speech_generation_failed')
    : 'speech_generation_failed';
  const payload = {
    ok: false,
    error_code: errorCode,
    error_message: safeDetail(error.errorMessage)
      || ERROR_MESSAGES[errorCode]
      || safeDetail(error.message)
      || 'Speech generation failed without a usable reason.',
  };
  if (error.providerFailures?.length) payload.provider_failures = error.providerFailures;
  return payload;
}

// Both delivery paths share the authenticated speech operation and its resource budget.
export async function generateSpeech(prepared, connection, {
  registry, gateway, fetchImpl, joinAudio = joinSpeechAudio, signal, onProgress, retryFailed = false,
}) {
  const dependencies = { registry, gateway, fetchImpl, signal, retryFailed };
  async function requestTaskPiece(body) {
    try { return await speechTask(prepared, connection, dependencies, body); }
    catch (error) {
      if (error.code !== 'speech_split_required' || Array.from(body.text).length <= 16) throw error;
      const chars = Array.from(body.text), middle = Math.floor(chars.length / 2);
      const texts = [chars.slice(0,middle).join(''), chars.slice(middle).join('')];
      const results = [];
      for (let index=0; index<texts.length; index++) {
        const child = {...body, text:texts[index],
          request_id: 'speech-piece-' + createHash('sha256').update(body.request_id + ':' + index).digest('hex')};
        results.push(validateAudioPayload(await requestTaskPiece(child), child.request_id));
      }
      const joined = await joinAudio((async function* () {
        for (const result of results) yield Buffer.from(result.content_b64, 'base64');
      })(), {signal});
      return {...results[0], request_id:body.request_id, media_type:joined.media_type || 'audio/ogg', content_b64:joined.audio.toString('base64'),
        size_bytes:joined.audio.length, sha256:createHash('sha256').update(joined.audio).digest('hex'),
        performance: results.every(result => result.performance?.applied === true)
          ? results[0].performance : {...results[0].performance, applied:false}};
    }
  }
  const request = async (route, body) => prepared.speechTaskProtocol === 'speech-tasks-v1'
    ? new Response(JSON.stringify({ok:true, ...await requestTaskPiece(body)}),
      {status:200, headers:{'Content-Type':'application/json'}})
    : postSpeech(prepared, connection, dependencies, route, body);
  const skipped = await prepareLogicalSpeech(prepared, connection, dependencies);
  if (skipped) return skipped;
  const checkConnection = () => {
    const current = registry.active();
    if (!current || prepared.connectionKey !== connectionKey(current)) {
      fail('speech_connection_changed', 409);
    }
  };
  let payload;
  let segmentCount = 0;
  let first;
  // Reading the provider is not encoding: only a fully read single-segment
  // reply may fall back to the bytes the provider sent.
  const performances = [];
  const parts = [...speechTextParts(prepared.speechBody.text)].filter(text => Boolean(text.trim()));
  async function* segments() {
    for (const text of parts) {
      checkConnection();
      const body = { ...prepared.speechBody, text,
        request_id: prepared.speechBody.request_id + '-part-' + segmentCount };
      const result = validateAudioPayload(await upstreamJson(
        await request('/api/tui/speech', body), 'tts_generation_failed',
      ), body.request_id);
      first ||= result;
      performances.push(result.performance);
      segmentCount += 1;
      onProgress?.(segmentCount);
      yield Buffer.from(result.content_b64, 'base64');
    }
  }
  try {
    // One delivery shape for every reply length: joining is what makes the
    // audio MP3-first, so a short reply goes through it just like a long one.
    const joined = await joinAudio(segments(), { signal });
    payload = {
      ...first, performance: { ...(first?.performance || {}),
        requested: performances.some(value => value?.requested === true),
        applied: performances.every(value => value?.applied === true) }, content_b64: joined.audio.toString('base64'), size_bytes: joined.audio.length,
      sha256: createHash('sha256').update(joined.audio).digest('hex'),
      media_type: joined.media_type || 'audio/ogg',
      request_id: prepared.speechBody.request_id,
    };
  } catch (error) {
    signal?.throwIfAborted();
    // A build without the encoder still delivers a one-segment reply exactly
    // as the provider sent it; only a reply that needs joining requires it.
    if (parts.length !== 1 || segmentCount !== 1 || !first) throw error;
    // The single part was requested under the per-part identity, so it is
    // re-labelled with the reply identity the caller asked for.
    payload = { ...first, request_id: prepared.speechBody.request_id };
  }
  checkConnection();
  return { ...validateAudioPayload(payload, prepared.speechBody.request_id), segments: segmentCount };
}

export async function handleSpeechProxy(req, res, dependencies) {
  const reply = (status, payload) => res.status(status).set('Cache-Control', 'no-store').json(payload);
  const controller = new AbortController();
  const cancel = () => { if (!res.writableEnded) controller.abort(); };
  req.once?.('aborted', cancel);
  res.once?.('close', cancel);
  try {
    validateSpeechIngress(req);
    const connection = dependencies.registry.active();
    const prepared = prepareSpeechRequest(req.params.agentId, req.body, connection);
    const result = await generateSpeech(prepared, connection, {
      ...dependencies, signal: controller.signal,
    });
    res.set('X-Hashi-Speech-Segments', String(result.segments || 1));
    return reply(200, result);
  } catch (error) {
    if (!res.destroyed) return reply(Number(error.status) || 502, speechFailurePayload(error));
  } finally {
    req.removeListener?.('aborted', cancel);
    res.removeListener?.('close', cancel);
  }
}
