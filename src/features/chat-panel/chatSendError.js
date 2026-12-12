import { operationFailureDetails } from '../../../shared/operation_failure_contract.js';

const ATTACHMENT_REJECTION_CODES = new Set([
  'attachment_bytes_invalid', 'attachment_too_large', 'attachments_too_large', 'too_many_attachments',
  'attachment_upload_too_large',
]);

function attachmentRejectionDetails(value, code, status) {
  if (!ATTACHMENT_REJECTION_CODES.has(code) || value?.accepted !== false) return null;
  if (code === 'attachment_bytes_invalid') return Number(status) === 400 ? { accepted: false } : null;
  if (code === 'attachment_upload_too_large') return Number(status) === 413
    && Number.isSafeInteger(value.maximum) && value.maximum > 0 ? { accepted: false, maximum: value.maximum } : null;
  if (Number(status) !== 413 || !Number.isSafeInteger(value.actual) || !Number.isSafeInteger(value.maximum)
      || value.maximum < 1 || value.actual <= value.maximum) return null;
  return { accepted: false, actual: value.actual, maximum: value.maximum };
}

const TRANSFER_REJECTION_CODES = new Set([
  'session_transfer_outcome_unknown',
  'session_transferred',
]);

const VERSION_COMPATIBILITY_CODES = new Set([
  'frontend_message_protocol_incompatible',
  'message_freshness_unsupported',
  'session_run_unsupported',
]);

const COMMAND_ERROR_CODES = new Set([
  'command_not_found',
  'command_menu_forbidden',
  'command_submission_invalid',
  'command_outcome_unknown',
  'command_failed',
]);

const COMMAND_OUTCOME_UNKNOWN_CODES = new Set([
  'command_menu_outcome_unknown',
  'command_menu_response_invalid',
  // The gateway answered, but with a receipt this Workbench cannot read. The
  // command was forwarded, so it may already have run: the honest report is
  // "result unconfirmed", never "not run".
  'command_menu_upgrade_required',
]);

const COMMAND_SUBMISSION_INVALID_CODES = new Set([
  'command_menu_binding_missing',
  'command_menu_command_invalid',
  'command_menu_operation_invalid',
  'command_menu_request_invalid',
  'command_menu_request_too_large',
  'command_menu_version_unsupported',
]);

// A refused command widens to `command_failed` before it reaches the UI, but
// the reason survives in `reasonCode`. These answers prove the command never
// reached the instance, so the line stays retryable.
const COMMAND_REFUSAL_REASON_CODES = new Set([
  'command_admin_auth_required',
  'command_remote_auth_required',
  'command_admin_token_transport_refused',
  'command_menu_auth_rejected',
]);

// Workbench's own pre-dispatch refusals: nothing left for the instance.
// `command_menu_connection_changed` is absent because it is also raised after
// an answered send, and `command_menu_upgrade_required` because the gateway
// did answer — only its receipt was unreadable.
const PRE_SEND_REFUSAL_REASON_CODES = new Set([
  'command_menu_remote_required',
  'command_panel_scope_invalid',
  'command_admin_token_store_unreadable',
  'chat_session_changed',
  'sys_prompt_too_large',
]);

const SYS_ERROR_CODES = new Set([
  'sys_action_invalid',
  'sys_confirmation_required',
  'sys_persistence_failed',
  'sys_prompt_invalid',
  'sys_prompt_required',
  'sys_prompt_too_large',
  'sys_slot_changed',
  'sys_slot_empty',
  'sys_slot_invalid',
  'sys_slot_occupied',
]);

function safeString(value, maxLength = 512) {
  return typeof value === 'string' && value.trim()
    ? value.trim().slice(0, maxLength)
    : null;
}

function safeCommandLine(value) {
  const line = safeString(value, 1024);
  return line ? line.replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/ {2,}/gu, ' ') : null;
}

function commandLineParts(value) {
  const line = safeCommandLine(value);
  const match = line && /^\/([A-Za-z0-9_-]{1,64})(?=\s|$)/u.exec(line);
  if (!match) return { line, name: null, command: null, suffix: '' };
  return {
    line,
    name: match[1].toLowerCase(),
    command: `/${match[1]}`,
    suffix: line.slice(match[0].length),
  };
}

