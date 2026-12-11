import { useCallback, useEffect, useRef, useState } from 'react';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { HER_PROVIDER_NAME_PATTERN } from './herProviderPolicy.js';

/**
 * Client for the Workbench HERV3 Provider routes.
 *
 * Reads and writes go through the local Workbench proxy, which relays to
 * HASHI. No API key is ever read back: the list payload carries only
 * `secret_configured`.
 *
 * Everything here is bound to one connection: the request headers carry the
 * connection that was current when the call was made, so results that arrive
 * after the operator switched instances are dropped instead of being shown —
 * or worse, applied — against the new one.
 */

const LIST_URL = '/api/admin/her-providers';
const TEST_URL = '/api/admin/her-providers/test';

export function herProviderRequestHeaders(connectionId, connectionScope) {
  const scope = String(connectionScope || '').trim();
  return {
    'Content-Type': 'application/json',
    'X-Workbench-Connection-Id': String(connectionId || '').trim(),
    'X-Workbench-Connection-Scope': scope ? fingerprintText(scope) : '',
  };
}

/**
 * Identity of the instance this panel is writing to. A different id or
 * address is a different authority, so nothing read or typed for the previous
 * one may survive the switch.
 */
export function herProviderConnectionKey(connectionId, connectionScope) {
  return `${String(connectionId || '').trim()}|${fingerprintText(String(connectionScope || '').trim())}`;
}

function failurePayload(payload, fallbackCode) {
  return {
    ok: false,
    error_code: String(payload?.error_code || fallbackCode || 'provider_request_failed'),
    error: typeof payload?.error === 'string' ? payload.error : '',
  };
}

function normalizedName(value) {
  const name = String(value || '').trim().toLowerCase();
  return HER_PROVIDER_NAME_PATTERN.test(name) ? name : '';
}

