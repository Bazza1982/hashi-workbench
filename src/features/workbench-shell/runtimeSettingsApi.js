/**
 * Runtime Settings transport: the three fixed operations on the Workbench
 * proxy plus the small pure policies the panel needs. The schema itself
 * (groups, keys, bounds, units, i18n labels) travels entirely in the GET
 * response - nothing about individual settings is known here.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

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

/**
 * Normalize the REAL HASHI envelope into the panel model. HASHI answers
 * `{ ok: true, settings: { revision, values, defaults, overridden, specs } }`
 * where each spec carries `kind` ('int'|'float'), min/max, default, unit,
 * group and the i18n labels. Groups are derived from the specs in report
 * order - no group id is hardcoded anywhere. Anything that is not that
 * envelope normalizes to null so the panel shows its graceful fallback.
 */
export function normalizeSettingsSnapshot(payload) {
  const settings = payload?.settings;
  if (!settings || typeof settings !== 'object' || !settings.specs || typeof settings.specs !== 'object') {
    return null;
  }
  const values = settings.values && typeof settings.values === 'object' ? settings.values : {};
  const overridden = Array.isArray(settings.overridden) ? new Set(settings.overridden) : new Set();
  const specs = Object.entries(settings.specs);
  const items = specs.map(([key, spec]) => {
    const min = Number(spec?.min ?? spec?.minimum);
    const max = Number(spec?.max ?? spec?.maximum);
    return {
      key,
      type: spec?.kind === 'int' ? 'int' : 'float',
      value: values[key],
      default: spec?.default,
      min: Number.isFinite(min) ? min : undefined,
      max: Number.isFinite(max) ? max : undefined,
      unit: String(spec?.unit ?? ''),
      group: String(spec?.group ?? 'default'),
      overridden: overridden.has(key),
      hot_reload: Boolean(spec?.hot_reload),
      label_en: spec?.label_en ?? '',
      label_zh: spec?.label_zh ?? '',
      description_en: spec?.description_en ?? '',
      description_zh: spec?.description_zh ?? '',
    };
  });
  const groups = [];
  for (const item of items) {
    if (!groups.some((group) => group.id === item.group)) groups.push({ id: item.group });
  }
  return {
    revision: settings.revision ?? null,
    settings: items,
    groups,
  };
}

export function fetchRuntimeSettings({ connectionId = '' } = {}) {
  const query = connectionId ? `?connection_id=${encodeURIComponent(connectionId)}` : '';
  return requestJson(`/api/runtime-settings${query}`);
}

export function patchRuntimeSettings({ expectedRevision, updates, connectionId = '' }) {
  const body = { expected_revision: expectedRevision ?? null, updates };
  if (connectionId) body.connection_id = connectionId;
  return requestJson('/api/runtime-settings', {
    method: 'PATCH',
    headers: jsonHeaders(),
    body: JSON.stringify(body),
  });
}

