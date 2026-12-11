import crypto from 'node:crypto';
import { operationFailureDetails } from '../shared/operation_failure_contract.js';

const DEFAULT_MAX_ATTACHMENTS = 16;
const DEFAULT_MAX_ATTACHMENT_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;

export class FrontendConnectorError extends Error {
  constructor(code, message, status = 502, details = {}) {
    super(message);
    this.name = 'FrontendConnectorError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function safeString(value, maxLength = 512) {
  return typeof value === 'string' && value.trim()
    ? value.trim().slice(0, maxLength)
    : null;
}

function selectedFields(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const selected = {};
  for (const [key, kind] of Object.entries(fields)) {
    const candidate = value[key];
    if (kind === 'string') {
      const normalized = safeString(candidate);
      if (normalized !== null) selected[key] = normalized;
    } else if (kind === 'nullable-string') {
      const normalized = safeString(candidate);
      if (normalized !== null || candidate === null) selected[key] = normalized;
    } else if (kind === 'boolean' && typeof candidate === 'boolean') {
      selected[key] = candidate;
    } else if (kind === 'number' && Number.isSafeInteger(candidate)) {
      selected[key] = candidate;
    }
  }
  return Object.keys(selected).length ? selected : null;
}

function frontendRejectionDetails(payload, code) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
  const details = operationFailureDetails(payload);
  if (typeof payload.accepted === 'boolean' || payload.accepted === null) {
    details.accepted = payload.accepted;
  }
  for (const key of [
    'state', 'transfer_id', 'target_agent', 'target_instance',
    'session_id', 'request_id', 'run_id', 'message_id',
  ]) {
    const value = safeString(payload[key]);
    if (value !== null) details[key] = value;
  }
  const admission = selectedFields(payload.admission, {
    type: 'string',
    version: 'number',
    status: 'string',
    session_id: 'string',
    run_id: 'nullable-string',
    request_id: 'string',
    idempotency_digest: 'string',
    replayed: 'boolean',
    reason: 'string',
  });
  if (admission) details.admission = admission;
  const canonicalResult = selectedFields(payload.canonical_result, {
    event_id: 'nullable-string',
    message_id: 'string',
    message_event_id: 'string',
  });
  if (canonicalResult) details.canonical_result = canonicalResult;
  if (code === 'session_transferred') {
    const redirect = selectedFields(payload.redirect, {
      transfer_id: 'string',
      target_agent: 'string',
      target_instance: 'string',
    });
    if (redirect) details.redirect = redirect;
  }
  return details;
}

export function frontendConnectorErrorPayload(error) {
  const details = error?.details && typeof error.details === 'object'
    ? error.details
    : {};
  return {
    ok: false,
    ...details,
    error_code: String(error?.code || 'frontend_connector_failed'),
    error: String(error?.message || 'The Frontend Connector request failed.'),
  };
}

async function responseJson(response, code) {
  const text = await response.text();
  let payload = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    throw new FrontendConnectorError(code, 'HASHI returned an invalid JSON response.', 502);
  }
  if (!response.ok || payload?.ok !== true) {
    const errorCode = String(payload?.code || payload?.error_code || code);
    throw new FrontendConnectorError(
      errorCode,
      String(payload?.error || payload?.detail || `HASHI request failed with HTTP ${response.status}.`),
      Number(response.status) || 502,
      frontendRejectionDetails(payload, errorCode),
    );
  }
  return payload;
}

