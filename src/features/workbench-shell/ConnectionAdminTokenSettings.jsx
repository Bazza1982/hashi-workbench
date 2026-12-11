import { useEffect, useState } from 'react';

import { connectionAdminTokenDraftIssue } from './connectionAdminTokenSettings.js';
import { getSystemSettingsText } from './systemSettingsText.js';

/**
 * The target instance's own admin token, one connection at a time.
 *
 * The command panel offers this credential to the instance it selected when the
 * Remote cannot supply the instance's local admin token. It is not a Workbench
 * credential and it is never applied to another connection, so this panel asks
 * which instance the token belongs to instead of saving one global value.
 */
const RETRYABLE_CODES = new Set([
  'settings_request_timeout',
  'connection_admin_token_request_failed',
  'connection_admin_token_read_failed',
  // The write landed but the list refresh did not: retry only the read.
  'connection_admin_token_list_stale',
  'connection_admin_token_save_unconfirmed',
  'connection_admin_token_clear_unconfirmed',
]);

export function ConnectionAdminTokenSettings({
  language = 'en',
  settings,
  connectionId = '',
}) {
  const text = getSystemSettingsText(language);
  const connections = Array.isArray(settings?.connections) ? settings.connections : [];
  const [selected, setSelected] = useState(connectionId || connections[0]?.id || '');
  const [draft, setDraft] = useState(null);
  const [draftError, setDraftError] = useState('');
  const [savedNotice, setSavedNotice] = useState('');
  const busy = settings?.loading || settings?.saving || settings?.clearing;

  // Follow the connection the shell is showing until the operator picks another.
  useEffect(() => {
    if (connectionId) setSelected(connectionId);
  }, [connectionId]);
  useEffect(() => {
    if (!selected && connections[0]?.id) setSelected(connections[0].id);
  }, [connections, selected]);

  // Fall back instead of locking the form: a connection id the page does not
  // know (renamed, renamed while offline, or a display key) must not turn the
  // whole block grey. Editing stays keyed to the row actually shown.
  const current = connections.find((connection) => connection.id === selected)
    || connections.find((connection) => connection.id === connectionId)
    || connections[0]
    || null;
  // One target for the dropdown, the save and the clear. They used to disagree
  // whenever the page held a connection id the list no longer contains.
  const targetId = current?.id || '';
  const configured = current?.admin_token_configured === true;
  const endpointChanged = settings?.request_error === 'connection_admin_token_endpoint_changed';
  const draftMatches = draft && current && draft.id === current.id && draft.remoteUrl === current.remote_url;
  const value = draftMatches ? draft.value : '';
  const locked = busy || !current;
  const saveLocked = locked || !current?.remote_url || endpointChanged;
  const readFailed = Boolean(settings?.request_error) && !settings?.loading;
  const retry = () => void settings?.refresh?.();

  const submit = async (event) => {
    event.preventDefault();
    if (saveLocked) return;
    setSavedNotice('');
    const issue = connectionAdminTokenDraftIssue(value);
    if (issue) { setDraftError(text.connectionAdminTokenInvalid); return; }
    setDraftError('');
    const result = await settings.save(targetId, value, current.remote_url);
    if (result?.ok) {
      setDraft(null);
      setSavedNotice(text.connectionAdminTokenSaved);
    }
  };

  const clear = async () => {
    setSavedNotice('');
    setDraftError('');
    // Clear the connection the panel is actually showing, not the id it was
    // handed: when that id is stale the block falls back to another row, and a
    // clear aimed at the stale id either 404s or wipes the wrong credential.
    const result = await settings?.clear?.(targetId);
    if (result?.ok) setSavedNotice(text.connectionAdminTokenCleared);
  };

  if (!connections.length) {
    // Three different facts, three different sentences: still reading, could not
    // read, and really nothing configured. Conflating them is what made a failed
    // read look like "no connection exists" with no way to retry.
    const readFailure = settings?.request_error === 'settings_request_timeout'
      ? text.settingsReadTimedOut
      : text.connectionAdminTokenReadFailed;
    return (
      <div className="system-settings-shared-token">
        <div className="system-settings-desktop-copy">
          <strong>{text.connectionAdminTokenTitle}</strong>
          <small>{text.connectionAdminTokenHint}</small>
        </div>
        {settings?.loading ? (
          <p className="system-settings-mode-hint">{text.connectionAdminTokenReading}</p>
        ) : readFailed ? (
          <div className="system-settings-block-error" role="alert">
            <p className="system-settings-mode-hint is-error">{readFailure}</p>
            <button type="button" data-ui-variant="secondary" className="system-settings-block-retry"
              onClick={retry}>{text.settingsRetry}</button>
          </div>
        ) : (
          <p className="system-settings-mode-hint">{text.connectionAdminTokenNoConnections}</p>
        )}
      </div>
    );
  }

  return (
    <div className="system-settings-shared-token">
      <div className="system-settings-desktop-copy">
        <strong>{text.connectionAdminTokenTitle}</strong>
        <small>{text.connectionAdminTokenHint}</small>
      </div>
      <label className="system-settings-field" htmlFor="system-settings-admin-token-connection">
        <span>{text.connectionAdminTokenConnectionLabel}</span>
        <select
          id="system-settings-admin-token-connection"
          value={targetId}
          disabled={busy}
          onChange={(event) => { setSelected(event.target.value); setDraft(null); setDraftError(''); setSavedNotice(''); }}
        >
          {connections.map((connection) => (
            <option key={connection.id} value={connection.id}>
              {connection.display_name || connection.id}
            </option>
          ))}
        </select>
      </label>
      {current?.remote_url ? <p className="system-settings-mode-hint">{current.remote_url}</p> : null}
      <p className="system-settings-mode-hint" role="status">
        {configured
          ? text.connectionAdminTokenStatusConfigured
          : current?.admin_token_unbound
            ? text.connectionAdminTokenStatusUnbound
            : current?.admin_token_stale
              ? text.connectionAdminTokenStatusStale
              : text.connectionAdminTokenStatusMissing}
      </p>
      <form className="system-settings-shared-token-form" onSubmit={submit}>
        <label className="system-settings-field" htmlFor="system-settings-admin-token-input">
          <span>{text.connectionAdminTokenInputLabel}</span>
          <input
            id="system-settings-admin-token-input"
            type="password"
            autoComplete="new-password"
            spellCheck="false"
            value={value}
            placeholder={text.connectionAdminTokenPlaceholder}
            disabled={saveLocked}
            onChange={(event) => {
              setDraft({ id: current.id, remoteUrl: current.remote_url, value: event.target.value });
              setDraftError('');
            }}
          />
        </label>
        <div className="system-settings-shared-token-actions">
          <button type="submit" data-ui-variant="primary" disabled={saveLocked || !value.trim()}>
            {settings?.saving ? text.connectionAdminTokenSaving : text.connectionAdminTokenSave}
          </button>
          <button type="button" data-ui-variant="secondary"
            disabled={locked || !configured}
            onClick={() => void clear()}>
            {settings?.clearing ? text.connectionAdminTokenClearing : text.connectionAdminTokenClear}
          </button>
        </div>
      </form>
      {draftError ? <p className="system-settings-mode-hint is-error" role="alert">{draftError}</p> : null}
      {settings?.request_error ? (
        <div className="system-settings-block-error" role="alert">
          <p className="system-settings-mode-hint is-error">
            {settings.request_error === 'connection_admin_token_invalid'
              ? text.connectionAdminTokenInvalid
              : settings.request_error === 'connection_admin_token_env_locked'
                ? text.connectionAdminTokenEnvLocked
                : endpointChanged ? text.connectionAdminTokenEndpointChanged
                  : settings.request_error === 'connection_admin_token_clear_unconfirmed'
                    ? text.settingsClearUnconfirmed
                    : settings.request_error === 'connection_admin_token_save_unconfirmed'
                    ? text.settingsSaveUnconfirmed
                    : settings.request_error === 'settings_request_timeout'
                      ? text.settingsReadTimedOut
                      : settings.request_error === 'connection_admin_token_read_failed'
                        ? text.connectionAdminTokenReadFailed
                        : settings.request_error === 'connection_admin_token_list_stale'
                          ? text.connectionAdminTokenListStale
                          : text.connectionAdminTokenSaveFailed}
          </p>
          {RETRYABLE_CODES.has(settings.request_error) ? (
            <button type="button" data-ui-variant="secondary" className="system-settings-block-retry"
              disabled={busy}
              onClick={retry}>
              {settings.loading ? text.settingsRetryBusy : text.settingsRetry}
            </button>
          ) : null}
        </div>
      ) : null}
      {endpointChanged ? (
        <button type="button" data-ui-variant="secondary" disabled={busy}
          onClick={() => { setDraft(null); void settings.refresh(); }}>
          {text.connectionAdminTokenRefresh}
        </button>
      ) : null}
      {savedNotice ? <p className="system-settings-mode-hint" role="status">{savedNotice}</p> : null}
    </div>
  );
}

export default ConnectionAdminTokenSettings;
