import { useCallback, useEffect, useRef, useState } from 'react';

import {
  SETTINGS_READ_TIMEOUT_MS, SETTINGS_WRITE_TIMEOUT_MS,
  hasUnknownWriteOutcome, requestSignal, withDeadline,
} from './settingsRequestDeadline.js';

export const EMPTY_SHARED_TOKEN_STATE = {
  configured: false,
  source: 'missing',
  env_locked: false,
  masked: '',
  fingerprint: '',
  updated_at: '',
  write_id: '',
  format_warning: '',
  error_code: '',
};

let writeSequence = 0;

/**
 * Identifier for one write attempt.
 *
 * Deliberately not derived from the credential: `crypto.randomUUID` needs a
 * secure context, and this panel is used from plain-HTTP LAN addresses too. The
 * server echoes it back on every later read, which is what lets the panel prove
 * that its own submission landed.
 */
export function newSharedTokenWriteId() {
  writeSequence += 1;
  return `wb-${Date.now().toString(36)}-${writeSequence.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function readJson(response, { requireBody = false } = {}) {
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  // A 2xx with an unreadable body is a failed read, not "nothing configured".
  // Treating it as empty data would wipe the panel's state and hide the fault.
  if (response.ok && body === null && requireBody) {
    const error = new Error('The Shared Token answer could not be read.');
    error.code = 'shared_token_read_failed';
    throw error;
  }
  if (!response.ok || body?.ok === false) {
    const error = new Error(body?.error || 'The Shared Token request failed.');
    error.code = body?.error_code || 'shared_token_request_failed';
    error.detail = body?.detail || '';
    error.token = body?.token || null;
    throw error;
  }
  return body || {};
}

/** The server never echoes the middle of a credential; the tail is all we get. */
function maskedTail(token) {
  const value = String(token ?? '');
  return value.length >= 4 ? `\u2022\u2022\u2022\u2022${value.slice(-4)}` : '';
}

export async function fetchSharedTokenState({ fetchImpl = globalThis.fetch, signal } = {}) {
  const response = await fetchImpl('/api/hashi/shared-token', {
    cache: 'no-store',
    headers: { Accept: 'application/json' },
    signal,
  });
  return readJson(response, { requireBody: true });
}

export async function saveSharedTokenValue(token, { fetchImpl = globalThis.fetch, signal, writeId = '' } = {}) {
  const response = await fetchImpl('/api/hashi/shared-token', {
    method: 'POST',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(writeId ? { 'X-Write-Id': writeId } : {}),
    },
    body: JSON.stringify({ token }),
    signal,
  });
  return readJson(response);
}

export async function clearSharedTokenValue({ fetchImpl = globalThis.fetch, signal, writeId = '' } = {}) {
  const response = await fetchImpl('/api/hashi/shared-token', {
    method: 'DELETE',
    cache: 'no-store',
    headers: { Accept: 'application/json', ...(writeId ? { 'X-Write-Id': writeId } : {}) },
    signal,
  });
  return readJson(response);
}

/** Same minimum shape the server enforces; kept dependency-free for the browser. */
export function sharedTokenDraftIssue(value) {
  const token = String(value ?? '').trim();
  if (!token) return 'missing';
  if (/[\s\u0000-\u001f\u007f]/u.test(token)) return 'contains_whitespace_or_control';
  if (token.length < 16) return 'too_short';
  if (token.length > 512) return 'too_long';
  return '';
}

export function useSharedTokenSettings({
  readTimeoutMs = SETTINGS_READ_TIMEOUT_MS,
  writeTimeoutMs = SETTINGS_WRITE_TIMEOUT_MS,
} = {}) {
  const [token, setToken] = useState(EMPTY_SHARED_TOKEN_STATE);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [requestError, setRequestError] = useState('');
  const [verification, setVerification] = useState(null);
  const mounted = useRef(true);

  useEffect(() => () => { mounted.current = false; }, []);

  // Every read has a deadline: the panel must leave its busy state even when
  // nothing answers, otherwise a single hung request locks the whole form.
  const read = useCallback(
    () => withDeadline(() => fetchSharedTokenState({ signal: requestSignal(readTimeoutMs) }), readTimeoutMs),
    [readTimeoutMs],
  );

  // The last state the server reported, readable from inside a callback so a
  // write can be compared against what was on screen when it started.
  const stateRef = useRef(EMPTY_SHARED_TOKEN_STATE);

  const applyState = useCallback((body) => {
    const next = { ...EMPTY_SHARED_TOKEN_STATE, ...(body?.token || {}) };
    stateRef.current = next;
    setToken(next);
    setVerification(body?.verification || null);
    return next;
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const body = await read();
      if (!mounted.current) return;
      applyState(body);
      setRequestError('');
    } catch (error) {
      if (!mounted.current) return;
      // A read that fails must say "could not read", not look like a save.
      setRequestError(error?.code || 'shared_token_read_failed');
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [applyState, read]);

  useEffect(() => { void refresh(); }, [refresh]);

  // An unanswered write is not a failed write. Read the value back and report
  // only what that read proves.
  //
  // What it has to prove is that THIS submission landed. Neither the visible
  // tail nor a changed timestamp can do that: an old token ending in the same
  // four characters looks identical, and an instance-side refresh moves the
  // record without any write from here. Each write therefore carries an id that
  // the server stores with the value and echoes back, so a read-back confirms
  // only when it shows the id of this very submission. Anything else stays
  // "unconfirmed": the typed value remains in the box and the panel offers a
  // re-read instead of claiming a save that was never seen.
  const confirmByRead = useCallback(async ({ cleared, submitted, writeId }) => {
    try {
      const body = await read();
      if (!mounted.current) return { ok: false, uncertain: true, confirmed: false };
      const next = applyState(body);
      // Only the write id proves THIS submission landed. The visible tail cannot:
      // an old value ending in the same four characters looks identical, and the
      // record's timestamp can move for reasons unrelated to this write (an
      // instance-side refresh is enough), so neither is proof on its own.
      const landed = writeId !== '' && next.write_id === writeId;
      const expected = maskedTail(submitted);
      const confirmed = cleared
        ? landed && next.source !== 'workbench'
        : landed && next.source === 'workbench' && next.configured === true
          && expected !== '' && next.masked === expected;
      if (confirmed) {
        setRequestError('');
        return {
          ok: true,
          uncertain: true,
          confirmed: true,
          token: next,
          verification: body?.verification || null,
          // Report what applies now, exactly like the answered clear path.
          inherited: next.source === 'inherited' || next.source === 'environment',
          credential_source: next.source,
        };
      }
      setRequestError(cleared ? 'shared_token_clear_unconfirmed' : 'shared_token_save_unconfirmed');
      return { ok: false, uncertain: true, confirmed: false };
    } catch {
      if (!mounted.current) return { ok: false, uncertain: true, confirmed: false };
      setRequestError(cleared ? 'shared_token_clear_unconfirmed' : 'shared_token_save_unconfirmed');
      return { ok: false, uncertain: true, confirmed: false };
    }
  }, [applyState, read]);

  const save = useCallback(async (value) => {
    const writeId = newSharedTokenWriteId();
    setSaving(true);
    setRequestError('');
    try {
      const body = await withDeadline(
        () => saveSharedTokenValue(value, { signal: requestSignal(writeTimeoutMs), writeId }),
        writeTimeoutMs,
      );
      if (!mounted.current) return { ok: false };
      applyState(body);
      return { ok: true, token: body.token || {}, verification: body.verification || null };
    } catch (error) {
      if (!mounted.current) return { ok: false };
      if (hasUnknownWriteOutcome(error)) {
        return confirmByRead({ cleared: false, submitted: String(value ?? ''), writeId });
      }
      setRequestError(error?.code || 'shared_token_save_failed');
      if (error?.token) setToken({ ...EMPTY_SHARED_TOKEN_STATE, ...error.token });
      return { ok: false };
    } finally {
      if (mounted.current) setSaving(false);
    }
  }, [applyState, confirmByRead, writeTimeoutMs]);

  const clear = useCallback(async () => {
    const writeId = newSharedTokenWriteId();
    setClearing(true);
    setRequestError('');
    try {
      const body = await withDeadline(
        () => clearSharedTokenValue({ signal: requestSignal(writeTimeoutMs), writeId }),
        writeTimeoutMs,
      );
      if (!mounted.current) return { ok: false };
      applyState(body);
      return {
        ok: true,
        token: body.token || {},
        verification: body.verification || null,
        inherited: body.inherited === true,
        credential_source: body.credential_source || '',
      };
    } catch (error) {
      if (!mounted.current) return { ok: false };
      if (hasUnknownWriteOutcome(error)) return confirmByRead({ cleared: true, writeId });
      setRequestError(error?.code || 'shared_token_save_failed');
      if (error?.token) setToken({ ...EMPTY_SHARED_TOKEN_STATE, ...error.token });
      return { ok: false };
    } finally {
      if (mounted.current) setClearing(false);
    }
  }, [applyState, confirmByRead, writeTimeoutMs]);

  return { token, loading, saving, clearing, request_error: requestError, verification, save, clear, refresh };
}