function positiveLimit(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function validateConnector(capabilities, { attachmentCount = 0, audioCount = 0, hasText = false } = {}) {
  const connector = capabilities?.frontend_connector;
  const contentTypes = new Set(connector?.content_types || []);
  if (capabilities?.session_api_version !== '1.0'
      || connector?.atomic_run_admission !== true
      || capabilities?.message_freshness?.capability !== 'message_freshness_v1'
      || capabilities?.message_freshness?.pending_receipt_supported !== true
      || (hasText && !contentTypes.has('text'))
      || (attachmentCount > 0 && (!contentTypes.has('attachment')
        || connector?.attachment_stage_idempotency !== true
        || (attachmentCount > 1 && connector?.multi_attachment !== true)
        || (attachmentCount > 1 && connector?.preserves_attachment_order !== true)))) {
    throw new FrontendConnectorError(
      attachmentCount > 1 ? 'multi_attachment_unsupported'
        : attachmentCount > 0 && connector?.attachment_stage_idempotency !== true
          ? 'attachment_idempotency_unsupported'
          : capabilities?.message_freshness?.capability !== 'message_freshness_v1'
            ? 'message_freshness_unsupported'
            : 'session_run_unsupported',
      attachmentCount > 1
        ? 'The selected HASHI connection does not support atomic multi-attachment messages.'
        : attachmentCount > 0 && connector?.attachment_stage_idempotency !== true
          ? 'The selected HASHI connection cannot safely replay staged attachments.'
          : capabilities?.message_freshness?.capability !== 'message_freshness_v1'
            ? 'The selected HASHI connection does not support delayed-message protection. Upgrade HASHI before sending.'
            : 'The selected HASHI connection does not support canonical Session Runs.',
      409,
    );
  }
  if (audioCount > 0 && (
    !contentTypes.has('audio')
    || capabilities?.audio?.input !== true
    || !new Set(capabilities?.audio?.semantic_roles || []).has('voice_message')
  )) {
    throw new FrontendConnectorError(
      'audio_attachment_unsupported',
      'The selected HASHI connection does not support safe Session voice input.',
      409,
    );
  }
  return {
    maxAttachments: positiveLimit(
      capabilities?.limits?.max_attachments_per_message,
      DEFAULT_MAX_ATTACHMENTS,
    ),
    maxAttachmentBytes: positiveLimit(
      capabilities?.limits?.max_attachment_bytes,
      DEFAULT_MAX_ATTACHMENT_BYTES,
    ),
    maxTotalBytes: positiveLimit(
      capabilities?.limits?.max_total_attachment_bytes_per_message,
      DEFAULT_MAX_TOTAL_BYTES,
    ),
  };
}

function normalizeFile(file, limits) {
  const buffer = Buffer.isBuffer(file?.buffer) ? file.buffer : Buffer.from(file?.buffer || []);
  const mediaType = String(file?.mimetype || 'application/octet-stream').split(';', 1)[0].trim().toLowerCase()
    || 'application/octet-stream';
  const semanticRole = String(file?.semanticRole || '').trim().toLowerCase();
  if (semanticRole && (!mediaType.startsWith('audio/')
      || !['voice_message', 'audio_attachment'].includes(semanticRole))) {
    throw new FrontendConnectorError(
      'attachment_semantic_role_invalid',
      'An attachment semantic role is not valid for its media type.',
      400,
    );
  }
  const size = Number(file?.size ?? buffer.length);
  if (file?.buffer == null || size !== buffer.length) {
    throw new FrontendConnectorError(
      'attachment_bytes_invalid',
      'Attachment bytes are missing or changed before upload.',
      400, { accepted: false },
    );
  }
  if (size > limits.maxAttachmentBytes) {
    throw new FrontendConnectorError(
      'attachment_too_large',
      'An attachment exceeds the selected HASHI connection limit.',
      413, { accepted: false, actual: size, maximum: limits.maxAttachmentBytes },
    );
  }
  return {
    filename: String(file?.originalname || 'attachment.bin').slice(0, 512),
    mediaType,
    ...(semanticRole ? { semanticRole } : {}),
    size,
    buffer,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
  };
}

async function jsonBridgeRequest(bridgeRequest, path, {
  method = 'GET', body, headers = {}, signal,
} = {}, code) {
  const response = await bridgeRequest(path, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(signal ? { signal } : {}),
  });
  return responseJson(response, code);
}

export async function probeFrontendTextCapabilities({ bridgeRequest, signal } = {}) {
  if (typeof bridgeRequest !== 'function') {
    throw new TypeError('bridgeRequest is required');
  }
  const capabilities = await jsonBridgeRequest(
    bridgeRequest,
    '/api/v1/capabilities',
    { signal },
    'frontend_connector_capabilities_unavailable',
  );
  validateConnector(capabilities, { hasText: true });
  return capabilities;
}

