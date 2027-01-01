import { useState } from 'react';
import { REFRESH_MODE_IDS, normalizeRefreshMode } from '../workbench-runtime/refreshModePolicy.js';
import { useRemoteDesktopSettings } from './remoteDesktopSettings.js';
import { SharedTokenSettings } from './SharedTokenSettings.jsx';
import { useSharedTokenSettings } from './hashiSharedTokenSettings.js';
import { ConnectionAdminTokenSettings } from './ConnectionAdminTokenSettings.jsx';
import { useConnectionAdminTokens } from './connectionAdminTokenSettings.js';
import { GroupSourceSettings } from './GroupSourceSettings.jsx';
import { diagGateStatusText, useDiagLogGate } from './diagLogGate.js';
import { useHerProviderSettings } from './herProviderSettings.js';
import { HerProviderSettings } from './HerProviderSettings.jsx';
import { getSystemSettingsText } from './systemSettingsText.js';
import { AutoUpdateWindowSettings } from './AutoUpdateWindowSettings.jsx';
import { useAutoUpdateWindow } from './autoUpdateSettings.js';
import { RuntimeSettingsPanel } from './RuntimeSettingsPanel.jsx';
import { AutoDraftReplySettings } from './AutoDraftReplySettings.jsx';
import { useAutoDraftReplySettings } from './autoDraftReplySettings.js';
import MemoryPortability from './MemoryPortability.jsx';
import './system-settings.css';
import './runtime-settings.css';

const inertDiagGate = {
  enabled: false,
  remaining_seconds: null,
  // Fail closed: without a server answer the switch is not usable.
  can_toggle: false,
  can_read: false,
  logs_url: '',
  loading: false,
  saving: false,
  error_code: '',
  setEnabled: () => {},
};


export function SystemSettingsToggle({
  language = 'en',
  open = false,
  onToggle,
  variant = 'settings',
  panelId,
}) {
  const text = getSystemSettingsText(language);
  return (
    <button
      type="button"
      className={`system-settings-toggle system-settings-toggle-${variant}`}
      data-ui-variant="secondary"
      aria-expanded={open}
      aria-controls={panelId}
      onClick={onToggle}
    >
      <span className="system-settings-toggle-copy">
        <strong>{text.title}</strong>
        <small>{text.hint}</small>
      </span>
      <span className="system-settings-toggle-chevron" aria-hidden="true">{open ? '\u2303' : '\u203a'}</span>
    </button>
  );
}

function desktopStatusText(text,desktop) {
  if (desktop.loading) return text.desktopLoading;
  if (desktop.saving) return text.desktopSaving;
  if (desktop.request_error) return text.desktopSaveFailed;
  if (!desktop.enabled) return text.desktopOff;
  if (desktop.preparing) return text.desktopPreparing;
  if (desktop.ready) return text.desktopReady;
  if (desktop.error_code) return text.desktopEnabledUnavailable;
  return text.desktopOn;
}

