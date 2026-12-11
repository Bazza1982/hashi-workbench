import { useState } from 'react';

import { sharedTokenDraftIssue } from './hashiSharedTokenSettings.js';
import { getSystemSettingsText } from './systemSettingsText.js';

function sourceLabel(text, token) {
  if (token.env_locked || token.source === 'environment') return text.sharedTokenSourceEnvironment;
  if (token.source === 'workbench') return text.sharedTokenSourceWorkbench;
  if (token.source === 'inherited') return text.sharedTokenSourceInherited;
  if (token.source === 'invalid') return text.sharedTokenSourceInvalid;
  return text.sharedTokenSourceMissing;
}

const RETRYABLE_CODES = new Set([
  'settings_request_timeout',
  'shared_token_read_failed',
  'shared_token_request_failed',
  'shared_token_save_unconfirmed',
  'shared_token_clear_unconfirmed',
]);

function sharedTokenErrorText(text, code) {
  switch (code) {
    case 'shared_token_env_locked': return text.sharedTokenEnvironmentLocked;
    case 'shared_token_invalid': return text.sharedTokenInvalidShape;
    case 'shared_token_acl_failed': return text.sharedTokenAclFailed;
    case 'shared_token_clear_unconfirmed': return text.settingsClearUnconfirmed;
    case 'shared_token_save_unconfirmed': return text.settingsSaveUnconfirmed;
    case 'settings_request_timeout': return text.settingsReadTimedOut;
    case 'shared_token_read_failed':
    case 'shared_token_request_failed': return text.sharedTokenReadFailed;
    default: return text.sharedTokenSaveFailed;
  }
}

function verificationLine(text, connection) {
  const label = {
    authenticated: text.sharedTokenVerifyAuthenticated,
    authentication_failed: text.sharedTokenVerifyAuthenticationFailed,
    transport_failed: text.sharedTokenVerifyTransportFailed,
    credential_missing: text.sharedTokenVerifyCredentialMissing,
    failed: text.sharedTokenVerifyFailed,
  }[connection.outcome] || text.sharedTokenVerifyFailed;
  return `${connection.name}: ${label}`;
}

export function SharedTokenSettings({
  language = 'en',
  settings,
}) {
  const text = getSystemSettingsText(language);
  const [draft, setDraft] = useState('');
  const [draftError, setDraftError] = useState('');
  const [savedNotice, setSavedNotice] = useState('');
  const token = settings.token || {};
  const busy = settings.loading || settings.saving || settings.clearing;
  // Only a real lock stops an edit: the process environment outranks this
  // panel, or a request is in flight. Being offline is not a lock — saving a
  // token here is a local write, and the page already says the view is cached.
  const locked = busy || token.env_locked === true;
  // "Clear" means "remove the Workbench override and report what applies next".
  // That is meaningful for an inherited credential too: the answer is either
  // "the inherited value" or "nothing", and the panel prints which.
  const canClear = !busy && token.env_locked !== true && token.configured;

  const submit = async (event) => {
    event.preventDefault();
    setSavedNotice('');
    const issue = sharedTokenDraftIssue(draft);
    if (issue) {
      setDraftError(issue === 'too_short' || issue === 'too_long' ? text.sharedTokenInvalidLength : text.sharedTokenInvalidShape);
      return;
    }
    setDraftError('');
    const result = await settings.save(draft);
    if (result?.ok) {
      setDraft('');
      setSavedNotice(result.token?.format_warning ? text.sharedTokenUnusualFormat : text.sharedTokenSaved);
    }
  };

  const clear = async () => {
    setSavedNotice('');
    setDraftError('');
    const result = await settings.clear();
    if (result?.ok) {
      // Report what actually applies now, not what we hoped would apply.
      setSavedNotice(result.inherited ? text.sharedTokenClearedInherited : text.sharedTokenClearedNone);
    }
  };

  const status = settings.loading
    ? text.sharedTokenLoading
    : `${sourceLabel(text, token)}${token.configured ? ` · ${token.masked}` : ''}`;

  return (
    <div className="system-settings-shared-token">
      <div className="system-settings-desktop-copy">
        <strong>{text.sharedTokenTitle}</strong>
        <small>{text.sharedTokenHint}</small>
      </div>
      <p className="system-settings-mode-hint" role="status">{status}</p>
      {token.configured && token.fingerprint
        ? <p className="system-settings-mode-hint">{text.sharedTokenFingerprint}: {token.fingerprint}</p>
        : null}
      <p className="system-settings-mode-hint">{text.sharedTokenAppliesToAll}</p>
      {token.source === 'inherited' && !token.env_locked
        ? <p className="system-settings-mode-hint">{text.sharedTokenInheritedHint}</p>
        : null}
      {token.env_locked
        ? (
          <p className="system-settings-mode-hint">
            {text.sharedTokenEnvironmentLocked}
            {token.env_name ? ` (${token.env_name})` : ''}
          </p>
        )
        : null}
      <form className="system-settings-shared-token-form" onSubmit={submit}>
        <label className="system-settings-field" htmlFor="system-settings-shared-token-input">
          <span>{text.sharedTokenInputLabel}</span>
          <input
            id="system-settings-shared-token-input"
            type="password"
            autoComplete="new-password"
            spellCheck="false"
            value={draft}
            placeholder={token.configured ? token.masked : text.sharedTokenPlaceholder}
            disabled={locked}
            onChange={(event) => { setDraft(event.target.value); setDraftError(''); }}
          />
        </label>
        <div className="system-settings-shared-token-actions">
          <button type="submit" data-ui-variant="primary" disabled={locked || !draft.trim()}>
            {settings.saving ? text.sharedTokenSaving : text.sharedTokenSave}
          </button>
          <button type="button" data-ui-variant="secondary"
            disabled={!canClear}
            onClick={() => void clear()}>
            {settings.clearing ? text.sharedTokenClearing : text.sharedTokenClear}
          </button>
        </div>
      </form>
      {draftError ? <p className="system-settings-mode-hint is-error" role="alert">{draftError}</p> : null}
      {settings.request_error ? (
        <div className="system-settings-block-error" role="alert">
          <p className="system-settings-mode-hint is-error">
            {sharedTokenErrorText(text, settings.request_error)}
          </p>
          {RETRYABLE_CODES.has(settings.request_error) ? (
            <button type="button" data-ui-variant="secondary"
              className="system-settings-block-retry"
              disabled={busy}
              onClick={() => void settings.refresh?.()}>
              {settings.loading ? text.settingsRetryBusy : text.settingsRetry}
            </button>
          ) : null}
        </div>
      ) : null}
      {settings.verification ? (
        <div className="system-settings-shared-token-verification" role="status">
          <strong>{text.sharedTokenVerification}</strong>
          <ul>
            {settings.verification.connections.map((connection) => (
              <li key={connection.id} data-outcome={connection.outcome}>{verificationLine(text, connection)}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {savedNotice ? <p className="system-settings-mode-hint" role="status">{savedNotice}</p> : null}
    </div>
  );
}

export default SharedTokenSettings;