export function resetRuntimeSettings({ expectedRevision, scope, target = null, connectionId = '' }) {
  const body = { expected_revision: expectedRevision ?? null, scope, target };
  if (connectionId) body.connection_id = connectionId;
  return requestJson('/api/runtime-settings/reset', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify(body),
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
 * Default transport: a stable module-level object (identity never changes, so
 * `refresh` keeps a stable identity and the mount effect fires exactly once)
 * that names the connection every request is fenced to.
 */
export const defaultRuntimeSettingsTransport = {
  fetch: (context = {}) => fetchRuntimeSettings(context),
  patch: (context = {}) => patchRuntimeSettings(context),
  reset: (context = {}) => resetRuntimeSettings(context),
};

/**
 * React hook: load the snapshot once per mount/connection, keep a draft map
 * and revision, and expose save/reset with the same conflict/validation
 * vocabulary as the auto-update panel. `transport` is injectable for tests;
 * switching `connectionId` clears drafts, invalidates in-flight responses
 * (generation counter) and reloads for the new connection.
 */
export function useRuntimeSettings({
  enabled = true,
  connectionId = '',
  transport = defaultRuntimeSettingsTransport,
} = {}) {
  const [snapshot, setSnapshot] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [loading, setLoading] = useState(enabled);
  const [result, setResult] = useState(null);
  const [pending, setPending] = useState(false);
  // One generation counter: every load/mutation stamps the generation it
  // belongs to, and stale generations are dropped, so a slow response from
  // the old connection can never land on the new one's panel.
  const generation = useRef(0);

  const apply = useCallback((next, draftFilter) => {
    setSnapshot(next);
    setDrafts((current) => {
      const base = typeof draftFilter === 'function' ? draftFilter(current, next) : current;
      return mergeDrafts(base, next);
    });
  }, []);

  const refresh = useCallback(async () => {
    if (!enabled) return { ok: false, code: 'runtime_settings_disabled' };
    const seq = ++generation.current;
    setLoading(true);
    setResult(null);
    const outcome = await transport.fetch({ connectionId });
    if (seq !== generation.current) return outcome;
    setLoading(false);
    if (!outcome.ok) {
      // Record the failure kind: a failed load never produces a snapshot, so
      // `result.kind` is the only signal the panel's fallback UI can use.
      setSnapshot(null);
      setResult({ ok: false, status: Number(outcome.status) || 0, kind: classifyRuntimeSettingsFailure(outcome), code: outcome.code, message: outcome.message });
      return outcome;
    }
    apply(normalizeSettingsSnapshot(outcome.snapshot));
    return outcome;
  }, [enabled, transport, apply, connectionId]);

  useEffect(() => {
    // A connection switch invalidates everything: drop the old snapshot and
    // drafts immediately, then reload for the new connection.
    generation.current += 1;
    setSnapshot(null);
    setDrafts({});
    setResult(null);
    setLoading(enabled);
    setPending(false);
    if (enabled) void refresh();
    return () => { generation.current += 1; };
  }, [enabled, refresh]);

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

  const run = useCallback(async (operation, draftFilter) => {
    const seq = generation.current;
    setPending(true);
    let outcome;
    try {
      outcome = await operation();
    } finally {
      if (seq === generation.current) setPending(false);
    }
    if (seq !== generation.current) return outcome;
    if (!outcome.ok) {
      // Keep the raw status so the panel can distinguish unsupported (404),
      // unauthorized (401/403), conflict (409) and validation (400/422).
      setResult({ ok: false, status: Number(outcome.status) || 0, kind: classifyRuntimeSettingsFailure(outcome), code: outcome.code, message: outcome.message });
      return outcome;
    }
    apply(normalizeSettingsSnapshot(outcome.snapshot), draftFilter);
    setResult({ ok: true, kind: 'saved' });
    return outcome;
  }, [apply]);

  const save = useCallback((updates, expectedRevision) => {
    const submittedKeys = Object.keys(updates || {});
    if (!submittedKeys.length) return Promise.resolve({ ok: false, code: 'runtime_settings_no_changes' });
    const submitted = new Set(submittedKeys);
    return run(
      () => transport.patch({ expectedRevision, updates, connectionId }),
      (current) => {
        const next = { ...current };
        for (const key of submitted) delete next[key];
        return next;
      },
    );
  }, [run, transport, connectionId]);

  const reset = useCallback((scope, target, expectedRevision) => {
    return run(
      () => transport.reset({ expectedRevision, scope, target, connectionId }),
      (current, nextSnapshot) => {
        if (scope === 'all') return {};
        const next = { ...current };
        if (scope === 'key') {
          delete next[target];
          return next;
        }
        if (scope === 'group') {
          for (const setting of (nextSnapshot?.settings || [])) {
            if (setting.group === target) delete next[setting.key];
          }
          return next;
        }
        return next;
      },
    );
  }, [run, transport, connectionId]);

  return useMemo(() => ({
    snapshot, drafts, loading, pending, result,
    setDraft, discardDraft, save, reset, refresh,
    revision: snapshot?.revision ?? null,
  }), [snapshot, drafts, loading, pending, result, setDraft, discardDraft, save, reset, refresh]);
}