export function useHerProviderSettings({
  connectionId = '',
  connectionScope = '',
  enabled = true,
  onCatalogueRefresh = null,
} = {}) {
  const [providers, setProviders] = useState([]);
  const [engines, setEngines] = useState([]);
  const [reasoningStyles, setReasoningStyles] = useState([]);
  const [statuses, setStatuses] = useState([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [deleting, setDeleting] = useState('');
  const [requestError, setRequestError] = useState('');
  const [notice, setNotice] = useState('');
  const [testResult, setTestResult] = useState(null);
  const fenceRef = useRef(0);
  // Bumped on every connection change, including a return to an instance the
  // operator was on before: coming back to A is a new visit, not the same
  // authority the earlier request was sent under.
  const connectionEpochRef = useRef(0);
  // Only the newest probe may report: a draft that was closed, replaced or
  // re-pointed at another address cannot claim the answer of an older one.
  const testTokenRef = useRef(0);

  const connectionKey = herProviderConnectionKey(connectionId, connectionScope);
  const catalogueRefreshRef = useRef(onCatalogueRefresh);

  useEffect(() => {
    catalogueRefreshRef.current = onCatalogueRefresh;
  }, [onCatalogueRefresh]);

  useEffect(() => {
    // Switching instances invalidates everything this panel is holding: the
    // list it showed, the answer still in flight, and the message about them.
    // The epoch covers the A -> B -> A round trip, where the connection key
    // looks the same again but nothing in flight belongs to the new visit.
    connectionEpochRef.current += 1;
    fenceRef.current += 1;
    testTokenRef.current += 1;
    setProviders([]);
    setEngines([]);
    setReasoningStyles([]);
    setStatuses([]);
    setTestResult(null);
    setRequestError('');
    setNotice('');
    setLoading(false);
    // A save that belonged to the previous connection must not leave the new
    // one locked: the old call resets its own state only while it is current,
    // so nothing else would ever clear it.
    setSaving(false);
    setTesting(false);
    setDeleting('');
  }, [connectionKey]);

  const headers = herProviderRequestHeaders(connectionId, connectionScope);

  // Freshness is decided by the epoch, not by the connection key: after
  // A -> B -> A the key matches again while every request from the first visit
  // is still finished business for a view that no longer exists.
  const isCurrent = (epoch) => connectionEpochRef.current === epoch;

  // The chat and agent-creation catalogues read the backend list once per
  // connection refresh; saving a Provider must reuse that existing path.
  const refreshCatalogue = useCallback(() => {
    const refreshCatalogueNow = catalogueRefreshRef.current;
    if (typeof refreshCatalogueNow !== 'function') return;
    void Promise.resolve()
      .then(() => refreshCatalogueNow())
      .catch(() => {});
  }, []);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const epoch = connectionEpochRef.current;
    const fence = fenceRef.current + 1;
    fenceRef.current = fence;
    setLoading(true);
    setRequestError('');
    try {
      const response = await fetch(LIST_URL, { method: 'GET', headers, cache: 'no-store' });
      const payload = await response.json().catch(() => ({}));
      if (!isCurrent(epoch) || fenceRef.current !== fence) return;
      if (!response.ok || payload.ok !== true) {
        setRequestError(failurePayload(payload, 'provider_list_failed').error_code);
        return;
      }
      setProviders(Array.isArray(payload.providers) ? payload.providers : []);
      setEngines(Array.isArray(payload.engines) ? payload.engines : []);
      setReasoningStyles(Array.isArray(payload.reasoning_styles) ? payload.reasoning_styles : []);
      setStatuses(Array.isArray(payload.statuses) ? payload.statuses : []);
    } catch (_error) {
      if (isCurrent(epoch) && fenceRef.current === fence) setRequestError('provider_list_failed');
    } finally {
      if (isCurrent(epoch) && fenceRef.current === fence) setLoading(false);
    }
  }, [enabled, connectionId, connectionScope]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);

  const save = useCallback(async (payload, { mode = 'create', target = '' } = {}) => {
    const epoch = connectionEpochRef.current;
    const editing = mode === 'edit';
    // The provider being edited is addressed by URL, never by the body: the
    // edit payload has no name, so it has to be passed separately.
    const targetName = normalizedName(target);
    if (editing && !targetName) return failurePayload(null, 'invalid_provider_name');
    setSaving(true);
    setRequestError('');
    setNotice('');
    try {
      const url = editing ? `${LIST_URL}/${encodeURIComponent(targetName)}` : LIST_URL;
      const body = { ...payload };
      if (editing) delete body.name;
      const response = await fetch(url, {
        method: editing ? 'PATCH' : 'POST',
        headers,
        cache: 'no-store',
        body: JSON.stringify(body),
      });
      const payloadResponse = await response.json().catch(() => ({}));
      if (!isCurrent(epoch)) return { ok: false, error_code: 'connection_changed', stale: true };
      if (!response.ok || payloadResponse.ok !== true) {
        const failed = failurePayload(payloadResponse, 'provider_save_failed');
        setRequestError(failed.error_code);
        return failed;
      }
      setNotice(payloadResponse.requires_worker_restart === true ? 'savedRestart' : 'saved');
      await refresh();
      refreshCatalogue();
      return { ok: true, payload: payloadResponse };
    } catch (_error) {
      if (!isCurrent(epoch)) return { ok: false, error_code: 'connection_changed', stale: true };
      setRequestError('provider_save_failed');
      return failurePayload(null, 'provider_save_failed');
    } finally {
      if (isCurrent(epoch)) setSaving(false);
    }
  }, [connectionId, connectionScope, refresh, refreshCatalogue]); // eslint-disable-line react-hooks/exhaustive-deps

  const test = useCallback(async (form, { mode = 'create', target = '', token = 0 } = {}) => {
    const epoch = connectionEpochRef.current;
    // A probe answer belongs to the draft that started it: `token` identifies
    // that draft, so a later one (or a closed one) cannot be filled with it.
    const requestToken = token === undefined ? 0 : token;
    testTokenRef.current = requestToken;
    const body = {
      engine: String(form?.engine || ''),
      base_url: String(form?.base_url || ''),
      api_key: String(form?.api_key || ''),
    };
    // HASHI looks a Probe up by an *existing* Provider name. Sending the name
    // of a draft that was never saved makes it answer provider_not_found and
    // never touch the endpoint, so a new Provider is probed from its form.
    const provider = mode === 'edit' ? normalizedName(target) : '';
    if (provider) body.name = provider;
    setTesting(true);
    setTestResult(null);
    try {
      const response = await fetch(TEST_URL, {
        method: 'POST',
        headers,
        cache: 'no-store',
        body: JSON.stringify(body),
      });
      const payloadResponse = await response.json().catch(() => ({}));
      const result = response.ok
        ? payloadResponse
        : { ...failurePayload(payloadResponse, 'provider_test_failed'), reachable: false, verified: false, models: [] };
      if (!isCurrent(epoch) || testTokenRef.current !== requestToken) return { ...result, stale: true };
      setTestResult(result);
      return result;
    } catch (_error) {
      const result = { ok: false, error_code: 'provider_test_failed', reachable: false, verified: false, models: [] };
      if (!isCurrent(epoch) || testTokenRef.current !== requestToken) return { ...result, stale: true };
      setTestResult(result);
      return result;
    } finally {
      if (isCurrent(epoch) && testTokenRef.current === requestToken) setTesting(false);
    }
  }, [connectionId, connectionScope]); // eslint-disable-line react-hooks/exhaustive-deps

  const remove = useCallback(async (name) => {
    const epoch = connectionEpochRef.current;
    const id = normalizedName(name);
    if (!id) return { ok: false, error_code: 'invalid_request' };
    setDeleting(id);
    setRequestError('');
    setNotice('');
    try {
      const response = await fetch(`${LIST_URL}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers,
        cache: 'no-store',
      });
      const payloadResponse = await response.json().catch(() => ({}));
      if (!isCurrent(epoch)) return { ok: false, error_code: 'connection_changed', stale: true };
      if (!response.ok || payloadResponse.ok !== true) {
        const failed = failurePayload(payloadResponse, 'provider_delete_failed');
        setRequestError(failed.error_code);
        return failed;
      }
      setNotice('deletedRestart');
      await refresh();
      refreshCatalogue();
      return { ok: true, payload: payloadResponse };
    } catch (_error) {
      if (!isCurrent(epoch)) return { ok: false, error_code: 'connection_changed', stale: true };
      setRequestError('provider_delete_failed');
      return failurePayload(null, 'provider_delete_failed');
    } finally {
      if (isCurrent(epoch)) setDeleting('');
    }
  }, [connectionId, connectionScope, refresh, refreshCatalogue]); // eslint-disable-line react-hooks/exhaustive-deps

  const clearSecret = useCallback(async (name) => {
    const epoch = connectionEpochRef.current;
    const id = normalizedName(name);
    if (!id) return { ok: false, error_code: 'invalid_request' };
    setSaving(true);
    setRequestError('');
    setNotice('');
    try {
      const response = await fetch(`${LIST_URL}/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers,
        cache: 'no-store',
        body: JSON.stringify({ clear_secret: true }),
      });
      const payloadResponse = await response.json().catch(() => ({}));
      if (!isCurrent(epoch)) return { ok: false, error_code: 'connection_changed', stale: true };
      if (!response.ok || payloadResponse.ok !== true) {
        const failed = failurePayload(payloadResponse, 'provider_save_failed');
        setRequestError(failed.error_code);
        return failed;
      }
      setNotice(payloadResponse.requires_worker_restart === true ? 'clearedRestart' : 'cleared');
      await refresh();
      refreshCatalogue();
      return { ok: true, payload: payloadResponse };
    } catch (_error) {
      if (!isCurrent(epoch)) return { ok: false, error_code: 'connection_changed', stale: true };
      setRequestError('provider_save_failed');
      return failurePayload(null, 'provider_save_failed');
    } finally {
      if (isCurrent(epoch)) setSaving(false);
    }
  }, [connectionId, connectionScope, refresh, refreshCatalogue]); // eslint-disable-line react-hooks/exhaustive-deps

  // Closing or replacing the draft invalidates any probe still in flight.
  const clearTestResult = useCallback(() => {
    testTokenRef.current += 1;
    setTestResult(null);
    setTesting(false);
  }, []);
  const clearNotice = useCallback(() => { setNotice(''); setRequestError(''); }, []);

  return {
    connectionKey,
    providers,
    engines,
    reasoningStyles,
    statuses,
    loading,
    saving,
    testing,
    deleting,
    requestError,
    notice,
    testResult,
    refresh,
    save,
    test,
    remove,
    clearSecret,
    clearTestResult,
    clearNotice,
  };
}
