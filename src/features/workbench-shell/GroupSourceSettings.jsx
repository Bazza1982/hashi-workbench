import { useCallback, useEffect, useMemo, useState } from 'react';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { ROSTER_SOURCE_CHANGED_EVENT, rosterConnectionHeaders } from '../roster/rosterClient.js';
import { getSystemSettingsText } from './systemSettingsText.js';

const SOURCE_VALUES = Object.freeze(['workbench', 'hashi']);
const DIRECTIONS = Object.freeze(['workbench_to_hashi', 'hashi_to_workbench']);
const ERROR_KEYS = Object.freeze({
  group_source_admin_required: 'groupSourceAdminRequired',
  group_source_unsupported: 'groupSourceUnsupported',
  roster_admin_required: 'groupSyncAdminRequired',
});

function errorText(text, code) {
  const key = ERROR_KEYS[code];
  return key ? (text[key] || code) : (code || '');
}

/** Why the LAN operator sign-in did not go through, in the panel's language. */
function loginErrorText(text, code, retryAfterSeconds) {
  if (code === 'operator_login_locked_out') {
    const minutes = Math.max(1, Math.ceil((retryAfterSeconds ?? 60) / 60));
    return (text.operatorLoginLocked || code).replace('{minutes}', String(minutes));
  }
  if (code === 'operator_login_unavailable') return text.operatorLoginUnavailable || code;
  if (code === 'operator_login_https_required') return text.operatorLoginHttpsRequired || code;
  if (code === 'operator_login_required') return text.operatorLoginRequired || code;
  return text.operatorLoginRejected || code;
}

/**
 * System Settings → Agent group source, and the one-click copy between the two.
 *
 * Two controls and nothing else: pick where the groups live, and press 同步 to
 * copy them across. A save goes to whichever authority is live at the moment it
 * is sent; the copy is one request with one result, so there is no preview to
 * confirm, nothing to re-send and no state to go stale.
 */
