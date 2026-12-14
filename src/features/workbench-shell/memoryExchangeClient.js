import { fingerprintText } from '../../../shared/chat_draft_contract.js';

export const PCM_EXPORT_FILENAME = 'hashi-pcm-export.json';
export const PCM_UPLOAD_MAX_BYTES = 16 * 1024 * 1024;
export const DEFAULT_PCM_SCOPE = ['memory', 'memory_plus'];
export const PCM_PREVIEW_ACTIONS = ['add', 'duplicate', 'conflict', 'blocked'];

function failure(code, status) {
  return Object.assign(new Error(code), { code, status });
}

export async function readPcmFile(file) {
  if (file.size > PCM_UPLOAD_MAX_BYTES) throw failure('pcm_too_large', 413);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ filename: file.name, data_base64: String(reader.result).split(',')[1] });
    reader.onerror = () => reject(failure('file_read_failed'));
    reader.readAsDataURL(file);
  });
}

export function pcmExportText(document) {
  if (typeof document.text === 'string') return document.text;
  // Display and copy the backend's redacted text in its original order.
  return document.messages.map(({ content }) => Array.isArray(content)
    ? content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n')
    : typeof content === 'string' ? content : '').filter(Boolean).join('\n\n');
}

export function pcmConfirmation(plan, input) {
  return { ...input, expected_revision: plan.revision, plan_token: plan.plan_token };
}

const count = value => Number.isSafeInteger(value) && value >= 0;

export async function requestPcmExchange(target, operation, { include, body, signal } = {}) {
  const isExport = operation === 'export';
  const query = new URLSearchParams({ download: '1' });
  for (const entry of include || []) query.append('include', entry);
  const response = await fetch('/api/agents/' + encodeURIComponent(target.agentId) + '/pcm/exchange/' + operation
    + (isExport ? '?' + query : ''), {
    method: isExport ? 'GET' : 'POST',
    headers: {
      Accept: 'application/json',
      'X-Workbench-Connection-Id': target.connectionId,
      'X-Workbench-Connection-Scope': fingerprintText(target.connectionScope.trim()),
      ...(isExport ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(isExport ? {} : { body: JSON.stringify(body) }),
    signal,
    cache: 'no-store',
  });
  const blob = isExport && response.ok ? await response.blob() : null;
  let result;
  try { result = blob ? JSON.parse(await blob.text()) : await response.json(); } catch { result = null; }
  if (!response.ok || result?.ok === false) {
    throw failure(result?.error_code || 'pcm_unavailable', response.status);
  }
  if (isExport) {
    if (result?.format !== 'hashi.pcm.openai-compatible' || !Array.isArray(result.messages)) {
      throw failure('invalid_response');
    }
    return { blob, document: result, text: pcmExportText(result) };
  }
  if (result?.ok !== true) throw failure('invalid_response');
  if (operation === 'preview') {
    if (result.target !== target.agentId || !result.revision || typeof result.revision !== 'string'
        || !result.plan_token || typeof result.plan_token !== 'string'
        || !PCM_PREVIEW_ACTIONS.every(action => count(result.counts?.[action]))
        || !Array.isArray(result.items) || !Array.isArray(result.additions)) {
      throw failure('invalid_response');
    }
  } else if (!count(result.applied) || !count(result.duplicates) || !count(result.blocked)) {
    throw failure('invalid_response');
  }
  return result;
}
