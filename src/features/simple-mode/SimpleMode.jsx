import { useEffect, useMemo, useRef, useState } from 'react';
import {
  chooseSimpleAgent,
  persistSimpleAgentPreference,
  persistSimpleTheme,
  readSimpleAgentPreference,
  readSimpleTheme,
} from './simpleModePolicy.js';
import { getSimpleModeText } from './simpleModeText.js';
import { simpleUpgradeText } from './simpleUpgradeText.js';
import { fileShareText } from '../fileshare/fileShareText.js';
import { SimpleWorkspaceChrome } from './SimpleWorkspaceChrome.jsx';
import { workspaceShowsOwnNavigation } from './simpleWorkspaceChrome.js';
import { WORKBENCH_UI_TEXT } from '../workbench-shell/workbenchText.js';

export default function SimpleMode({
  agents,
  activeAgentId,
  language,
  onAgentChange,
  onResolvedAgentChange,
  onLanguageChange,
  hosted: hostedProp = null,
  onSwitchToChat,
  onOpenFileShare,
  onOpenLayout = null,
  renderAgentPanel,
  statusBanner = null,
}) {
  const text = getSimpleModeText(language);
  const [menuOpen, setMenuOpen] = useState(false);
  const [workspaceMenu, setWorkspaceMenu] = useState(null);
  const [browserError, setBrowserError] = useState('');
  const [theme, setTheme] = useState(() => readSimpleTheme());
  const [preferredAgentId, setPreferredAgentId] = useState(() => readSimpleAgentPreference());
  const menuRef = useRef(null);
  const availableAgents = useMemo(
    () => (agents || []).filter((agent) => (agent.isActive ?? agent.is_active ?? true) !== false),
    [agents],
  );
  const selectedAgent = useMemo(
    () => chooseSimpleAgent(availableAgents, preferredAgentId),
    [availableAgents, preferredAgentId],
  );

  useEffect(() => {
    if (!selectedAgent) return;
    if (activeAgentId !== selectedAgent.id) onResolvedAgentChange?.(selectedAgent.id);
  }, [activeAgentId, onResolvedAgentChange, selectedAgent]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const closeOutside = (event) => {
      if (!menuRef.current?.contains(event.target)) setMenuOpen(false);
    };
    const closeEscape = (event) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeEscape);
    };
  }, [menuOpen]);

  const changeAgent = (agentId) => {
    setPreferredAgentId(agentId);
    persistSimpleAgentPreference(agentId);
    onAgentChange?.(agentId);
  };
  const changeTheme = (next) => setTheme(persistSimpleTheme(next));

  const hosted = hostedProp ?? !workspaceShowsOwnNavigation(globalThis.window);
  const ui = WORKBENCH_UI_TEXT[language] || WORKBENCH_UI_TEXT.en;
  const invokeWorkspaceAction = (action) => {
    setMenuOpen(false);
    workspaceMenu?.[action]?.();
  };

  return (
    <main className={`simple-mode simple-theme-${theme} theme-${theme}`} aria-label={text.layoutName}>
      {statusBanner}
      <section className="simple-stage">
      {browserError ? <p role="alert">{browserError}</p> : null}
      <div className="simple-menu-anchor" ref={menuRef}>
        <button
          type="button"
          className="simple-menu-button"
          aria-label={menuOpen ? text.closeMenu : text.menu}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
            strokeLinecap="round" aria-hidden="true">
            <path d="M5 7h14M5 12h14M5 17h14" />
          </svg>
        </button>
        {menuOpen ? (
          <div className="simple-menu" role="dialog" aria-label={text.menu}>
            <strong className="simple-menu-title">{text.menu}</strong>
            <div className="simple-menu-preferences">
            <label className="simple-menu-setting">
              <span>{text.assistant}</span>
              <select value={selectedAgent?.id || ''} disabled={!availableAgents.length}
                onChange={(event) => changeAgent(event.target.value)}>
                {!availableAgents.length ? <option value="">{text.noAssistant}</option> : null}
                {availableAgents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.displayName || agent.display_name || agent.name || agent.id}
                  </option>
                ))}
              </select>
            </label>
            </div>
            <div className="simple-menu-actions">
              {onOpenFileShare ? <button type="button" onClick={()=>{
                setMenuOpen(false); onOpenFileShare();
              }}><span>{fileShareText(language).title}</span><span aria-hidden="true">›</span></button> : null}
              {hosted && workspaceMenu ? <button type="button" data-simple-menu-sessions="" onClick={() => {
                setMenuOpen(false); invokeWorkspaceAction('sessions');
              }}><span>{ui.chats}</span><span aria-hidden="true">›</span></button> : null}
              {workspaceMenu ? (
                <>
                  <button type="button" onClick={() => invokeWorkspaceAction('archived')}>
                    <span>{text.archived}</span><span aria-hidden="true">›</span>
                  </button>
                  <button type="button" onClick={() => invokeWorkspaceAction('browser')}>
                    <span>{text.browser}</span><span aria-hidden="true">›</span>
                  </button>
                </>
              ) : typeof globalThis.hashiDesktop?.openBrowser === 'function' ? (
                <button type="button" onClick={async () => {
                  setMenuOpen(false);
                  setBrowserError('');
                  try {
                    const result = await globalThis.hashiDesktop.openBrowser();
                    if (result?.ok !== true) setBrowserError(simpleUpgradeText(language).browserUnavailable);
                  } catch {
                    setBrowserError(simpleUpgradeText(language).browserUnavailable);
                  }
                }}><span>{text.browser}</span><span aria-hidden="true">›</span></button>
              ) : null}
              <button type="button" onClick={() => {
                setMenuOpen(false);
                onSwitchToChat?.(selectedAgent?.id || null);
              }}>
                <span>{text.switchToChat}</span><span aria-hidden="true">›</span>
              </button>
            </div>
          </div>
        ) : null}
      </div>
        {selectedAgent
          ? renderAgentPanel?.(selectedAgent, text, theme, setWorkspaceMenu, {
            setTheme: changeTheme,
            setLanguage: onLanguageChange,
          })
          : (
            <>
              {/* No assistant must not be a dead end: the way out of Simple
                  Mode is not about the agent list, so it renders here too. */}
              <SimpleWorkspaceChrome
                language={language}
                hosted={hosted}
                onOpenLayout={onOpenLayout}
              />
              <p className="simple-no-assistant" role="status">{text.noAssistant}</p>
            </>
          )}
      </section>
    </main>
  );
}