export function GroupSourceSettings({
  language = 'en', readOnly = false, connectionId = '', connectionScope = '',
} = {}) {
  // The text table is rebuilt on every call, so it must not be a dependency of
  // the loader: that would make the load effect re-run forever.
  const text = useMemo(() => getSystemSettingsText(language), [language]);
  const scopeFingerprint = fingerprintText(String(connectionScope || '').trim());
  // Read and save this setting on this Workbench: the server keeps it, so
  // neither needs a live HASHI connection. Only the one-shot copy between the
  // two group stores talks to an instance, so only that is gated on having one.
  const connected = Boolean(connectionId && scopeFingerprint);

  const [state, setState] = useState({
    loading: true, source: 'workbench', revision: 0, canManage: false, loginAvailable: false,
  });
  // The LAN operator sign-in that the deployment may offer. It is here because
  // this panel is where an administrator is needed, and it is the only way a
  // LAN browser can become one.
  const [passphrase, setPassphrase] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [saving, setSaving] = useState(false);
  const [direction, setDirection] = useState(DIRECTIONS[0]);
  const [syncing, setSyncing] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');

  const call = useCallback(async (path, init) => {
    const response = await fetch(path, {
      cache: 'no-store',
      ...init,
      headers: {
        ...rosterConnectionHeaders({ connectionId, endpointFingerprint: scopeFingerprint }),
        accept: 'application/json',
        ...(init?.headers || {}),
      },
    });
    let payload = null;
    try { payload = await response.json(); } catch { payload = null; }
    return { ok: response.ok, status: response.status, payload: payload || {} };
  }, [connectionId, scopeFingerprint]);

  const load = useCallback(async () => {
    try {
      const result = await call('/api/roster/v1/source');
      if (!result.ok) throw Object.assign(new Error('load'), { code: result.payload.error_code });
      setState({
        loading: false,
        source: SOURCE_VALUES.includes(result.payload.source) ? result.payload.source : 'workbench',
        revision: Number.isInteger(result.payload.revision) ? result.payload.revision : 0,
        canManage: result.payload.can_manage === true,
        loginAvailable: result.payload.login_available === true,
      });
    } catch (error) {
      setProblem(errorText(text, error.code));
    }
  }, [call, text]);

  useEffect(() => { void load(); }, [load]);

  const chooseSource = async (next) => {
    if (readOnly || !state.canManage || saving || next === state.source) return;
    const previous = state.source;
    setSaving(true); setProblem(''); setNotice('');
    try {
      const result = await call('/api/roster/v1/source', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ expected_revision: state.revision, source: next }),
      });
      if (!result.ok) {
        if (result.payload.error_code === 'group_source_revision_conflict') await load();
        else setState(current => ({ ...current, source: previous }));
        setProblem(errorText(text, result.payload.error_code));
        return;
      }
      setState(current => ({
        ...current,
        source: SOURCE_VALUES.includes(result.payload.source) ? result.payload.source : next,
        revision: Number.isInteger(result.payload.revision) ? result.payload.revision : current.revision,
      }));
      setNotice(text.groupSourceSaved);
      // The roster views reload from the new authority now instead of on their
      // next poll. The save already succeeded, so a failed notification must not
      // turn it into an error on screen.
      try {
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new Event(ROSTER_SOURCE_CHANGED_EVENT));
        }
      } catch { /* keep the saved state */ }
    } catch {
      setState(current => ({ ...current, source: previous }));
      setProblem(errorText(text, ''));
    } finally {
      setSaving(false);
    }
  };

  const submitLogin = async (event) => {
    event.preventDefault();
    if (loginBusy || !passphrase.trim()) return;
    setLoginBusy(true); setLoginError('');
    try {
      const response = await fetch('/api/diag/session', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ secret: passphrase }),
      });
      let payload = null;
      try { payload = await response.json(); } catch { payload = null; }
      if (!response.ok) {
        setLoginError(loginErrorText(text, payload?.error, payload?.retry_after_seconds));
        return;
      }
      setPassphrase('');
      await load();
    } catch {
      setLoginError(loginErrorText(text, ''));
    } finally {
      setLoginBusy(false);
    }
  };

  const runSync = async () => {
    if (readOnly || !state.canManage || syncing) return;
    if (!connected) { setProblem(text.groupSyncNeedsConnection); return; }
    setSyncing(true); setProblem(''); setNotice('');
    try {
      const result = await call('/api/roster/v1/sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ direction }),
      });
      if (!result.ok) {
        setProblem(errorText(text, result.payload.error_code));
        return;
      }
      const skipped = Array.isArray(result.payload.skipped) ? result.payload.skipped.length : 0;
      setNotice(skipped > 0
        ? `${text.groupSyncApplied} ${text.groupSyncSkipped || ''} ${skipped}`.trim()
        : text.groupSyncApplied);
      await load();
    } catch {
      setProblem(errorText(text, ''));
    } finally {
      setSyncing(false);
    }
  };

  const disabled = readOnly || !state.canManage;

  return (
    <div className="system-settings-mode">
      <div className="system-settings-mode-title">{text.groupSourceTitle}</div>
      <div className="system-settings-mode-hint">{text.groupSourceHint}</div>

      <label className="system-settings-mode-field">
        <span>{text.groupSourceTitle}</span>
        <select
          id="system-settings-group-source"
          value={state.source}
          disabled={disabled || saving || state.loading}
          onChange={event => void chooseSource(event.target.value)}
        >
          <option value="workbench">{text.groupSourceWorkbench}</option>
          <option value="hashi">{text.groupSourceHashi}</option>
        </select>
      </label>
      <div className="system-settings-mode-hint">
        {state.source === 'hashi' ? text.groupSourceHashiHint : text.groupSourceWorkbenchHint}
      </div>

      <div className="system-settings-mode-title">{text.groupSyncTitle}</div>
      <div className="system-settings-mode-row">
        <select
          id="system-settings-group-sync-direction"
          value={direction}
          disabled={disabled || syncing}
          onChange={event => setDirection(event.target.value)}
        >
          <option value="workbench_to_hashi">{text.groupSyncWorkbenchToHashi}</option>
          <option value="hashi_to_workbench">{text.groupSyncHashiToWorkbench}</option>
        </select>
        <button
          id="system-settings-group-sync-run"
          type="button"
          disabled={disabled || syncing || !connected}
          onClick={() => void runSync()}
        >
          {text.groupSyncApply}
        </button>
      </div>
      {!connected ? <div className="system-settings-mode-hint">{text.groupSyncNeedsConnection}</div> : null}

      {!state.canManage && state.loginAvailable ? (
        <form className="system-settings-mode-form" onSubmit={submitLogin}>
          <div className="system-settings-mode-title">{text.operatorLoginTitle}</div>
          <label className="system-settings-mode-field">
            <span>{text.operatorLoginLabel}</span>
            <input
              id="system-settings-operator-passphrase"
              type="password"
              value={passphrase}
              placeholder={text.operatorLoginPlaceholder}
              disabled={loginBusy}
              onChange={event => setPassphrase(event.target.value)}
            />
          </label>
          <button type="submit" disabled={loginBusy || !passphrase.trim()}>
            {text.operatorLoginSubmit}
          </button>
          {loginError ? <div className="system-settings-mode-hint is-error">{loginError}</div> : null}
        </form>
      ) : null}

      {!state.canManage && state.loginAvailable === false ? (
        <div className="system-settings-mode-hint">{text.groupSourceAdminRequired}</div>
      ) : null}

      {problem ? <div className="system-settings-mode-hint is-error">{problem}</div> : null}
      {notice ? <div className="system-settings-mode-hint">{notice}</div> : null}
    </div>
  );
}

export default GroupSourceSettings;
