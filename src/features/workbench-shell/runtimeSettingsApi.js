/**
 * Runtime Settings transport: the three fixed operations on the Workbench
 * proxy plus the small pure policies the panel needs. The schema itself
 * (groups, keys, bounds, units, i18n labels) travels entirely in the GET
 * response - nothing about individual settings is known here.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export const RUNTIME_SETTINGS_FETCH_TIMEOUT_MS = 15_000;

function jsonHeaders(extra = {}) {
  return { Accept: 'application/json', 'Content-Type': 'application/json', ...extra };
}

async function requestJson(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RUNTIME_SETTINGS_FETCH_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(path, { ...options, signal: controller.signal });
  } catch {
    return { ok: false, status: 0, code: 'runtime_settings_network_error' };
  } finally {
    clearTimeout(timer);
  }
  let payload = null;
  try { payload = await response.json(); } catch { payload = null; }
  if (!response.ok || !payload || payload.ok === false) {
    return {
      ok: false,
      status: response.status,
      code: payload?.code || payload?.error_code || `runtime_settings_http_${response.status}`,
      message: payload?.error || payload?.message || '',
      payload,
    };
  }
  return { ok: true, status: response.status, snapshot: payload };
}

export function fetchRuntimeSettings() {
  return requestJson('/api/runtime-settings');
}

export function patchRuntimeSettings({ expectedRevision, updates }) {
  return requestJson('/api/runtime-settings', {
    method: 'PATCH',
    headers: jsonHeaders(),
    body: JSON.stringify({ expected_revision: expectedRevision ?? null, updates }),
  });
}

export function resetRuntimeSettings({ expectedRevision, scope, target = null }) {
  return requestJson('/api/runtime-settings/reset', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ expected_revision: expectedRevision ?? null, scope, target }),
  });
}

/** The failure kinds the panel must explain differently. */
export function classifyRuntimeSettingsFailure(result) {
  const status = Number(result?.status) || 0;
  if (status === 404) return 'unsupported';
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 409) return 'conflict';
  if (status === 400 || status === 422) return 'validation';
  if (status === 503 || status === 0) return 'unavailable';
  return 'failed';
}

/**
 * Merge a fresh snapshot into the draft map: keep the server's value for keys
 * the operator has not touched, and drop drafts for keys the server no longer
 * reports. Dirty drafts of keys that still exist survive the merge.
 */
export function mergeDrafts(drafts, snapshot) {
  const known = new Set((snapshot?.settings || []).map((setting) => setting.key));
  const merged = {};
  for (const [key, value] of Object.entries(drafts || {})) {
    if (known.has(key)) merged[key] = value;
  }
  return merged;
}

/** Draft map reduced to the numeric PATCH payload, clamped to min/max. */
export function buildUpdates(drafts, snapshot) {
  const byKey = new Map((snapshot?.settings || []).map((setting) => [setting.key, setting]));
  const updates = {};
  for (const [key, raw] of Object.entries(drafts || {})) {
    const setting = byKey.get(key);
    if (!setting) continue;
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    if (setting.type === 'int') {
      updates[key] = clamp(Math.round(value), setting.min, setting.max);
    } else {
      updates[key] = clamp(value, setting.min, setting.max);
    }
  }
  return updates;
}

function clamp(value, min, max) {
  let result = value;
  if (Number.isFinite(min)) result = Math.max(min, result);
  if (Number.isFinite(max)) result = Math.min(max, result);
  return result;
}

/** Keys whose draft differs from the server value (after clamping). */
export function dirtyKeys(drafts, snapshot) {
  const byKey = new Map((snapshot?.settings || []).map((setting) => [setting.key, setting]));
  const dirty = new Set();
  for (const [key, raw] of Object.entries(drafts || {})) {
    const setting = byKey.get(key);
    const value = Number(raw);
    if (!setting || !Number.isFinite(value)) continue;
    if (Math.abs(value - Number(setting.value)) > 1e-9) dirty.add(key);
  }
  return dirty;
}

/**
 * React hook: load the snapshot once, keep a draft map and revision, and
 * expose save/reset with the same conflict/validation vocabulary as the
 * auto-update panel. `transport` is injectable for tests.
 */
export function useRuntimeSettings({
  enabled = true,
  transport = { fetch: fetchRuntimeSettings, patch: patchRuntimeSettings, reset: resetRuntimeSettings },
} = {}) {
  const [snapshot, setSnapshot] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [loading, setLoading] = useState(enabled);
  const [result, setResult] = useState(null);
  const [pending, setPending] = useState(false);
  const loadSeq = useRef(0);

  const apply = useCallback((next) => {
    setSnapshot(next);
    setDrafts((current) => mergeDrafts(current, next));
  }, []);

  const refresh = useCallback(async () => {
    if (!enabled) return { ok: false, code: 'runtime_settings_disabled' };
    const seq = ++loadSeq.current;
    setLoading(true);
    setResult(null);
    const outcome = await transport.fetch();
    if (seq !== loadSeq.current) return outcome;
    setLoading(false);
    if (!outcome.ok) {
      // Record the failure kind: a failed load never produces a snapshot, so
      // `result.kind` is the only signal the panel's fallback UI can use.
      setSnapshot(null);
      setResult({ ok: false, status: Number(outcome.status) || 0, kind: classifyRuntimeSettingsFailure(outcome), code: outcome.code, message: outcome.message });
      return outcome;
    }
    apply(outcome.snapshot);
    return outcome;
  }, [enabled, transport, apply]);

  useEffect(() => { refresh(); }, [refresh]);

  const setDraft = useCallback((key, raw) => {
    setDrafts((current) => ({ ...current, [key]: raw }));
  }, []);

  const discardDraft = useCallback((key) => {
    setDrafts((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }, []);

  const run = useCallback(async (operation) => {
    setPending(true);
    let outcome;
    try {
      outcome = await operation();
    } finally {
      setPending(false);
    }
    if (!outcome.ok) {
      // Keep the raw status so the panel can distinguish unsupported (404),
      // unauthorized (401/403), conflict (409) and validation (400/422).
      setResult({ ok: false, status: Number(outcome.status) || 0, kind: classifyRuntimeSettingsFailure(outcome), code: outcome.code, message: outcome.message });
      // Surface the failure to the panel: a failed load clears any snapshot,
      // so `result.kind` is the only signal the fallback UI has to work with.
      return outcome;
    }
    apply(outcome.snapshot);
    setResult({ ok: true, kind: 'saved' });
    return outcome;
  }, [apply]);

  const save = useCallback((updates, expectedRevision) => {
    if (!Object.keys(updates || {}).length) return Promise.resolve({ ok: false, code: 'runtime_settings_no_changes' });
    return run(() => transport.patch({ expectedRevision, updates }));
  }, [run, transport]);

  const reset = useCallback((scope, target, expectedRevision) => {
    return run(() => transport.reset({ expectedRevision, scope, target }));
  }, [run, transport]);

  return {
    snapshot, drafts, loading, pending, result,
    setDraft, discardDraft, save, reset, refresh,
    revision: snapshot?.revision ?? null,
  };
}