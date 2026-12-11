import { useCallback, useEffect, useRef, useState } from 'react';

import {
  SETTINGS_READ_TIMEOUT_MS, SETTINGS_WRITE_TIMEOUT_MS,
  hasUnknownWriteOutcome, requestSignal, withDeadline,
} from './settingsRequestDeadline.js';

// The instance admin token is a per-connection credential: the same Workbench
// may point at several instances, and each instance has its own admin token.
// The panel therefore edits one connection at a time instead of offering a
// single shared value.

async function readJson(response, { requireBody = false } = {}) {
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  // A 2xx with an unreadable body is a failed read, not "no connections".
  // Reading it as empty data wipes the list and hides the fault.
  if (response.ok && body === null && requireBody) {
    const error = new Error('The connection list could not be read.');
    error.code = 'connection_admin_token_read_failed';
    throw error;
  }
  if (!response.ok || body?.ok === false) {
    const error = new Error(body?.error || 'The admin token request failed.');
    error.code = body?.error_code || 'connection_admin_token_request_failed';
    throw error;
  }
  return body || {};
}

/** Same minimum shape the server enforces; kept dependency-free for the browser. */
export function connectionAdminTokenDraftIssue(value) {
  const token = String(value ?? '').trim();
  if (!token) return 'missing';
  if (/[\s\u0000-\u001f\u007f]/u.test(token)) return 'contains_whitespace_or_control';
  if (token.length < 16) return 'too_short';
  if (token.length > 512) return 'too_long';
  return '';
}

export async function fetchConnectionAdminTokenState({ fetchImpl = globalThis.fetch, signal } = {}) {
  const response = await fetchImpl('/api/hashi/connections', {
    cache: 'no-store',
    headers: { Accept: 'application/json' },
    signal,
  });
  const body = await readJson(response, { requireBody: true });
  return (Array.isArray(body.connections) ? body.connections : []).map((connection) => ({
    id: String(connection?.id || ''),
    display_name: String(connection?.display_name || connection?.id || ''),
    remote_url: String(connection?.remote_url || ''),
    admin_token_configured: connection?.admin_token_configured === true,
    admin_token_stale: connection?.admin_token_stale === true,
    // Injected from the environment without an endpoint: held, never sent.
    admin_token_unbound: connection?.admin_token_unbound === true,
  }));
}

export async function saveConnectionAdminToken(connectionId, token, expectedRemoteUrl, {
  fetchImpl = globalThis.fetch, signal,
} = {}) {
  const response = await fetchImpl(
    `/api/hashi/connections/${encodeURIComponent(connectionId)}/admin-token`,
    {
      method: 'PUT',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ token, expected_remote_url: expectedRemoteUrl }),
      signal,
    },
  );
  return readJson(response);
}

export async function clearConnectionAdminToken(connectionId, {
  fetchImpl = globalThis.fetch, signal,
} = {}) {
  const response = await fetchImpl(
    `/api/hashi/connections/${encodeURIComponent(connectionId)}/admin-token`,
    { method: 'DELETE', cache: 'no-store', headers: { Accept: 'application/json' }, signal },
  );
  return readJson(response);
}