export async function deliverFrontendMessage({
  bridgeRequest,
  agentId,
  sessionId,
  contextGeneration = null,
  text = '',
  files = [],
  idempotencyKey,
  originatedAt = null,
  sourceMessageId = null,
  surface = 'hashi-workbench-v2',
  clientId = 'hashi-workbench-v2',
  deliveryPolicy = null,
  capabilities: suppliedCapabilities = null,
  cleanupBridgeRequest = bridgeRequest,
  signal,
}) {
  if (typeof bridgeRequest !== 'function') {
    throw new TypeError('bridgeRequest is required');
  }
  const normalizedSessionId = String(sessionId || '').trim();
  const normalizedIdempotencyKey = String(idempotencyKey || '').trim();
  const normalizedOriginatedAt = safeString(originatedAt, 64);
  const normalizedSourceMessageId = safeString(sourceMessageId, 256)
    || normalizedIdempotencyKey;
  const normalizedClientId = String(clientId || 'hashi-workbench-v2').slice(0, 128);
  let resolvedSessionId = normalizedSessionId;
  let resolvedContextGeneration = contextGeneration;
  if (!resolvedSessionId && String(agentId || '').trim()) {
    const primary = await jsonBridgeRequest(
      bridgeRequest,
      `/api/v1/agents/${encodeURIComponent(String(agentId).trim())}/primary-session`,
      { signal },
      'session_identity_unavailable',
    );
    resolvedSessionId = String(primary?.session?.session_id || '').trim();
    if (!Number.isSafeInteger(resolvedContextGeneration)) {
      resolvedContextGeneration = Number(primary?.session?.context_generation);
    }
  }
  if (!resolvedSessionId) {
    throw new FrontendConnectorError(
      'session_identity_unavailable',
      'The current HASHI Session is not available. Refresh the connection and try again.',
      409,
    );
  }
  if (!normalizedIdempotencyKey) {
    throw new FrontendConnectorError('idempotency_key_required', 'A send identity is required.', 400);
  }
  if (!Array.isArray(files)) {
    throw new FrontendConnectorError('attachments_invalid', 'Attachments must be a list.', 400);
  }
  const normalizedText = String(text || '');
  if (!normalizedText.trim() && files.length === 0) {
    throw new FrontendConnectorError('message_required', 'Text or an attachment is required.', 400);
  }

  const capabilities = suppliedCapabilities || await jsonBridgeRequest(
    bridgeRequest,
    '/api/v1/capabilities',
    { signal },
    'frontend_connector_capabilities_unavailable',
  );
  const limits = validateConnector(capabilities, {
    attachmentCount: files.length,
    audioCount: files.filter(file => String(file?.mimetype || '').split(';', 1)[0]
      .trim().toLowerCase().startsWith('audio/')).length,
    hasText: normalizedText.trim().length > 0,
  });
  if (files.length > limits.maxAttachments) {
    throw new FrontendConnectorError(
      'too_many_attachments',
      'The message exceeds the selected HASHI connection attachment limit.',
      413, { accepted: false, actual: files.length, maximum: limits.maxAttachments },
    );
  }
  const normalizedFiles = files.map(file => normalizeFile(file, limits));
  const totalBytes = normalizedFiles.reduce((total, file) => total + file.size, 0);
  if (totalBytes > limits.maxTotalBytes) {
    throw new FrontendConnectorError(
      'attachments_too_large',
      'The combined attachments exceed the selected HASHI connection limit.',
      413, { accepted: false, actual: totalBytes, maximum: limits.maxTotalBytes },
    );
  }

  const attachments = [];
  const stagedIds = [];
  let admissionAttempted = false;
  try {
  for (const [fileIndex, file] of normalizedFiles.entries()) {
    const stageIdempotencyKey = crypto.createHash('sha256')
      .update(`${normalizedIdempotencyKey}\u0000attachment:${fileIndex}`)
      .digest('hex');
    const staged = await jsonBridgeRequest(
      bridgeRequest,
      `/api/v1/sessions/${encodeURIComponent(resolvedSessionId)}/attachments`,
      {
        method: 'POST',
        body: {
          filename: file.filename,
          media_type: file.mediaType,
          size_bytes: file.size,
          sha256: file.sha256,
          idempotency_key: stageIdempotencyKey,
          ...(file.semanticRole ? { semantic_role: file.semanticRole } : {}),
        },
        signal,
      },
      'attachment_stage_failed',
    );
    const attachmentId = String(staged?.attachment?.attachment_id || '').trim();
    if (attachmentId) stagedIds.push(attachmentId);
    if (!attachmentId || staged?.attachment?.upload_required !== true) {
      throw new FrontendConnectorError(
        'attachment_stage_invalid',
        'HASHI did not return a usable staged attachment.',
        502,
      );
    }
    const uploadResponse = await bridgeRequest(
      `/api/v1/sessions/${encodeURIComponent(resolvedSessionId)}/attachments/${encodeURIComponent(attachmentId)}/content`,
      {
        method: 'PUT',
        headers: {
          Accept: 'application/json',
          'Content-Type': file.mediaType,
        },
        body: file.buffer,
        signal,
      },
    );
    await responseJson(uploadResponse, 'attachment_upload_failed');
    await jsonBridgeRequest(
      bridgeRequest,
      `/api/v1/sessions/${encodeURIComponent(resolvedSessionId)}/attachments/${encodeURIComponent(attachmentId)}/commit`,
      { method: 'POST', signal },
      'attachment_commit_failed',
    );
    attachments.push({ attachmentId, mediaType: file.mediaType, semanticRole: file.semanticRole || '' });
  }

  const content = [];
  if (normalizedText.trim()) content.push({ type: 'text', text: normalizedText });
  content.push(...attachments.map(({ attachmentId, mediaType, semanticRole }) => ({
    type: mediaType.startsWith('audio/') ? 'audio' : 'attachment',
    attachment_id: attachmentId,
    ...(mediaType.startsWith('audio/') ? { mime_type: mediaType } : {}),
    ...(semanticRole ? { semantic_role: semanticRole } : {}),
  })));
  admissionAttempted = true;
  const receipt = await jsonBridgeRequest(
    bridgeRequest,
    `/api/v1/sessions/${encodeURIComponent(resolvedSessionId)}/runs`,
    {
      method: 'POST',
      headers: { 'X-Client-Id': normalizedClientId },
      body: {
        idempotency_key: normalizedIdempotencyKey,
        originated_at: normalizedOriginatedAt,
        source_message_id: normalizedSourceMessageId,
        client_id: normalizedClientId,
        surface: String(surface || 'hashi-workbench-v2'),
        ...(deliveryPolicy && typeof deliveryPolicy === 'object'
          ? { delivery_policy: deliveryPolicy }
          : {}),
        session_context_generation: Number.isSafeInteger(resolvedContextGeneration)
          ? resolvedContextGeneration
          : null,
        message: { content },
      },
      signal,
    },
    'run_admission_failed',
  );
  const confirmationStates = new Set([
    'awaiting_confirmation', 'confirming', 'discarded', 'expired', 'superseded',
  ]);
  if (receipt?.accepted === false && confirmationStates.has(receipt?.state)) {
    const confirmationId = safeString(
      receipt?.confirmation?.confirmation_id || receipt?.confirmation?.id,
      128,
    );
    if (receipt.session_id && receipt.session_id !== resolvedSessionId) {
      throw new FrontendConnectorError(
        'confirmation_scope_mismatch',
        'HASHI returned a delayed-message confirmation for another Session.',
        502,
      );
    }
    const waiting = new Set(['awaiting_confirmation', 'confirming']).has(receipt.state);
    const nestedState = safeString(receipt?.confirmation?.state);
    if (!confirmationId || receipt.confirmation_required !== waiting
        || (nestedState && nestedState !== receipt.state)
        || safeString(receipt.run_id) || safeString(receipt.request_id)
        || safeString(receipt.message_id)) {
      throw new FrontendConnectorError(
        'confirmation_receipt_invalid',
        'HASHI did not return a verifiable delayed-message confirmation.',
        502,
        { outcome_unknown: true, idempotency_key: normalizedIdempotencyKey,
          session_id: resolvedSessionId },
      );
    }
    return {
      ...receipt,
      session_id: resolvedSessionId,
      source_message_id: normalizedSourceMessageId,
      confirmation: { ...receipt.confirmation, confirmation_id: confirmationId },
    };
  }
  if (receipt.session_id !== resolvedSessionId
      || !safeString(receipt.run_id) || !safeString(receipt.request_id) || !safeString(receipt.message_id)
      || !new Set(['queued','running','awaiting_approval','completed','failed','stopped','interrupted','timed_out']).has(receipt.state)
      || (Number.isSafeInteger(resolvedContextGeneration) && Number.isSafeInteger(receipt.context_generation)
        && receipt.context_generation !== resolvedContextGeneration)) {
    throw new FrontendConnectorError('run_admission_unconfirmed',
      'HASHI did not return a verifiable acceptance receipt. Check this message before retrying.',502,
      { outcome_unknown:true, idempotency_key:normalizedIdempotencyKey, session_id:resolvedSessionId });
  }
  return receipt;
  } catch (error) {
    const rejected = error?.details?.accepted === false && error?.details?.state === 'rejected';
    if ((!admissionAttempted || rejected) && stagedIds.length
        && capabilities?.frontend_connector?.unbound_attachment_discard === true) {
      try {
        await jsonBridgeRequest(cleanupBridgeRequest,
          `/api/v1/sessions/${encodeURIComponent(resolvedSessionId)}/attachments/discard`,
          { method:'POST', body:{ attachment_ids:stagedIds }, signal:AbortSignal.timeout(5000) },
          'attachment_cleanup_deferred');
        error.details = { ...error.details, attachment_cleanup:'completed' };
      } catch {
        // The original failure remains authoritative. Finite retention handles
        // cleanup when this frozen route or its identity cannot be confirmed.
        error.details = { ...error.details, attachment_cleanup:'deferred' };
      }
    }
    throw error;
  }
}
