// Short control requests recover an accepted PAO task; they never replay generation.
import { createHash, randomUUID } from 'node:crypto';
const ACTIVE = new Set(['queued', 'running', 'retry_wait', 'cancelling']);
const wait = (ms, signal) => new Promise((resolve, reject) => {
  const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve(); };
  const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(signal.reason); };
  const timer = setTimeout(done, ms);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
});
export function taskIdentity(id, phase) {
  return 'speech-' + createHash('sha256').update(JSON.stringify([id,phase])).digest('hex');
}
export async function runSpeechTask(body, phase, post, { signal, attempts = new Map(), retryFailed = false } = {}) {
  const key = taskIdentity(body.request_id, phase);
  let entry = attempts.get(key);
  if (entry?.state === 'completed') return entry.result;
  if (!entry || (retryFailed && entry.state === 'failed')) {
    entry = {request_id: entry ? taskIdentity(key, randomUUID()) : key,
      retry_of: entry?.request_id, state: 'new'};
    attempts.set(key, entry);
  }
  const request_id = entry.request_id;
  const control = operation => ({ agent: body.agent, request_id, operation });
  const start = { ...body, request_id, operation: 'start_' + phase,
    ...(entry.retry_of ? {retry_of: entry.retry_of} : {}) };
  let accepted = entry.state !== 'new', value, failures = 0;
  entry.state = 'uncertain';
  let end = Date.now() + 300_000; // Absolute protective ceiling; accepted task advertises its own estimate.
  async function read(operation, payload) {
    const response = await post('/api/tui/speech', payload || control(operation));
    const result = await response.json();
    if (!response.ok || result?.ok !== true) {
      const error = Object.assign(new Error(result?.error || result?.code || 'speech_task_control_failed'),
        { code: result?.code || 'speech_task_control_failed', status: response.status });
      throw error;
    }
    return result;
  }
  try {
    for (;;) {
      signal?.throwIfAborted();
      if (Date.now() >= end) throw Object.assign(new Error('Speech task deadline exhausted; its result is not known.'),
        { code: 'speech_outcome_unknown', status: 504 });
      try {
        value = await read(accepted ? 'status' : 'start', accepted ? undefined : start);
        accepted = true;
        failures = 0;
      } catch (error) {
        if (signal?.aborted) throw error;
        // Recover by identity after an ambiguous start response, never by a fresh ID.
        if (error.code === 'speech_task_not_found') {
          accepted = false;
        } else if (['speech_request_conflict','speech_split_required','speech_voice_changed'].includes(error.code)) {
          throw error;
        } else if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
          throw error;
        } else {
          accepted = true;
        }
        failures += 1;
        if (failures >= 8) throw Object.assign(new Error('Speech task status could not be recovered.'),
          { code: 'speech_outcome_unknown', status: 503 });
        await wait(Math.min(2000, failures * 250), signal);
        continue;
      }
      if (Number.isFinite(value.budget?.total_seconds)) {
        // The deadline can only shrink; polling cannot extend generation indefinitely.
        end = Math.min(end, Date.now() + (Number.isFinite(value.remaining_seconds) ? value.remaining_seconds : value.budget.total_seconds) * 1000);
      }
      if (value.state === 'completed') {
        entry.state = 'completed';
        entry.result = { ...value.result, request_id: body.request_id };
        return entry.result;
      }
      if (!ACTIVE.has(value.state)) {
        entry.state = value.state;
        throw Object.assign(new Error(value.error_code || 'Speech task ended without audio.'),
          { taskState: value.state, code: value.error_code || 'speech_' + value.state, status: value.state === 'cancelled' ? 409 : 503 });
      }
      await wait(350, signal);
    }
  } finally {
    if (signal?.aborted) {
      // Cancellation must use an independent signal; the original signal is already aborted.
      await post('/api/tui/speech', control('cancel'), { cancellation: true }).catch(() => {});
    }
  }
}