function catalogueRecords(commands) {
  if (!Array.isArray(commands)) return null;
  const records = [];
  const names = new Set();
  for (const item of commands) {
    const value = typeof item === 'string' ? item : item?.name;
    const name = safeString(value, 64)?.toLowerCase();
    if (!name || !/^[a-z0-9_-]{1,64}$/u.test(name) || names.has(name)) continue;
    names.add(name);
    records.push({ name, enabled: typeof item === 'string' || item?.enabled !== false });
  }
  return records;
}

function commandEditDistance(left, right) {
  const rows = Array.from({ length: left.length + 1 }, (_, index) => {
    const row = new Array(right.length + 1).fill(0);
    row[0] = index;
    return row;
  });
  for (let column = 0; column <= right.length; column += 1) rows[0][column] = column;
  for (let row = 1; row <= left.length; row += 1) {
    for (let column = 1; column <= right.length; column += 1) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1;
      rows[row][column] = Math.min(
        rows[row - 1][column] + 1,
        rows[row][column - 1] + 1,
        rows[row - 1][column - 1] + cost,
      );
      if (row > 1 && column > 1
          && left[row - 1] === right[column - 2]
          && left[row - 2] === right[column - 1]) {
        rows[row][column] = Math.min(rows[row][column], rows[row - 2][column - 2] + cost);
      }
    }
  }
  return rows[left.length][right.length];
}

function nearestCommand(name, records) {
  if (!name || !records?.length) return null;
  const threshold = name.length <= 4 ? 1 : name.length <= 8 ? 2 : 3;
  const ranked = records
    .filter(record => record.enabled && record.name !== name)
    .map(record => ({ name: record.name, distance: commandEditDistance(name, record.name) }))
    .sort((left, right) => left.distance - right.distance
      || Math.abs(left.name.length - name.length) - Math.abs(right.name.length - name.length)
      || left.name.localeCompare(right.name));
  return ranked[0]?.distance <= threshold ? ranked[0].name : null;
}

export function commandSendErrorFromFailure(
  code, status, commandLine, commands = null, payload = null,
) {
  const rawCode = safeString(code) || 'command_failed';
  const parts = commandLineParts(commandLine);
  const records = catalogueRecords(commands);
  const known = records?.some(record => record.name === parts.name) === true;
  let presentationCode = rawCode;
  if (rawCode === 'command_menu_forbidden' && records && parts.name && !known) {
    presentationCode = 'command_not_found';
  } else if (rawCode === 'command_not_found') {
    presentationCode = 'command_not_found';
  } else if (rawCode === 'command_menu_forbidden') {
    presentationCode = 'command_menu_forbidden';
  } else if (COMMAND_OUTCOME_UNKNOWN_CODES.has(rawCode)) {
    presentationCode = 'command_outcome_unknown';
  } else if (COMMAND_SUBMISSION_INVALID_CODES.has(rawCode)) {
    presentationCode = 'command_submission_invalid';
  } else {
    presentationCode = 'command_failed';
  }
  const suggestedName = presentationCode === 'command_not_found'
    ? nearestCommand(parts.name, records)
    : null;
  const publicMessage = SYS_ERROR_CODES.has(rawCode)
    ? safeString(
      payload?.error_message
      || payload?.result?.error_message
      || payload?.result?.result?.error_message,
      2048,
    )
    : null;
  return new ChatSendError(presentationCode, Number(status) || 0, {
    code: presentationCode,
    reasonCode: rawCode,
    command: parts.command,
    suggestedCommand: suggestedName ? `/${suggestedName}${parts.suffix}` : null,
    publicMessage,
  });
}

function safeTransferMetadata(payload = {}) {
  const redirect = payload.redirect && typeof payload.redirect === 'object'
    ? payload.redirect
    : null;
  const canonicalResult = payload.canonical_result && typeof payload.canonical_result === 'object'
    ? payload.canonical_result
    : null;
  const code = safeString(payload.error_code || payload.code) || 'send_failed';
  return {
    code,
    accepted: typeof payload.accepted === 'boolean' || payload.accepted === null
      ? payload.accepted
      : null,
    transferId: safeString(payload.transfer_id || redirect?.transfer_id),
    targetAgent: safeString(payload.target_agent || redirect?.target_agent),
    targetInstance: safeString(payload.target_instance || redirect?.target_instance),
    sessionId: safeString(payload.session_id),
    requestId: safeString(payload.request_id),
    runId: safeString(payload.run_id),
    redirect: code === 'session_transferred' && redirect ? {
      transferId: safeString(redirect.transfer_id),
      targetAgent: safeString(redirect.target_agent),
      targetInstance: safeString(redirect.target_instance),
    } : null,
    canonicalResult: canonicalResult ? {
      eventId: safeString(canonicalResult.event_id),
      messageId: safeString(canonicalResult.message_id),
      messageEventId: safeString(canonicalResult.message_event_id),
    } : null,
  };
}