export function useConnectionAdminTokens({
  readTimeoutMs = SETTINGS_READ_TIMEOUT_MS,
  writeTimeoutMs = SETTINGS_WRITE_TIMEOUT_MS,
} = {}) {
  const [connections, setConnections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [requestError, setRequestError] = useState('');
  const mounted = useRef(true);
  // The last list the server reported, readable from inside a write callback so
  // the read-back can be compared with what was on screen when it started.
  const listRef = useRef([]);

  useEffect(() => () => { mounted.current = false; }, []);

  // Same deadline rule as the Shared Token block: a read that never answers
  // ends in "read failed, retry" instead of a permanently busy panel.
  const read = useCallback(
    () => withDeadline(
      () => fetchConnectionAdminTokenState({ signal: requestSignal(readTimeoutMs) }),
      readTimeoutMs,
    ),
    [readTimeoutMs],
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const list = await read();
      if (!mounted.current) return;
      listRef.current = list;
      setConnections(list);
      setRequestError('');
    } catch (error) {
      // Keep whatever list was already read: a failed refresh must not pretend
      // that no connection is configured.
      if (!mounted.current) return;
      setRequestError((current) => current === 'connection_admin_token_endpoint_changed'
        ? current : error?.code || 'connection_admin_token_request_failed');
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [read]);

  useEffect(() => { void refresh(); }, [refresh]);

  // An unanswered write may have landed. Read the list back, never repeat the
  // write, and report only what that read proves.
  //
  // "A token is configured for this connection" is not proof that THIS value
  // landed: replacing an existing token whose write never arrives leaves the old
  // token in place, which satisfies that condition too. The connection list
  // carries no per-value identifier, so a replacement can only be confirmed when
  // the read-back shows the state actually moved (nothing configured before,
  // configured now). Anything else stays unconfirmed: the typed value is kept and
  // the panel offers a re-read instead of claiming a save that was never seen.
  const confirmByRead = useCallback(async (connectionId, { cleared, baseline }) => {
    try {
      const list = await read();
      if (!mounted.current) return { ok: false, uncertain: true, confirmed: false };
      listRef.current = list;
      setConnections(list);
      const row = list.find((connection) => connection.id === connectionId) || null;
      const wasConfigured = baseline?.admin_token_configured === true;
      const configured = row != null && row.admin_token_configured === true;
      const confirmed = cleared
        ? row != null && wasConfigured && !configured
        : row != null && !wasConfigured && configured && row.admin_token_stale !== true;
      if (confirmed) {
        setRequestError('');
        return { ok: true, uncertain: true, confirmed: true };
      }
      setRequestError(cleared
        ? 'connection_admin_token_clear_unconfirmed'
        : 'connection_admin_token_save_unconfirmed');
      return { ok: false, uncertain: true, confirmed: false };
    } catch {
      if (!mounted.current) return { ok: false, uncertain: true, confirmed: false };
      setRequestError(cleared
        ? 'connection_admin_token_clear_unconfirmed'
        : 'connection_admin_token_save_unconfirmed');
      return { ok: false, uncertain: true, confirmed: false };
    }
  }, [read]);

  // A 2xx receipt is proof the write landed, so refreshing the list afterwards
  // is bookkeeping only. If that read fails the save is still saved: letting it
  // fall into the "unknown outcome" path turns a successful write into a false
  // "unconfirmed" and invites the user to retype a token that is already stored.
  // The write receipt already carries the resulting connection state, so the
  // panel shows what actually happened even when the list read afterwards
  // fails. Without this a successful clear kept showing "configured" until some
  // later refresh happened to work.
  const applyWriteReceipt = useCallback((receipt, connectionId) => {
    if (!mounted.current || !receipt || typeof receipt !== 'object') return;
    if (Array.isArray(receipt.connections)) {
      listRef.current = receipt.connections;
      setConnections(receipt.connections);
      return;
    }
    if (typeof receipt.admin_token_configured !== 'boolean') return;
    const next = listRef.current.map((row) => (row.id === connectionId
      ? { ...row, admin_token_configured: receipt.admin_token_configured, admin_token_stale: receipt.admin_token_stale === true }
      : row));
    listRef.current = next;
    setConnections(next);
  }, []);

  const refreshListAfterWrite = useCallback(async () => {
    try {
      const list = await read();
      if (!mounted.current) return;
      listRef.current = list;
      setConnections(list);
      setRequestError('');
    } catch {
      // The write itself has its receipt and the row above already shows it.
      // Only the list read failed, so say that and keep the retry available
      // instead of silently showing a stale row.
      if (!mounted.current) return;
      setRequestError('connection_admin_token_list_stale');
    }
  }, [read]);

  const save = useCallback(async (connectionId, value, expectedRemoteUrl) => {
    const baseline = listRef.current.find((connection) => connection.id === connectionId) || null;
    setSaving(true);
    setRequestError('');
    try {
      const receipt = await withDeadline(
        () => saveConnectionAdminToken(connectionId, value, expectedRemoteUrl, {
          signal: requestSignal(writeTimeoutMs),
        }),
        writeTimeoutMs,
      );
      if (!mounted.current) return { ok: false };
      applyWriteReceipt(receipt, connectionId);
      await refreshListAfterWrite();
      return { ok: true };
    } catch (error) {
      if (!mounted.current) return { ok: false };
      if (hasUnknownWriteOutcome(error)) return confirmByRead(connectionId, { cleared: false, baseline });
      setRequestError(error?.code || 'connection_admin_token_save_failed');
      return { ok: false };
    } finally {
      if (mounted.current) setSaving(false);
    }
  }, [applyWriteReceipt, confirmByRead, refreshListAfterWrite, writeTimeoutMs]);

  const clear = useCallback(async (connectionId) => {
    const baseline = listRef.current.find((connection) => connection.id === connectionId) || null;
    setClearing(true);
    setRequestError('');
    try {
      const receipt = await withDeadline(
        () => clearConnectionAdminToken(connectionId, { signal: requestSignal(writeTimeoutMs) }),
        writeTimeoutMs,
      );
      if (!mounted.current) return { ok: false };
      applyWriteReceipt(receipt, connectionId);
      await refreshListAfterWrite();
      return { ok: true };
    } catch (error) {
      if (!mounted.current) return { ok: false };
      if (hasUnknownWriteOutcome(error)) return confirmByRead(connectionId, { cleared: true, baseline });
      setRequestError(error?.code || 'connection_admin_token_save_failed');
      return { ok: false };
    } finally {
      if (mounted.current) setClearing(false);
    }
  }, [applyWriteReceipt, confirmByRead, refreshListAfterWrite, writeTimeoutMs]);

  return { connections, loading, saving, clearing, request_error: requestError, save, clear, refresh };
}
