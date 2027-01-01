import { useCallback, useEffect, useRef, useState } from 'react';
import { draftTranscriptMessages } from './autoDraftReplyPolicy.js';

/**
 * Client for the Workbench-local Auto Draft Reply routes.
 *
 * The key is written once and never read back: every answer carries only
 * `api_key_configured` and a mask. Requests go to this Workbench server, not
 * to a HASHI instance, so no connection headers are involved.
 */

export const AUTO_DRAFT_SETTINGS_URL = '/api/chat/auto-draft-reply/settings';
export const AUTO_DRAFT_TEST_URL = '/api/chat/auto-draft-reply/test';
export const AUTO_DRAFT_SUGGEST_URL = '/api/chat/auto-draft-reply/suggest';

export const EMPTY_AUTO_DRAFT_SETTINGS = {
  ok: false,
  available: false,
  enabled: false,
  configured: false,
  status: 'unconfigured',
  base_url: '',
  model: '',
  api_key_configured: false,
  api_key_masked: '',
  agents: {},
  revision: 0,
};

function asSettings(payload) {
  if (!payload || typeof payload !== 'object' || payload.ok !== true) return EMPTY_AUTO_DRAFT_SETTINGS;
  return { ...EMPTY_AUTO_DRAFT_SETTINGS, ...payload, available: true };
}

export async function readAutoDraftSettings(fetchImpl = fetch) {
  try {
    const response = await fetchImpl(AUTO_DRAFT_SETTINGS_URL, { cache: 'no-store' });
    if (!response.ok) return { ...EMPTY_AUTO_DRAFT_SETTINGS };
    return asSettings(await response.json());
  } catch {
    return { ...EMPTY_AUTO_DRAFT_SETTINGS };
  }
}

export async function saveAutoDraftSettings(patch, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(AUTO_DRAFT_SETTINGS_URL, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || payload?.ok !== true) {
      return { ok: false, error_code: String(payload?.error_code || 'auto_draft_save_failed') };
    }
    return asSettings(payload);
  } catch {
    return { ok: false, error_code: 'auto_draft_save_failed' };
  }
}

export async function testAutoDraftConnection(payload, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(AUTO_DRAFT_TEST_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await response.json().catch(() => null);
    return { ok: body?.ok === true, error_code: String(body?.error_code || '') };
  } catch {
    return { ok: false, error_code: 'auto_draft_unreachable' };
  }
}

/**
 * Ask for draft replies. A failure is not an event here: the caller drops it
 * silently, because a missing suggestion must never interrupt the chat.
 */
export async function requestAutoDraftSuggestions({ agentId = '', messages = [], fetchImpl = fetch, signal } = {}) {
  try {
    const response = await fetchImpl(AUTO_DRAFT_SUGGEST_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Only the last few plain-text turns leave the browser, and only once
      // the turn has settled: the switch is the server's, the data is not.
      body: JSON.stringify({ agent_id: agentId, messages: draftTranscriptMessages(messages) }),
      signal,
    });
    if (!response.ok) return { ok: false, suggestions: [] };
    const body = await response.json();
    if (body?.ok !== true) return { ok: false, suggestions: [] };
    return { ok: true, enabled: body.enabled === true, suggestions: Array.isArray(body.suggestions) ? body.suggestions : [] };
  } catch {
    return { ok: false, suggestions: [] };
  }
}

/**
 * The System Settings entry reads once when the panel opens; nothing polls in
 * the background. `enabled` is the panel's own open state.
 */
export function useAutoDraftReplySettings({ enabled = true } = {}) {
  const [settings, setSettings] = useState(EMPTY_AUTO_DRAFT_SETTINGS);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [requestError, setRequestError] = useState('');
  const [notice, setNotice] = useState('');
  const [testResult, setTestResult] = useState(null);
  const mountedRef = useRef(true);
  const fenceRef = useRef(0);

  // React StrictMode runs the effect body, its cleanup, then the body again:
  // the establish step has to arm the flag as well as the cleanup clear it,
  // otherwise every read after the first mount is dropped as unmounted.
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const refresh = useCallback(async () => {
    const fence = fenceRef.current + 1;
    fenceRef.current = fence;
    setLoading(true);
    setRequestError('');
    const next = await readAutoDraftSettings();
    if (!mountedRef.current || fenceRef.current !== fence) return next;
    setLoading(false);
    if (!next.available) setRequestError('auto_draft_settings_unavailable');
    setSettings(next);
    return next;
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
  }, [enabled, refresh]);

  const save = useCallback(async (patch) => {
    setSaving(true);
    setNotice('');
    setRequestError('');
    const result = await saveAutoDraftSettings(patch);
    if (!mountedRef.current) return result;
    setSaving(false);
    if (result?.ok === false) {
      setRequestError(String(result.error_code || 'auto_draft_save_failed'));
      return result;
    }
    setSettings(result);
    setNotice('saved');
    return result;
  }, []);

  const test = useCallback(async (payload) => {
    setTesting(true);
    setTestResult(null);
    const result = await testAutoDraftConnection(payload);
    if (!mountedRef.current) return result;
    setTesting(false);
    setTestResult(result);
    return result;
  }, []);

  const clearNotice = useCallback(() => setNotice(''), []);
  const clearTestResult = useCallback(() => setTestResult(null), []);

  return {
    settings,
    loading,
    saving,
    testing,
    requestError,
    notice,
    testResult,
    refresh,
    save,
    test,
    clearNotice,
    clearTestResult,
  };
}

export const INERT_AUTO_DRAFT_SETTINGS = {
  settings: EMPTY_AUTO_DRAFT_SETTINGS,
  loading: false,
  saving: false,
  testing: false,
  requestError: '',
  notice: '',
  testResult: null,
  refresh: async () => {},
  save: async () => ({ ok: false, error_code: 'auto_draft_save_failed' }),
  test: async () => ({ ok: false, error_code: 'auto_draft_unreachable' }),
  clearNotice: () => {},
  clearTestResult: () => {},
};
