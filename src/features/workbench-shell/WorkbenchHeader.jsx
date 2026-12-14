import { useEffect, useState } from 'react';
import { useHeightFold } from './useHeightFold.js';
import { fileShareText } from '../fileshare/fileShareText.js';
import { remoteDesktopText } from '../remote-desktop/remoteDesktopText.js';
import { getBlackboardText } from '../blackboard/blackboardText.js';
import { getSupervisionText } from '../supervision/supervisionText.js';
import { syncBrowserBranding } from './browserBranding.js';
import { normalizeWorkbenchTheme } from '../../themePreference.js';
import { WORKBENCH_THEME_CATALOG, workbenchThemeMetadata } from '../../themeCatalog.js';
import HashiRemoteDiagnostics from './HashiRemoteDiagnostics.jsx';
import { resolveHubPortalUrl } from '../workbench-runtime/hubPreferences.js';
import {
  backendConnectionOptionDisabled,
  backendConnectionDisplayName,
  backendConnectionSelectable,
  backendConnectionSelectorDisabled,
  backendConnectionStatusText,
} from './hashiConnectionPresentation.js';

export { default as SystemSettings } from './SystemSettings.jsx';

/** Shared desktop header / mobile Settings, using the same controller actions. */
export default function WorkbenchHeader({
  hashi, hashiSelecting, language, layout, onLanguageChange, onLayoutChange,
  onHashiConnectionChange, onThemeChange, system, theme, ui,
  mobile = false, hidden = false, mobileText = {}, onOpenAgentManagement,
  experienceSettings = null,
  showInactiveAgents = true, onShowInactiveAgentsChange, readOnly = false,
  hubManaged = false,
  hubPortalUrl = null,
}) {
  useEffect(() => {
    syncBrowserBranding(theme, document, import.meta.env?.BASE_URL || '/');
  }, [theme]);
  // The shell chrome folds only on genuinely short windows so the conversation
  // keeps room; the toggle renders only in short-window mode.
  const [detailsOpen, setDetailsOpen, isShortWindow] = useHeightFold();
  // Ignored instances are saved with `enabled: false`. They stay out of the
  // switcher as pickable targets (the active one stays so the select can still
  // show its value), but the diagnostics panel keeps the full list: that is
  // where an ignored instance is listed in the folded group and can be restored.
  const backendConnections = backendConnectionSelectable(hashi?.connections, hashi?.active_connection);
  const hasEnabledBackend = backendConnections.some((item) => item.enabled);
  const activeBackendConnection = backendConnections.find(
    (connection) => connection.id === hashi?.active_connection,
  );
  const activeBackendStatus = activeBackendConnection
    ? backendConnectionStatusText(activeBackendConnection, ui)
    : '';
  const backendSelectorDisabled = backendConnectionSelectorDisabled({
    onChange: onHashiConnectionChange,
    selecting: hashiSelecting,
    connections: backendConnections,
  });
  const bridgeDegraded = system?.bridge?.connection_status === 'degraded';
  const bridgeOnline = system?.bridge?.online === true;
  const selectedThemeLabel = ui[workbenchThemeMetadata(theme).labelKey] || theme;
  const sharedFiles=fileShareText(language);
  const remoteDesktop=remoteDesktopText(language);
  const blackboardCopy=getBlackboardText(language);
  const supervisionCopy=getSupervisionText(language);
  const fileShareEntry=<button type="button" data-ui-variant="secondary" data-testid="fileshare-navigation"
    className={mobile ? 'workbench-fileshare-entry mobile-agent-management-link' : 'workbench-fileshare-entry'}
    aria-label={sharedFiles.title} onClick={()=>onLayoutChange('fileshare')}>
    {mobile ? <><span className="mobile-agent-management-copy"><strong>{sharedFiles.title}</strong><small>{sharedFiles.hint}</small></span>
      <span aria-hidden="true">›</span></> : sharedFiles.title}
  </button>;
  const isHubManaged = Boolean(hubManaged || system?.hub_managed);
  const resolvedHubPortalUrl = resolveHubPortalUrl({
    hubManaged: isHubManaged,
    serverUrl: hubPortalUrl ?? system?.hub_portal_url ?? null,
  });
  const hubReturnLabel = ui.returnToHashiHub || 'Return to HASHI Hub';
  const hubReturnMobileEntry = resolvedHubPortalUrl ? (
    <a
      href={resolvedHubPortalUrl}
      rel="noopener noreferrer"
      data-ui-variant="secondary"
      data-testid="hub-return-mobile-link"
      className="workbench-hub-return-mobile-entry mobile-agent-management-link"
      aria-label={hubReturnLabel}
      title={hubReturnLabel}
    >
      <span className="mobile-agent-management-copy">
        <strong>← HASHI Hub</strong>
        <small>{hubReturnLabel}</small>
      </span>
      <span aria-hidden="true">›</span>
    </a>
  ) : null;
  const remoteDesktopEntry = isHubManaged ? null : <button type="button" data-ui-variant="secondary" data-testid="remote-desktop-navigation"
    className="workbench-remote-entry mobile-agent-management-link"
    aria-label={remoteDesktop.title} onClick={()=>onLayoutChange('remote-desktop')}>
    <span className="mobile-agent-management-copy"><strong>{remoteDesktop.title}</strong><small>{remoteDesktop.hint}</small></span>
    <span aria-hidden="true">›</span>
  </button>;
  const blackboardEntry=<button type="button" data-ui-variant="secondary" data-testid="blackboard-navigation"
    className="workbench-blackboard-entry mobile-agent-management-link"
    aria-label={ui.layoutBlackboard} onClick={()=>onLayoutChange('blackboard')}>
    <span className="mobile-agent-management-copy"><strong>{ui.layoutBlackboard}</strong><small>{blackboardCopy.navigationHint}</small></span>
    <span aria-hidden="true">&#8250;</span>
  </button>;
  const supervisionEntry=<button type="button" data-ui-variant="secondary" data-testid="supervision-navigation"
    className="workbench-supervision-entry mobile-agent-management-link"
    aria-label={ui.layoutSupervision} onClick={()=>onLayoutChange('supervision')}>
    <span className="mobile-agent-management-copy"><strong>{ui.layoutSupervision}</strong><small>{supervisionCopy.navigationHint}</small></span>
    <span aria-hidden="true">&#8250;</span>
  </button>;
  const diagnostics=<HashiRemoteDiagnostics
    connections={hashi?.connections}
    activeConnectionId={hashi?.active_connection || ''}
    connectivityRefresh={system ?? null}
    connectivityVisible={!hidden}
    language={language}
    ui={ui}
  />;
  return (
    <header hidden={hidden} className={mobile ? 'mobile-settings' : 'wb-head'} data-details={mobile || detailsOpen ? 'open' : 'closed'}>
      {mobile ? <h1>{mobileText.settings}</h1> : null}
      <div className="header-brand">
        <div className="header-logo">
          <span className="logo-text">HASHI</span>
          <span className="edition-mark" aria-label={ui.brandName}>{ui.workbenchEdition}</span>
          <span className="brand-bridge-status" role="status"
            aria-label={bridgeOnline ? ui.bridgeOnline : ui.bridgeOffline}
            title={bridgeOnline ? ui.bridgeOnline : ui.bridgeOffline}>
            <span className={`status-dot ${bridgeDegraded ? 'yellow' : bridgeOnline ? 'green' : 'red'}`} />
          </span>
        </div>
        {!mobile && isShortWindow ? (
          <button
            type="button"
            className="header-details-toggle"
            data-testid="header-details-toggle"
            data-ui-variant="quiet"
            aria-expanded={detailsOpen}
            aria-label={detailsOpen ? ui.collapseMessage : ui.expandMessage}
            title={detailsOpen ? ui.collapseMessage : ui.expandMessage}
            onClick={() => setDetailsOpen((open) => !open)}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" className="header-details-toggle-icon">
              <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        ) : null}
      </div>
      {mobile ? (
        <button
          className="mobile-agent-management-link"
          type="button"
          data-ui-variant="secondary"
          disabled={readOnly}
          onClick={onOpenAgentManagement}
          title={mobileText.agentManagementHint}
        >
          <span className="mobile-agent-management-copy">
            <strong>{mobileText.agentManagement}</strong>
            <small>{mobileText.agentManagementHint}</small>
          </span>
          <span aria-hidden="true">›</span>
        </button>
      ) : null}
      {mobile ? <>{hubReturnMobileEntry}{fileShareEntry}{remoteDesktopEntry}{blackboardEntry}{supervisionEntry}</> : null}
      <div className="header-right">
        <div className="metrics">
          {!mobile && resolvedHubPortalUrl ? (
            <a
              href={resolvedHubPortalUrl}
              rel="noopener noreferrer"
              className="metric-chip workbench-hub-return-pill"
              data-testid="hub-return-pill"
              aria-label={hubReturnLabel}
              title={hubReturnLabel}
            >
              <span aria-hidden="true">←</span>
              <span>HASHI Hub</span>
            </a>
          ) : null}
          {/* Diagnostics never depends on a live connection: any saved or
              discovered instance can be inspected, online or offline, without
              switching the current Backend. Available on desktop and mobile.
              The Backend selector and this entry are one control group
              (`hashi-backend-group`): on desktop they share the metrics row and
              wrap together, and on mobile the entry stays inside the Backend
              card and attaches to the field's trailing edge, so neither form
              strands it on an unrelated row. */}
          <span className="hashi-backend-group">
            <span className="metric-chip theme-chip hashi-connection-chip">
              <label htmlFor="hashi-connection-select">{ui.hashiConnectionLabel}</label>
              <select
                id="hashi-connection-select"
                className="theme-select"
                value={hashi?.active_connection || ''}
                disabled={backendSelectorDisabled}
                onChange={(event) => onHashiConnectionChange?.(event.target.value)}
                title={activeBackendStatus
                  ? `${ui.hashiConnectionTitle} — ${activeBackendStatus}`
                  : ui.hashiConnectionTitle}
              >
                {!hasEnabledBackend ? <option value="">{ui.hashiOffline}</option> : null}
                {backendConnections.map((connection) => (
                  <option key={connection.id} value={connection.id} disabled={backendConnectionOptionDisabled(connection)}>
                    {backendConnectionDisplayName(connection)}
                    {backendConnectionStatusText(connection, ui)
                      ? ` — ${backendConnectionStatusText(connection, ui)}` : ''}
                  </option>
                ))}
              </select>
              {mobile ? diagnostics : null}
            </span>
            {mobile ? null : diagnostics}
          </span>
          {layout !== 'simple' ? <span className="metric-chip theme-chip">
            <label htmlFor="theme-select">{ui.themeLabel}</label>
            <select id="theme-select" className="theme-select theme-style-select" value={theme}
              dir="auto" title={selectedThemeLabel}
              onChange={(event) => onThemeChange(normalizeWorkbenchTheme(event.target.value))}>
              {WORKBENCH_THEME_CATALOG.map(({ id, labelKey }) => (
                <option key={id} value={id} dir="auto">{ui[labelKey]}</option>
              ))}
            </select>
          </span> : null}
          {!mobile ? <span className="metric-chip theme-chip">
            <label htmlFor="layout-select">{mobile ? mobileText.desktopLayout : ui.layoutLabel}</label>
            <select id="layout-select" className="theme-select" value={layout}
              onChange={(event) => onLayoutChange(event.target.value)}>
              <option value="telegram">{ui.layoutTelegram}</option>
              <option value="canvas">{ui.layoutCanvas}</option>
              <option value="minato">{ui.layoutMinato}</option>
              <option value="blackboard">{ui.layoutBlackboard}</option>
                <option value="supervision">{ui.layoutSupervision}</option>
              {!isHubManaged ? <option value="remote-desktop">{remoteDesktopText(language).title}</option> : null}
              <option value="fileshare">{fileShareText(language).title}</option>
              <option value="workspace">{ui.layoutWorkspace}</option>
            </select>
          </span> : null}
          <span className="metric-chip language-chip">
            <label htmlFor="lang-select">{mobile ? mobileText.language : '🌐'}</label>
            <select id="lang-select" className="lang-select" value={language}
              onChange={(event) => onLanguageChange(event.target.value)}>
              <option value="en">{ui.languageEnglish}</option>
              <option value="ja">{ui.languageJapanese}</option>
              <option value="zh-CN">{ui.languageChinese}</option>
              <option value="zh-TW">{ui.languageChineseTraditional}</option>
              <option value="ko">{ui.languageKorean}</option>
              <option value="de">{ui.languageGerman}</option>
              <option value="fr">{ui.languageFrench}</option>
              <option value="ru">{ui.languageRussian}</option>
              <option value="ar">{ui.languageArabic}</option>
            </select>
          </span>
          {mobile ? (
            <span className="metric-chip chat-list-preference-chip">
              <label htmlFor="chat-show-inactive-agents">{ui.chatShowInactiveAgents}</label>
              <input id="chat-show-inactive-agents" type="checkbox" checked={showInactiveAgents}
                onChange={(event) => onShowInactiveAgentsChange?.(event.target.checked)} />
            </span>
          ) : null}
          {!mobile ? experienceSettings : null}
        </div>
      </div>
      {mobile ? experienceSettings : null}
    </header>
  );
}