export class ChatSendError extends Error {
  constructor(code, status, details = {}) {
    super(code);
    this.name = 'ChatSendError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function chatSendErrorFromResponseBody(body, status) {
  let payload = null;
  try {
    payload = body ? JSON.parse(body) : null;
  } catch {}
  const code = safeString(payload?.error_code || payload?.code);
  if (code === 'agent_no_internet' && Number(status) === 503) {
    return new ChatSendError(code, 503, { code });
  }
  const attachmentRejection = attachmentRejectionDetails(payload, code, status);
  if (attachmentRejection) return new ChatSendError(code, Number(status), attachmentRejection);
  const failureDetail = operationFailureDetails(payload);
  if (/^[a-z][a-z0-9_]{0,100}$/u.test(code || '') && failureDetail.message
      && Number(status) >= 400 && Number(status) < 600) {
    return new ChatSendError(code, Number(status), { failureDetail });
  }
  if (code === 'chat_admission_unconfirmed' && Number(status) >= 400 && Number(status) < 600
      && payload?.accepted === null && payload?.retry_safe === false) {
    return new ChatSendError(code, Number(status), {
      diagnosticRef: safeString(payload.diagnostic_ref, 48),
      publicMessage: safeString(payload.error || payload.message, 2048),
    });
  }
  if (Number(status) === 409 && code && VERSION_COMPATIBILITY_CODES.has(code)) {
    return new ChatSendError(code, Number(status) || 0, { code });
  }
  if (Number(status) === 409
      && payload?.accepted === false
      && code
      && TRANSFER_REJECTION_CODES.has(code)) {
    return new ChatSendError(code, Number(status) || 0, safeTransferMetadata(payload));
  }
  return new Error(body || `HTTP ${status}`);
}

export function chatSendErrorSnapshot(error) {
  const code = safeString(error?.code || error?.details?.code);
  if (!code) return null;
  const source = error?.details && typeof error.details === 'object'
    ? error.details
    : error;
  const status = Number(error?.status || source.status) || 0;
  if (code === 'agent_no_internet') {
    return { code, status: status || 503 };
  }
  const attachmentRejection = attachmentRejectionDetails(source, code, status);
  if (attachmentRejection) return { code, status, ...attachmentRejection };
  const failureDetail = operationFailureDetails(source.failureDetail);
  if (/^[a-z][a-z0-9_]{0,100}$/u.test(code) && failureDetail.message && status >= 400 && status < 600) {
    return { code, status, failureDetail };
  }
  if (code === 'chat_admission_unconfirmed' && status >= 400 && status < 600) {
    const reference = safeString(source.diagnosticRef, 48);
    const message = safeString(source.publicMessage, 2048);
    const diagnosticRef = /^fcerr_[a-f0-9]{24}$/u.test(reference || '') ? reference : null;
    return { code, status, diagnosticRef,
      publicMessage: diagnosticRef && message?.includes(diagnosticRef)
        && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(message) ? message : null };
  }
  if (VERSION_COMPATIBILITY_CODES.has(code)) {
    return status === 409 ? { code, status } : null;
  }
  if (COMMAND_ERROR_CODES.has(code)) {
    if (status < 400 || status >= 600) return null;
    return {
      code,
      status,
      command: safeString(source.command, 80),
      suggestedCommand: safeCommandLine(source.suggestedCommand),
      reasonCode: safeString(source.reasonCode, 100),
      publicMessage: safeString(source.publicMessage, 2048),
    };
  }
  if (!TRANSFER_REJECTION_CODES.has(code)) return null;
  if (status !== 409 || source.accepted !== false) return null;
  const details = safeTransferMetadata({
    ...source,
    error_code: code,
    transfer_id: source.transferId || source.transfer_id,
    target_agent: source.targetAgent || source.target_agent,
    target_instance: source.targetInstance || source.target_instance,
    session_id: source.sessionId || source.session_id,
    request_id: source.requestId || source.request_id,
    run_id: source.runId || source.run_id,
    canonical_result: source.canonicalResult && {
      event_id: source.canonicalResult.eventId,
      message_id: source.canonicalResult.messageId,
      message_event_id: source.canonicalResult.messageEventId,
    },
    redirect: source.redirect && {
      transfer_id: source.redirect.transferId || source.redirect.transfer_id,
      target_agent: source.redirect.targetAgent || source.redirect.target_agent,
      target_instance: source.redirect.targetInstance || source.redirect.target_instance,
    },
  });
  return {
    ...details,
    status,
  };
}

function fillTemplate(template, replacements) {
  return Object.entries(replacements).reduce(
    (text, [key, value]) => text.replaceAll(`{${key}}`, value || ''),
    template,
  );
}

export function transferSendErrorText(error, ui = {}) {
  const details = chatSendErrorSnapshot(error);
  if (!details || !TRANSFER_REJECTION_CODES.has(details.code)) return null;
  if (details.code === 'session_transfer_outcome_unknown') {
    const template = ui.sendRejectedTransferUnknown
      || 'This message was not accepted in the source Session because transfer {transferId} has an unknown outcome. Verify that transfer before continuing; do not resend this message yet.';
    return fillTemplate(template, { transferId: details.transferId || '—' });
  }
  const target = [details.targetAgent, details.targetInstance].filter(Boolean).join(' · ') || 'the transfer target';
  const template = ui.sendRejectedSessionTransferred
    || 'This message was not accepted here because the Session moved to {target}. Continue there instead.';
  return fillTemplate(template, { target });
}

export function compatibilitySendErrorText(error, ui = {}) {
  const details = chatSendErrorSnapshot(error);
  if (!details || !VERSION_COMPATIBILITY_CODES.has(details.code)) return null;
  if (details.code === 'frontend_message_protocol_incompatible') {
    return ui.sendRejectedWorkbenchVersionIncompatible
      || 'The message was not sent because this Workbench is using an older message protocol. Reload Workbench to finish updating, then try again. Your draft was kept.';
  }
  return ui.sendRejectedVersionIncompatible
    || 'The connection is working, but this HASHI version is not compatible with the current Workbench, so the message was not sent. Update and restart HASHI before sending again.';
}

export function noInternetSendErrorText(error, ui = {}) {
  const details = chatSendErrorSnapshot(error);
  if (details?.code !== 'agent_no_internet') return null;
  return ui.sendFailedNoInternet
    || 'No internet connection. This agent requires internet access. Switch to a local model (Ollama / HLI) or reconnect to the internet.';
}

export function admissionSendErrorText(error, ui = {}) {
  const details = chatSendErrorSnapshot(error);
  if (details && ATTACHMENT_REJECTION_CODES.has(details.code)) {
    const key = { attachment_bytes_invalid: 'sendRejectedAttachmentBytes',
      attachment_too_large: 'sendRejectedAttachmentLimit', attachments_too_large: 'sendRejectedAttachmentsLimit',
      too_many_attachments: 'sendRejectedAttachmentCount', attachment_upload_too_large: 'sendRejectedUploadLimit' }[details.code];
    const fallback = {
          "sendRejectedAttachmentBytes": "Not sent: attachment bytes are missing or changed. Select the file again.",
          "sendRejectedAttachmentLimit": "Not sent: attachment is {actual} bytes; the file limit is {maximum} bytes.",
          "sendRejectedAttachmentsLimit": "Not sent: attachments total {actual} bytes; the message limit is {maximum} bytes.",
          "sendRejectedAttachmentCount": "Not sent: {actual} attachments selected; at most {maximum} are allowed.",
          "sendRejectedUploadLimit": "Not sent: the file exceeds this upload entry's {maximum} byte limit."
    };
    return fillTemplate(ui[key] || fallback[key], { actual: String(details.actual ?? ''), maximum: String(details.maximum ?? '') });
  }
  if (details?.code !== 'chat_admission_unconfirmed') return null;
  return details.publicMessage || ui.sendFailedGeneric
    || 'The send result could not be confirmed. Check the conversation before deciding whether to retry.';
}

// A dispatched command whose receipt was lost may already have run: putting the
// line back invites a second /hashideploy or /pcreboot. It returns to the
// composer only when the failure proves the command never left.
export function commandDraftRestore(error, commandDispatched) {
  if (!commandDispatched) return true;
  const details = chatSendErrorSnapshot(error);
  if (details?.code === 'command_not_found' || details?.code === 'command_menu_forbidden'
      || details?.code === 'command_submission_invalid') return true;
  // An explicit unknown outcome outranks any refusal code carried beside it: the
  // send already answers "we cannot tell", so no reason may reopen the composer
  // on a line that may have run.
  if (details?.code === 'command_outcome_unknown') return false;
  const reason = details?.reasonCode || safeString(error?.reasonCode, 100)
    || safeString(error?.code, 100);
  return PRE_SEND_REFUSAL_REASON_CODES.has(reason)
    || COMMAND_REFUSAL_REASON_CODES.has(reason);
}

function preSendRefusalCode(error, details) {
  const candidates = [
    details?.reasonCode,
    error?.reasonCode,
    error?.code,
    typeof error === 'string' ? error : null,
    error?.message,
  ];
  for (const value of candidates) {
    const code = safeString(value, 100);
    if (code && PRE_SEND_REFUSAL_REASON_CODES.has(code)) return code;
  }
  return null;
}

export function commandSendErrorText(error, ui = {}) {
  const details = chatSendErrorSnapshot(error);
  // A refusal that carries its own wording keeps it. The over-long sys body is
  // the case that matters: "Workbench could not submit it" would hide the
  // maximum length the operator has to shorten the prompt to.
  if (details && COMMAND_ERROR_CODES.has(details.code)
      && details.publicMessage && SYS_ERROR_CODES.has(details.reasonCode)) {
    return details.publicMessage;
  }
  // Workbench refused these itself before dispatch, so the honest wording is
  // "not run: Workbench could not submit it" — never the unknown-outcome line,
  // which would tell the operator to go looking for a command that never left.
  if (preSendRefusalCode(error, details)) {
    return ui.sendRejectedCommandInvalid
      || 'The command was not run because Workbench could not submit it. Reload Workbench and try again.';
  }
  if (!details || !COMMAND_ERROR_CODES.has(details.code)) return null;
  const command = details.command || (ui.sendRejectedCommandFallback || 'this command');
  if (details.code === 'command_not_found') {
    const template = details.suggestedCommand
      ? (ui.sendRejectedCommandNotFoundSuggestion
        || 'Not run: there is no {command} command. Did you mean {suggestion}?')
      : (ui.sendRejectedCommandNotFound
        || 'Not run: there is no {command} command. Choose an available command from the command menu.');
    return fillTemplate(template, {
      command,
      suggestion: details.suggestedCommand,
    });
  }
  if (details.code === 'command_menu_forbidden') {
    const template = ui.sendRejectedCommandForbidden
      || 'Not run: HASHI denied {command}. Check the authorized user and command permissions.';
    return fillTemplate(template, { command });
  }
  // Name the command and say what actually happened: a gateway timeout or a
  // dropped socket, not a verdict on the command. "Check the current state" sent
  // operators hunting for a state they cannot see, while the chat was already
  // showing the agent's progress.
  if (details.code === 'command_outcome_unknown') {
    const template = ui.sendRejectedCommandOutcomeUnknown
      || '{command} did not answer in time, or the connection dropped. The command may still be '
        + 'running in the background — watch the chat for progress and do not send it again.';
    return fillTemplate(template, { command });
  }
  if (details.code === 'command_submission_invalid') {
    return ui.sendRejectedCommandInvalid
      || 'The command was not run because Workbench could not submit it. Reload Workbench and try again.';
  }
  // A refused command widens to `command_failed` on the way here, but the
  // reason survives in `reasonCode`; saying "check the arguments" would send
  // the operator to the wrong fix when it was actually a credential refusal.
  if (COMMAND_REFUSAL_REASON_CODES.has(details.reasonCode)) {
    const template = ui.sendRejectedCommandForbidden
      || 'Not run: HASHI denied {command}. Check the authorized user and command permissions.';
    return fillTemplate(template, { command });
  }
  return ui.sendRejectedCommandFailed
    || 'The command was not run. Check the command and its arguments, then try again.';
}