export function SystemSettingsPanel({
  language = 'en',
  refreshMode,
  onRefreshModeChange,
  readOnly = false,
  onRetry,
  panelId,
  variant = 'settings',
  desktop,
  sharedToken,
  diag = inertDiagGate,
  herProviders,
  connectionAdminTokens,
  connectionId = '',
  connectionScope = '',
  autoUpdate,
  memoryTarget,
  autoDraftReply = null,
  onOpenCallSettings = null,
  hubManaged = false,
}) {
  const text = getSystemSettingsText(language);
  const value = normalizeRefreshMode(refreshMode);
  // `readOnly` here only means the page is showing a cached view (offline) or
  // needs a sign-in. It is not permission: saving a token, choosing a refresh
  // mode or setting the upgrade window is Workbench-local work and stays
  // possible. The switches that truly need the instance are gated by what the
  // server answers (env_locked, can_manage, can_toggle) and say why.
  const desktopDisabled=desktop.loading || desktop.saving;
  const diagDisabled=diag.loading || diag.saving || !diag.can_toggle;
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    if (retrying || typeof onRetry !== 'function') return;
    setRetrying(true);
    try { await onRetry(); } finally { setRetrying(false); }
  };
  return (
    <div id={panelId} className={`system-settings-panel system-settings-panel-${variant}`}>
      {readOnly ? (
        <div className="system-settings-readonly-notice" role="status">
          <p>{text.settingsReadOnlyNotice}</p>
          {typeof onRetry === 'function' ? (
            <button
              type="button"
              data-ui-variant="secondary"
              disabled={retrying}
              onClick={() => void retry()}
            >
              {retrying ? text.settingsRetryBusy : text.settingsRetry}
            </button>
          ) : null}
        </div>
      ) : null}
      <label className="system-settings-field" htmlFor={`${panelId}-refresh-mode`}>
        <span>{text.refreshMode}</span>
        <select
          id={`${panelId}-refresh-mode`}
          value={value}
          onChange={(event) => onRefreshModeChange?.(normalizeRefreshMode(event.target.value))}
        >
          {REFRESH_MODE_IDS.map((mode) => (
            <option key={mode} value={mode}>{text[mode]}</option>
          ))}
        </select>
      </label>
      <p className="system-settings-mode-hint">{text[`${value}Hint`]}</p>
      {!hubManaged ? (
        <>
          <div className="system-settings-field system-settings-desktop-field">
            <span className="system-settings-desktop-copy">
              <strong>{text.desktopAccess}</strong>
              <small>{text.desktopAccessHint}</small>
            </span>
            <label className="system-settings-switch">
              <input type="checkbox" role="switch"
                aria-label={text.desktopAccess}
                checked={desktop.enabled}
                disabled={desktopDisabled}
                onChange={event => void desktop.setEnabled(event.target.checked)} />
              <span aria-hidden="true" />
            </label>
          </div>
          <p className={`system-settings-mode-hint${desktop.request_error ? ' is-error' : ''}`}
            role="status">{desktopStatusText(text,desktop)}</p>
        </>
      ) : null}
      <div className="system-settings-field system-settings-desktop-field">
        <span className="system-settings-desktop-copy">
          <strong>{text.diagGate}</strong>
          <small>{text.diagGateHint}</small>
        </span>
        <label className="system-settings-switch">
          <input type="checkbox" role="switch"
            aria-label={text.diagGate}
            checked={diag.enabled}
            disabled={diag.loading || diag.saving || !diag.can_toggle}
            onChange={event => void diag.setEnabled(event.target.checked)} />
          <span aria-hidden="true" />
        </label>
      </div>
      <p className={`system-settings-mode-hint${diag.error_code ? ' is-error' : ''}`} role="status">
        {diagGateStatusText(text, diag)}
      </p>
      {diag.enabled && diag.logs_url ? (
        <p className="system-settings-mode-hint">
          <a href={diag.logs_url} target="_blank" rel="noreferrer">{text.diagGateLogs}</a>
        </p>
      ) : null}
      {typeof onOpenCallSettings === 'function' ? (
        <div className="system-settings-field system-settings-call-entry">
          <span className="system-settings-desktop-copy">
            <strong>{text.callSettingsTitle}</strong>
            <small>{text.callSettingsHint}</small>
          </span>
          <span className="system-settings-call-entry-actions">
            <button type="button" data-ui-variant="secondary" data-testid="call-settings-phone"
              onClick={() => onOpenCallSettings('phone')}>{text.callSettingsPhone}</button>
            <button type="button" data-ui-variant="secondary" data-testid="call-settings-translate"
              onClick={() => onOpenCallSettings('translate')}>{text.callSettingsTranslate}</button>
            <button type="button" data-ui-variant="secondary" data-testid="call-settings-call"
              onClick={() => onOpenCallSettings('call')}>{text.callSettingsVideo}</button>
          </span>
        </div>
      ) : null}
      {autoDraftReply ? (
        <AutoDraftReplySettings language={language} settings={autoDraftReply} />
      ) : null}
      {memoryTarget ? <MemoryPortability language={language} connectionId={connectionId}
        connectionScope={connectionScope} {...memoryTarget} disabled={readOnly || memoryTarget.disabled} /> : null}
      <GroupSourceSettings
        language={language}
        connectionId={connectionId}
        connectionScope={connectionScope}
      />
      <SharedTokenSettings language={language} settings={sharedToken} />
      {connectionAdminTokens ? (
        <ConnectionAdminTokenSettings
          language={language}
          settings={connectionAdminTokens}
          connectionId={connectionId}
        />
      ) : null}
      {herProviders ? (
        <HerProviderSettings language={language} settings={herProviders} />
      ) : null}
      {!hubManaged && autoUpdate ? (
        <AutoUpdateWindowSettings language={language} settings={autoUpdate} />
      ) : null}
      {!hubManaged ? (
        <RuntimeSettingsPanel language={language} connectionId={connectionId} connectionScope={connectionScope} />
      ) : null}
    </div>
  );
}

export default function SystemSettings({
  language = 'en',
  refreshMode,
  onRefreshModeChange,
  readOnly = false,
  presentation = 'settings',
  defaultOpen = false,
  connectionId = '',
  connectionScope = '',
  memoryTarget,
  onCatalogueRefresh = null,
  onOpenCallSettings = null,
  hubManaged = false,
}) {
  const [open, setOpen] = useState(defaultOpen);
  const desktop=useRemoteDesktopSettings();
  const sharedToken=useSharedTokenSettings();
  const connectionAdminTokens=useConnectionAdminTokens();
  const diag=useDiagLogGate();
  // The automatic-upgrade window is a Workbench-wide setting: it is read only
  // while the panel is open, so a closed panel never polls the server.
  const autoUpdate=useAutoUpdateWindow({ enabled: open && !hubManaged });
  const herProviders=useHerProviderSettings({
    connectionId, connectionScope, enabled: open, onCatalogueRefresh,
  });
  const autoDraftReply=useAutoDraftReplySettings({ enabled: open && !hubManaged });
  const panelId = `system-settings-panel-${presentation}`;
  // "Retry" re-reads every settings source instead of asking for a full page
  // reload: the page is fine, one (or more) reads were not.
  const retryReads = async () => {
    await Promise.allSettled([
      sharedToken.refresh?.(),
      desktop.reload?.(),
      diag.reload?.(),
      connectionAdminTokens.refresh?.(),
      autoUpdate.refresh?.(),
      herProviders.refresh?.(),
      autoDraftReply.refresh?.(),
    ]);
  };
  return (
    <section className={`system-settings-collapsible system-settings-${presentation}`}>
      <SystemSettingsToggle
        language={language}
        variant={presentation}
        open={open}
        onToggle={() => setOpen((current) => !current)}
        panelId={panelId}
      />
      {open ? <SystemSettingsPanel
        language={language}
        refreshMode={refreshMode}
        onRefreshModeChange={onRefreshModeChange}
        readOnly={readOnly}
        onRetry={retryReads}
        panelId={panelId}
        variant={presentation}
        connectionScope={connectionScope}
        desktop={desktop}
        sharedToken={sharedToken}
        connectionAdminTokens={connectionAdminTokens}
        connectionId={connectionId}
        diag={diag}
        herProviders={herProviders}
        autoUpdate={autoUpdate}
        memoryTarget={memoryTarget}
        autoDraftReply={autoDraftReply}
        onOpenCallSettings={onOpenCallSettings}
        hubManaged={hubManaged}
      /> : null}
    </section>
  );
}
