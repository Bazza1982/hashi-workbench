import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Daily auto-update window: settings transport plus the small pure policies the
 * panel needs (HH:MM <-> HHMM conversion and the presentation of the last
 * automatic attempt). The window itself is validated and enforced by the
 * server; this module never decides that an update should run.
 */

/**
 * A typed value -> 'HHMM' (the config shape). Both forms a person can actually
 * produce are accepted: 'HH:MM' when the keyboard offers a colon, and 'HHMM'
 * when the numeric keypad (`inputMode="numeric"`) does not. Anything else is ''
 * and the server is never asked to guess.
 */
export function hhmmFromTimeInput(value) {
  const raw = String(value ?? '').trim();
  const match = /^(?:(\d{1,2}):(\d{2})|(\d{2})(\d{2}))$/u.exec(raw);
  if (!match) return '';
  const hours = Number(match[1] ?? match[3]);
  const minutes = Number(match[2] ?? match[4]);
  if (!Number.isInteger(hours) || hours > 23 || minutes > 59) return '';
  return `${String(hours).padStart(2, '0')}${String(minutes).padStart(2, '0')}`;
}

/** 'HHMM' (the config shape) -> 'HH:MM' for a time input ('' when invalid). */
export function timeInputFromHhmm(value) {
  const raw = String(value ?? '').trim();
  if (!/^([01]\d|2[0-3])[0-5]\d$/u.test(raw)) return '';
  return `${raw.slice(0, 2)}:${raw.slice(2)}`;
}

/** 'HHMM' split into the two display halves ('' when invalid). */
export function describeAutoWindowWindow(start, end) {
  const startText = timeInputFromHhmm(start);
  const endText = timeInputFromHhmm(end);
  if (!startText || !endText) return '';
  return `${startText} - ${endText}`;
}

/**
 * One presentation for "what did the automatic upgrade last do".
 *
 * The automatic path reports its own attempt (up to date / failed / no token)
 * and, once it has started, the persisted self-update record decides whether
 * that attempt actually succeeded. A started attempt whose record is missing is
 * never presented as success.
 */
export function autoUpdateResultView(payload) {
  const last = payload?.last || null;
  if (!last) return { key: 'autoUpdateResultNever', tone: 'muted', at: '', detail: '' };
  const at = String(last.finishedAt || last.at || '');
  const result = String(last.result || '');
  const detail = String(last.detail || '');
  if (result === 'up_to_date') return { key: 'autoUpdateResultUpToDate', tone: 'ok', at, detail };
  if (result === 'token_missing') return { key: 'autoUpdateResultTokenMissing', tone: 'warn', at, detail };
  if (result === 'failed') return { key: 'autoUpdateResultFailed', tone: 'error', at, detail };
  // The window closed (or was switched off) before this attempt could commit:
  // nothing was pulled and nothing restarted, so it is "not run", not a
  // failure of an update.
  if (result === 'not_run') return { key: 'autoUpdateResultNotRun', tone: 'muted', at, detail };
  // Terminal states the server recorded for THIS automatic attempt.
  if (result === 'succeeded') return { key: 'autoUpdateResultSuccess', tone: 'ok', at, detail };
  if (result === 'cancelled') return { key: 'autoUpdateResultCancelled', tone: 'warn', at, detail };
  if (result === 'rolled_back' || result === 'recovery_required') {
    return { key: 'autoUpdateResultFailed', tone: 'error', at, detail: detail || result };
  }
  if (result === 'running') return { key: 'autoUpdateResultRunning', tone: 'muted', at, detail };
  if (result === 'started') {
    const run = payload?.lastRun || null;
    if (!run) return { key: 'autoUpdateResultStarted', tone: 'muted', at, detail };
    const phase = String(run.phase || '');
    if (phase === 'done' && run.verified === true) {
      return { key: 'autoUpdateResultSuccess', tone: 'ok', at: String(run.completedAt || at), detail: String(run.to || '') };
    }
    if (phase === 'failed' || phase === 'rolled_back' || phase === 'recovery_required') {
      return {
        key: 'autoUpdateResultFailed',
        tone: 'error',
        at: String(run.failedAt || run.rolledBackAt || at),
        detail: String(run.error || run.step || phase),
      };
    }
    return { key: 'autoUpdateResultRunning', tone: 'muted', at, detail };
  }
  return { key: 'autoUpdateResultNever', tone: 'muted', at, detail };
}

async function readJson(response) {
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  if (!response.ok || body?.ok === false) {
    const error = new Error(body?.error_code || `auto_update_${response.status}`);
    error.code = body?.error_code || `auto_update_${response.status}`;
    throw error;
  }
  return body || {};
}

export async function fetchAutoUpdateWindow({ fetchImpl = globalThis.fetch, signal } = {}) {
  const response = await fetchImpl('/api/self-update/auto', {
    cache: 'no-store',
    headers: { Accept: 'application/json' },
    signal,
  });
  return readJson(response);
}

export async function saveAutoUpdateWindow({ enabled, start, end }, {
  fetchImpl = globalThis.fetch, signal,
} = {}) {
  const response = await fetchImpl('/api/self-update/auto', {
    method: 'PUT',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ enabled, start, end }),
    signal,
  });
  return readJson(response);
}

const EMPTY = {
  enabled: false,
  start: '',
  end: '',
  invalid: false,
  unusable_reason: '',
  in_window: false,
  running: false,
  token_available: false,
  last: null,
  lastRun: null,
};

export function useAutoUpdateWindow({ enabled = true } = {}) {
  const [settings, setSettings] = useState({ ...EMPTY, loading: true, saving: false, request_error: '' });
  const mounted = useRef(true);

  useEffect(() => () => { mounted.current = false; }, []);

  const apply = useCallback((payload) => {
    setSettings((current) => ({
      ...current,
      ...EMPTY,
      ...payload,
      loading: false,
      saving: false,
      request_error: '',
    }));
  }, []);

  const refresh = useCallback(async () => {
    try {
      const payload = await fetchAutoUpdateWindow();
      if (mounted.current) apply(payload);
    } catch (error) {
      if (!mounted.current) return;
      setSettings((current) => ({
        ...current, loading: false, saving: false,
        request_error: error?.code || 'auto_update_request_failed',
      }));
    }
  }, [apply]);

  useEffect(() => { if (enabled) void refresh(); }, [enabled, refresh]);

  const save = useCallback(async ({ enabled, start, end }) => {
    setSettings((current) => ({ ...current, saving: true, request_error: '' }));
    try {
      const payload = await saveAutoUpdateWindow({ enabled, start, end });
      if (!mounted.current) return { ok: false };
      apply(payload);
      return { ok: true };
    } catch (error) {
      if (mounted.current) {
        setSettings((current) => ({
          ...current, saving: false, request_error: error?.code || 'auto_update_save_failed',
        }));
      }
      return { ok: false, code: error?.code || 'auto_update_save_failed' };
    }
  }, [apply]);

  return { ...settings, save, refresh };
}
