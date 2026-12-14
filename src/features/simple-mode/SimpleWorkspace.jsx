import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { groupConversationsByDate, simpleRequest } from './simpleUpgradeApi.js';
import { simpleUpgradeText, formatSessionTitle } from './simpleUpgradeText.js';
import SimpleSettings, { simpleSettingsPageInfo } from './SimpleSettings.jsx';
import { filterCommandMenu } from '../command-menu/commandMenuPolicy.js';
import { ChatSearchClient } from '../chat-search/chatSearchClient.js';
import { HighlightedText, searchTimestamp } from '../chat-search/SearchPanel.jsx';
import { SearchHistory } from '../chat-search/SearchHistory.jsx';
import { searchErrorText, searchText } from '../chat-search/searchText.js';
import { SEARCH_QUERY_LIMIT } from '../../../shared/chat_search.js';
import './simpleUpgrade.css';
import { assertConversationScope, conversationScopeMatches, projectConversationState } from '../workbench-runtime/conversationScopePolicy.js';
import { SimpleWorkspaceChrome } from './SimpleWorkspaceChrome.jsx';
import { workspaceShowsOwnNavigation } from './simpleWorkspaceChrome.js';

function sessionTargetFromState(state) {
  return state?.sessionId && Number.isSafeInteger(state?.contextGeneration)
    ? { sessionId: state.sessionId, contextGeneration: state.contextGeneration }
    : null;
}

/** UI metadata only; messages, selection and runtime all remain in HASHI. */
export function SimpleWorkspace({
  controller,
  agent,
  children,
  onBusyChange,
  onMenuActionsChange,
  simpleTheme = 'bright',
  onSimpleThemeChange = null,
  onLanguageChange = null,
  onOpenLayout = null,
}) {
  const text = simpleUpgradeText(controller.language);
  const configuredConnection = controller.hashi.connections?.find(c => c.id === controller.hashi.active_connection);
  const connection = useMemo(() => configuredConnection ? ({
    ...configuredConnection,
    authorization_namespace: configuredConnection.authorization_namespace
      || controller.hashi.authorization_namespace || '',
    authenticated_instance_id: configuredConnection.authenticated_instance_id
      || controller.hashi.authenticated_instance_id || '',
    connection_epoch: configuredConnection.connection_epoch
      ?? controller.hashi.connection_epoch,
  }) : null, [configuredConnection, controller.hashi.authorization_namespace,
    controller.hashi.authenticated_instance_id, controller.hashi.connection_epoch]);
  const state = controller.stateMap[agent.id] || {};
  const connectionId = connection?.id || '';
  const connectionUrl = connection?.remote_url || '';
  const scope = `${connectionId}|${connectionUrl}|${connection?.authorization_namespace || ''}`
    + `|${connection?.authenticated_instance_id || ''}|${connection?.connection_epoch ?? ''}|${agent.id}`;
  const scopeRef = useRef({ key: scope });
  if (scopeRef.current.key !== scope) scopeRef.current = { key: scope };
  const scopeToken = scopeRef.current;
  const searchClient = useMemo(
    () => new ChatSearchClient({ connectionId }),
    [connectionId, connectionUrl],
  );
  const searchState = useSyncExternalStore(
    searchClient.subscribe,
    searchClient.getSnapshot,
    searchClient.getSnapshot,
  );
  const searchUi = searchText(controller.language);
  const controllerRef = useRef(controller);
  controllerRef.current = controller;
  const mounted = useRef(true);
  const loadSequence = useRef(0);
  const operationSequence = useRef(0);
  const navigationSequence = useRef(0);
  const busyRef = useRef(false);
  const navigatingRef = useRef(false);
  const pendingSendTarget = useRef(null);
  const pendingSessionCreation = useRef(null);
  const isCurrent = () => mounted.current && scopeRef.current === scopeToken;

  const [rows, setRows] = useState([]);
  const [selectedSession, setSelectedSession] = useState(() => sessionTargetFromState(state));
  const [busy, setBusy] = useState(false);
  const [navigating, setNavigating] = useState(false);
  const [error, setError] = useState('');
  const [drawer, setDrawer] = useState(false);
  const [panel, setPanel] = useState('');
  const [settingsPage, setSettingsPage] = useState('home');
  const settingsBodyRef = useRef(null);
  const menuActionsRef = useRef(null);
  const [confirmAction, setConfirmAction] = useState(null);
  const [debugSettingsVisible, setDebugSettingsVisible] = useState(() => {
    try { return globalThis.localStorage?.getItem('hashi.workbench.simple.debug-settings') === '1'; }
    catch { return false; }
  });
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const [desktop, setDesktop] = useState(null);
  const [showArchived, setShowArchived] = useState(false);
  const [sessionMenu, setSessionMenu] = useState(null);
  const [rename, setRename] = useState(null);
  const [limited, setLimited] = useState(false);

  const native = globalThis.hashiDesktop;
  const nativeUnavailable = globalThis.hashiWorkbench ? text.nativeUnavailable : text.nativeOnly;
  const componentMessage = (details, component = '') => {
    const hint = details?.recovery_hint || details?.recoveryHint || '';
    const status = details?.component_status || details?.status || '';
    if (hint === 'reinstall_workbench' || status === 'invalid_manifest') return text.componentPackageRepair;
    if (status === 'wrong_revision' || hint === 'align_submodule_pin') return text.componentWrongRevision;
    if (status === 'missing' || hint === 'run_git_submodule_init') return text.componentMissingDeveloper;
    if (status === 'incomplete' || hint === 'stage_components_again' || hint === 'rebuild_staged_components') {
      return text.componentIncompleteDeveloper;
    }
    return component === 'companion' ? text.companionUnavailable
      : component === 'browser' ? text.browserUnavailable
        : text.componentsMissing;
  };
  const nativeError = err => {
    const result = err?.desktopResult || {};
    const code = String(result.error_code || err?.cause || err?.message || '');
    if (code === 'companion_not_running') {
      return text.resetRequiresCompanion;
    }
    // Desktop-only capabilities answer with their own reason: a person on
    // macOS or without notification support learns why, instead of a generic
    // permission error.
    if (code === 'desktop_notification_unsupported') return text.notificationsUnsupported;
    if (code === 'desktop_notifications_disabled') return text.notificationsOff;
    if (code === 'desktop_captions_unavailable') return text.captionsUnavailable;
    if (code === 'worker_context_required') return text.workerContextRequired;
    if (code === 'worker_instance_mismatch') return text.workerInstanceMismatch;
    if (code.startsWith('worker_')) return text.workerConfigInvalid;
    if (code.includes('component') || result.recovery_hint || result.component_status) {
      const component = code.includes('companion') ? 'companion' : code.includes('browser') ? 'browser' : '';
      return componentMessage(result, component);
    }
    return text.permission;
  };
  const openPanel = next => { setError(''); setConfirmAction(null); setPanel(next); };
  const openSettings = () => { setSettingsPage('home'); openPanel('settings'); };

  useEffect(() => {
    if (panel === 'settings' && settingsBodyRef.current) settingsBodyRef.current.scrollTop = 0;
  }, [panel, settingsPage]);
  const openBrowser = () => {
    if (typeof native?.openBrowser !== 'function') {
      setError(nativeUnavailable);
      return;
    }
    if (desktop?.browser?.available !== true) {
      setError(componentMessage(desktop?.components, 'browser'));
      return;
    }
    operation(async () => {
      const result = await native.openBrowser();
      // The window opens in the main process. Read the snapshot back so the page
      // stops saying "not open" even on a host that does not push state.
      if (result?.ok !== false) {
        const next = await readDesktopState();
        if (next && isCurrent()) setDesktop(next);
      }
      return result;
    });
  };

  menuActionsRef.current = {
    archived: () => operation(openArchived),
    browser: openBrowser,
    // In a hosted page the chrome drawer toggle is hidden, so the session list
    // is opened from here instead of drawing a second hamburger.
    sessions: () => setDrawer((open) => !open),
  };
  useEffect(() => {
    if (!onMenuActionsChange) return undefined;
    const bridge = {
      archived: () => menuActionsRef.current?.archived?.(),
      browser: () => menuActionsRef.current?.browser?.(),
      sessions: () => menuActionsRef.current?.sessions?.(),
    };
    onMenuActionsChange(bridge);
    return () => onMenuActionsChange(null);
  }, [onMenuActionsChange]);
  const commands = filterCommandMenu(controller.commandMap[agent.id] || [], '');

  const load = useCallback(async (options = {}) => {
    const sequence = ++loadSequence.current;
    const archiveQuery = options.includeArchived === true ? '?include_archived=1' : '';
    const result = await simpleRequest(
      connection,
      `/sessions/${encodeURIComponent(agent.id)}${archiveQuery}`,
    );
    const sessions = result.sessions || [];
    const isLatest = () => mounted.current
      && scopeRef.current === scopeToken
      && loadSequence.current === sequence;
    if (isLatest()) {
      setRows(sessions);
      setLimited(result.possibly_truncated);
    }
    if (!isLatest()) return result;

    const inList = target => {
      if (!target) return false;
      const row = sessions.find(item => item.session_id === target.sessionId);
      if (row) return row.status !== 'archived';
      return result.possibly_truncated === true;
    };
    const activeController = controllerRef.current;
    let target = sessionTargetFromState(options.preferredTarget)
      || sessionTargetFromState(activeController.stateMap[agent.id]);
    if (!inList(target)) target = null;
    const primaryId = String(result.primary?.session_id || '');
    const primaryIsValid = primaryId
      && sessions.some(row => row.session_id === primaryId && row.status !== 'archived');
    if (!target && options.restorePrimary !== false && primaryIsValid) {
      const adopted = await activeController.selectConversationSession(agent.id, primaryId);
      if (!isLatest()) return result;
      target = sessionTargetFromState(adopted);
      if (!inList(target)) throw new Error(text.switchFailed);
    }
    if (isLatest()) setSelectedSession(target);
    return result;
  }, [scopeToken, agent.id]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; loadSequence.current++; operationSequence.current++; navigationSequence.current++; };
  }, []);

  useEffect(() => {
    if (connectionId) searchClient.open(agent.id);
    else searchClient.suspend();
    return () => searchClient.destroy();
  }, [searchClient, connectionId, agent.id]);

  useEffect(() => {
    busyRef.current = false;
    operationSequence.current++;
    navigatingRef.current = false;
    navigationSequence.current++;
    setRows([]);
    setSelectedSession(sessionTargetFromState(controller.stateMap[agent.id]));
    pendingSendTarget.current = null;
    pendingSessionCreation.current = null;
    searchClient.setQuery('');
    setError('');
    setDrawer(false);
    setBusy(false);
    setNavigating(false);
    setPanel('');
    setConfirmAction(null);
    setDesktop(null);
    setShowArchived(false);
    setSessionMenu(null);
    setLimited(false);
    setRename(null);
    let cancelled = false;
    load().catch(e => { if (!cancelled && isCurrent()) setError(e.message); });
    return () => { cancelled = true; };
  }, [load, searchClient]);

  useEffect(() => {
    const controllerTarget = sessionTargetFromState(state);
    if (!controllerTarget) return;
    setSelectedSession(previous => (
      previous?.sessionId === controllerTarget.sessionId
        && previous?.contextGeneration === controllerTarget.contextGeneration
        ? previous
        : controllerTarget
    ));
  }, [state.sessionId, state.contextGeneration]);

  useEffect(() => {
    onBusyChange?.(busy);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);

  useEffect(() => {
    let cancelled = false;
    if (typeof native?.getState === 'function') {
      native.getState().then(result => {
        requireNativeSuccess(result);
        if (!cancelled && isCurrent()) setDesktop(result);
      }).catch(e => {
        if (!cancelled && isCurrent() && panelRef.current === 'settings') setError(nativeError(e));
      });
    } else {
      setDesktop(null);
    }
    return () => { cancelled = true; };
  }, [native, scopeToken]);

  // The desktop host owns the browser window, its PIN lock and Agent takeover.
  // Subscribe so Settings stays current while the person is looking at it
  // instead of showing the state from the moment the panel was mounted.
  useEffect(() => {
    if (typeof native?.onState !== 'function') return undefined;
    const unsubscribe = native.onState(next => {
      if (next && next.ok !== false && isCurrent()) setDesktop(next);
    });
    return typeof unsubscribe === 'function' ? unsubscribe : undefined;
  }, [native, scopeToken]);

  useEffect(() => {
    const refreshVisibleSessions = () => {
      // The host can change while this window is in the background (the browser
      // PIN auto-locks after 15 minutes): re-read instead of trusting an old push.
      void readDesktopState().then(next => { if (next && isCurrent()) setDesktop(next); });
      if (busyRef.current || !connection || document.visibilityState === 'hidden') return;
      load({ includeArchived: showArchived, restorePrimary: false })
        .catch(e => { if (isCurrent()) setError(e.message); });
    };
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') refreshVisibleSessions();
    };
    window.addEventListener('focus', refreshVisibleSessions);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', refreshVisibleSessions);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [connection, load, showArchived, scopeToken]);

  useEffect(() => {
    if (!sessionMenu) return undefined;
    const closeMenu = event => {
      if (event.key === 'Escape'
        || (event.type === 'pointerdown' && !event.target.closest?.('.simple-session-menu-wrap'))) {
        setSessionMenu(null);
      }
    };
    document.addEventListener('keydown', closeMenu);
    document.addEventListener('pointerdown', closeMenu);
    return () => {
      document.removeEventListener('keydown', closeMenu);
      document.removeEventListener('pointerdown', closeMenu);
    };
  }, [sessionMenu]);

  useEffect(() => {
    if (!drawer && !panel) return undefined;
    const previousFocus = document.activeElement;
    const dialog = panel ? document.querySelector('.simple-settings-panel') : null;
    const close = e => {
      if (e.key === 'Escape') { setDrawer(false); setPanel(''); setConfirmAction(null); }
      if (e.key !== 'Tab' || !dialog) return;
      const controls = [...dialog.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]')];
      const first = controls[0], last = controls.at(-1);
      if (e.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
        e.preventDefault(); last?.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
        e.preventDefault(); first?.focus();
      }
    };
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('keydown', close);
      if (panel && previousFocus?.isConnected) previousFocus.focus();
    };
  }, [drawer, panel]);

  async function operation(fn) {
    if (busyRef.current || !isCurrent()) return;
    busyRef.current = true;
    const sequence = ++operationSequence.current;
    const errorPanel = panelRef.current;
    setBusy(true);
    setError('');
    try {
      requireNativeSuccess(await fn());
    } catch (e) {
      if (isCurrent() && operationSequence.current === sequence && panelRef.current === errorPanel) {
        setError(nativeError(e));
      }
    } finally {
      if (isCurrent() && operationSequence.current === sequence) {
        busyRef.current = false;
        setBusy(navigatingRef.current);
      }
    }
  }

  async function navigationOperation(fn) {
    if (navigatingRef.current || !isCurrent()) return;
    navigatingRef.current = true;
    const sequence = ++navigationSequence.current;
    const errorPanel = panelRef.current;
    setNavigating(true);
    setBusy(true);
    setError('');
    try {
      requireNativeSuccess(await fn());
    } catch (e) {
      if (isCurrent() && navigationSequence.current === sequence && panelRef.current === errorPanel) {
        setError(nativeError(e));
      }
    } finally {
      if (isCurrent() && navigationSequence.current === sequence) {
        navigatingRef.current = false;
        setNavigating(false);
        setBusy(busyRef.current);
      }
    }
  }

  function requireNativeSuccess(result) {
    if (result?.ok === false) {
      const error = new Error(text.permission, { cause: result.error_code });
      error.desktopResult = result;
      throw error;
    }
    return result;
  }

  async function select(sessionId) {
    const adopted = await controller.selectConversationSession(agent.id, sessionId);
    if (!isCurrent()) return;
    if (adopted?.sessionId !== sessionId || !Number.isSafeInteger(adopted.contextGeneration)) {
      throw new Error(text.switchFailed);
    }
    const target = { sessionId, contextGeneration: adopted.contextGeneration };
    await load({ preferredTarget: target, restorePrimary: false });
    if (!isCurrent()) return;
    if (isCurrent()) {
      setSelectedSession(target);
      setDrawer(false);
    }
  }

  async function createAndSelectSession() {
    const result = await simpleRequest(connection, '/sessions/' + encodeURIComponent(agent.id), {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (!isCurrent()) throw new Error('simple_scope_changed');
    const adopted = await controller.selectConversationSession(agent.id, result.session.session_id);
    if (
      !isCurrent()
      || adopted?.sessionId !== result.session.session_id
      || !Number.isSafeInteger(adopted.contextGeneration)
    ) {
      throw new Error(text.switchFailed);
    }
    const target = {
      sessionId: result.session.session_id,
      contextGeneration: adopted.contextGeneration,
    };
    setSelectedSession(target);
    void load({ preferredTarget: target, restorePrimary: false }).catch(error => {
      if (isCurrent()) setError(error.message);
    });
    return target;
  }

  async function create() {
    await createAndSelectSession();
  }

  async function openArchived() {
    await load({ includeArchived: true, restorePrimary: false });
    if (!isCurrent()) return;
    setSessionMenu(null);
    searchClient.setQuery('');
    setShowArchived(true);
  }

  function closeArchived() {
    setSessionMenu(null);
    searchClient.setQuery('');
    setShowArchived(false);
  }

  async function currentSession(sessionId) {
    const result = await simpleRequest(
      connection,
      `/sessions/${encodeURIComponent(agent.id)}?include_archived=1`,
    );
    const current = (result.sessions || []).find(row => row.session_id === sessionId);
    if (!current) throw new Error('session_not_found');
    return current;
  }

  async function archiveOrRestore(row) {
    setSessionMenu(null);
    const current = await currentSession(row.session_id);
    const nextStatus = current.status === 'archived' ? 'active' : 'archived';
    await simpleRequest(
      connection,
      `/sessions/${encodeURIComponent(agent.id)}/${encodeURIComponent(current.session_id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          status: nextStatus,
          expected_revision: current.revision,
        }),
      },
    );
    if (!isCurrent()) return;
    if (nextStatus === 'archived' && current.session_id === selectedSession?.sessionId) {
      pendingSendTarget.current = null;
      setSelectedSession(null);
    }
    await load({ includeArchived: showArchived, restorePrimary: false });
  }

  async function ensureSendTarget() {
    if (selectedSession) return selectedSession;
    if (pendingSendTarget.current) return pendingSendTarget.current;
    if (!pendingSessionCreation.current) {
      const attempt = createAndSelectSession();
      pendingSessionCreation.current = attempt;
      attempt.finally(() => {
        if (pendingSessionCreation.current === attempt) pendingSessionCreation.current = null;
      }).catch(() => {});
    }
    const target = await pendingSessionCreation.current;
    pendingSendTarget.current = target;
    return target;
  }

  async function handleSendStarted(selectedAgent, outboundText) {
    const target = await ensureSendTarget();
    assertConversationScope(controller.stateMap[selectedAgent.id], target);
    return controller.prepareOutgoingMessage(selectedAgent, outboundText);
  }

  async function handleSend(selectedAgent, outboundText, uploadFiles, resolvedPathAttachments, options = {}) {
    const target = pendingSendTarget.current || selectedSession || await ensureSendTarget();
    try {
      return await controller.sendMessage(selectedAgent, outboundText, uploadFiles, resolvedPathAttachments, {
        ...options,
        sessionTarget: target,
      });
    } finally {
      if (pendingSendTarget.current === target) pendingSendTarget.current = null;
      void load({
        includeArchived: false,
        preferredTarget: target,
        restorePrimary: false,
      }).catch(error => { if (isCurrent()) setError(error.message); });
    }
  }

  function desktopAction(actionName) {
    return operation(async () => {
      const result = await native.action(actionName);
      requireNativeSuccess(result);
      if (!isCurrent()) return;
      const updated = requireNativeSuccess(await native.getState());
      if (isCurrent()) setDesktop(updated);
    });
  }

  function setDesktopPreference(preferences) {
    return operation(async () => {
      if (typeof native?.setPreferences !== 'function') throw new Error(nativeUnavailable);
      const result = requireNativeSuccess(await native.setPreferences(preferences));
      if (isCurrent()) setDesktop(result);
    });
  }

  // Best effort: used right after an action succeeded, where a failed re-read
  // must not turn a successful open into an error on screen.
  async function readDesktopState() {
    if (typeof native?.getState !== 'function') return null;
    try {
      const result = await native.getState();
      return result?.ok === false ? null : result;
    } catch { return null; }
  }

  function refreshDesktopState() {
    return operation(async () => {
      if (typeof native?.getState !== 'function') throw new Error(nativeUnavailable);
      const result = requireNativeSuccess(await native.getState());
      if (isCurrent()) setDesktop(result);
    });
  }

  function setDebugSettingsPreference(visible) {
    setDebugSettingsVisible(visible);
    try { globalThis.localStorage?.setItem('hashi.workbench.simple.debug-settings', visible ? '1' : '0'); }
    catch { /* A blocked storage backend must not block Settings navigation. */ }
  }

  const sessionGroups = groupConversationsByDate(rows, '', {
    status: showArchived ? 'archived' : 'active',
    selectedSessionId: selectedSession?.sessionId || '',
  });
  const hasVisibleSessions = sessionGroups.some(group => group.conversations.length > 0);
  const searchQuery = searchState.query.trim();
  const searchResults = searchState.results.filter(hit => hit.agent_id === agent.id);
  const sessionRows = new Map(rows.map(row => [row.session_id, row]));
  const searchBusy = ['waiting', 'searching', 'scanning'].includes(searchState.status);
  const simpleSearch = {
    client: searchClient,
    state: searchState,
    select: hit => { void searchClient.select(hit); },
    back: () => searchClient.backToResults(),
    returnCurrent: () => searchClient.setQuery(''),
  };

  const activeSettingsPage = simpleSettingsPageInfo(controller.language, settingsPage);
  return (
    <div className={`simple-workspace ${drawer ? 'drawer-open' : ''}`}>
      <SimpleWorkspaceChrome
        language={controller.language}
        hosted={!workspaceShowsOwnNavigation(globalThis.window)}
        drawerOpen={drawer}
        onToggleDrawer={() => setDrawer(v => !v)}
        onOpenLayout={onOpenLayout}
      />
      {drawer && <button className="simple-drawer-scrim" aria-label={text.close} onClick={() => setDrawer(false)} />}
      <aside className="simple-session-sidebar" aria-label={text.conversations}>
        <div className="simple-sidebar-heading">
          <strong>{showArchived ? text.archived : text.conversations}</strong>
          {showArchived && (
            <button className="simple-sidebar-back" onClick={closeArchived}>← {text.backToChats}</button>
          )}
        </div>
        {!showArchived && (
          <button className="simple-new-chat" disabled={navigating || !connection} onClick={() => navigationOperation(create)}>
            <span aria-hidden="true">＋</span> {text.newChat}
          </button>
        )}
        <input
          type="search"
          aria-label={searchUi.inAgent}
          placeholder={searchUi.inAgent}
          value={searchState.query}
          maxLength={SEARCH_QUERY_LIMIT}
          autoComplete="off"
          spellCheck={false}
          onChange={event => searchClient.setQuery(event.target.value)}
          onCompositionStart={() => searchClient.setComposing(true)}
          onCompositionEnd={() => searchClient.setComposing(false)}
        />
        <nav className="simple-session-list">
          {searchQuery ? (
            <section className="simple-session-group simple-search-results" aria-label={searchUi.messages}>
              <h3>{searchUi.messages}</h3>
              {searchResults.map(hit => {
                const row = sessionRows.get(hit.session_id);
                const displayTitle = row ? formatSessionTitle(row.title, text.newChat) : '';
                const timestamp = searchTimestamp(hit.timestamp, controller.language);
                return (
                  <button
                    type="button"
                    className="simple-search-result"
                    key={hit.result_id}
                    onClick={() => simpleSearch.select(hit)}
                  >
                    {displayTitle ? <strong>{displayTitle}</strong> : null}
                    <span dir="auto"><HighlightedText text={hit.snippet} query={searchState.query} /></span>
                    <small>{[hit.role === 'user' ? searchUi.me : searchUi.agent, timestamp].filter(Boolean).join(' · ')}</small>
                  </button>
                );
              })}
              <p className="simple-muted simple-search-status" role="status" aria-live="polite">
                {searchBusy
                  ? (searchState.search_id
                      ? searchUi.progress.replace('{count}', String(searchState.found_count))
                      : searchUi.searching)
                  : ['error', 'unavailable'].includes(searchState.status)
                    ? searchErrorText(searchState.error, searchUi)
                    : searchState.status === 'ready' && !searchState.found_count
                      ? searchUi.noResults
                      : searchUi.count.replace('{count}', String(searchState.found_count))}
              </p>
              {searchState.coverage && !searchState.coverage.complete && searchState.done ? (
                <small className="simple-search-coverage">{searchUi.partial}</small>
              ) : null}
              {searchState.next_offset != null && searchState.done ? (
                <button
                  type="button"
                  className="simple-search-more"
                  disabled={searchState.loadingMore}
                  onClick={() => void searchClient.loadMore()}
                >
                  {searchUi.more}
                </button>
              ) : null}
            </section>
          ) : sessionGroups.map(group => (
            <section className="simple-session-group" key={group.key}>
              <h3>{text[group.key]}</h3>
              {group.conversations.map(row => {
                const displayTitle = formatSessionTitle(row.title, text.newChat);
                const menuOpen = sessionMenu?.session_id === row.session_id;
                return (
                  <div className="simple-session-row" key={row.session_id}>
                    <button
                      disabled={navigating || showArchived}
                      aria-current={row.session_id === selectedSession?.sessionId ? 'page' : undefined}
                      title={displayTitle}
                      onClick={() => navigationOperation(() => select(row.session_id))}
                    >
                      {displayTitle}
                    </button>
                    <div className="simple-session-menu-wrap">
                      <button
                        className="simple-session-actions"
                        aria-label={`${text.sessionActions}: ${displayTitle}`}
                        aria-expanded={menuOpen}
                        onClick={() => setSessionMenu(menuOpen ? null : row)}
                      >
                        ⋯
                      </button>
                      {menuOpen && (
                        <div className="simple-session-menu" role="menu">
                          {!showArchived && (
                            <button role="menuitem" onClick={() => {
                              setError('');
                              setSessionMenu(null);
                              setRename({ ...row, title: displayTitle });
                              setPanel('rename');
                            }}>
                              {text.rename}
                            </button>
                          )}
                          <button
                            role="menuitem"
                            disabled={!showArchived && row.is_default}
                            onClick={() => navigationOperation(() => archiveOrRestore(row))}
                          >
                            {showArchived ? text.restore : text.archive}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </section>
          ))}
          {!searchQuery && !hasVisibleSessions && (
            <p className="simple-muted">
              {!connection ? text.unavailable : showArchived ? text.noArchived : text.noSessions}
            </p>
          )}
        </nav>
        {limited && <small>{text.recentLimit}</small>}
        <div className="simple-sidebar-actions">
          <button className="simple-settings-entry" onClick={openSettings}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.09a2 2 0 0 1 1 1.74v.5a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.09a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
            <span>{text.settings}</span>
          </button>
        </div>
      </aside>

      <div className="simple-conversation-content" aria-busy={busy}>
        {error && !panel && (
          <div className="simple-upgrade-notice" role="alert">
            <span>{error}</span>
            <span className="simple-notice-actions">
              <button onClick={() => operation(() => load({
                includeArchived: showArchived, restorePrimary: false,
              }))}>{text.retry}</button>
              <button aria-label={text.close} onClick={() => setError('')}>×</button>
            </span>
          </div>
        )}
        {busy && <div className="simple-upgrade-notice" role="status">{text.loading}</div>}
        <div className="simple-conversation-panel" inert={busy || panel ? '' : undefined}>
          {searchState.stage === 'history' && searchState.history ? (
            <SearchHistory
              search={simpleSearch}
              agents={[agent]}
              language={controller.language}
              text={searchUi}
            />
          ) : null}
          <div
            className="simple-live-conversation"
            hidden={searchState.stage === 'history' && Boolean(searchState.history)}
          >
            {typeof children === 'function' ? children({
                state: projectConversationState(state, busy ? null : selectedSession),
                sessionTarget: selectedSession,
                readOnly: busy || (selectedSession ? !conversationScopeMatches(state, selectedSession) : false),
                onSend: handleSend,
                onSendStarted: handleSendStarted,
              })
              : children}
          </div>
        </div>
      </div>

      {panel && (
        <div className="simple-settings-scrim" onClick={() => {
          setPanel('');
          setSettingsPage('home');
          setConfirmAction(null);
        }}>
          <section
            className={'simple-settings-panel' + (panel === 'rename' ? ' simple-rename-panel' : '')}
            role="dialog"
            aria-modal="true"
            aria-label={panel === 'rename' ? text.rename : activeSettingsPage.title}
            onClick={e => e.stopPropagation()}
          >
            <header className="simple-settings-header">
              {panel === 'rename' ? (
                <div className="simple-settings-title">
                  <h2>{text.rename}</h2>
                </div>
              ) : (
                <div className="simple-settings-titlebar">
                  {settingsPage !== 'home' ? (
                    <button
                      type="button"
                      className="simple-settings-back"
                      aria-label={text.settingsBack}
                      onClick={() => { setError(''); setSettingsPage('home'); }}
                    >
                      ←
                    </button>
                  ) : null}
                  <div className="simple-settings-title">
                    <h2>{activeSettingsPage.title}</h2>
                    <p>{activeSettingsPage.summary}</p>
                  </div>
                </div>
              )}
              <button
                type="button"
                className="simple-settings-close"
                autoFocus={panel !== 'rename'}
                aria-label={text.close}
                onClick={() => {
                  setPanel('');
                  setSettingsPage('home');
                  setConfirmAction(null);
                }}
              >
                ×
              </button>
            </header>

            <div className="simple-settings-body" ref={settingsBodyRef}>
              {error && <div className="simple-upgrade-notice" role="alert">{error}</div>}

              {panel === 'rename' ? (
                <form onSubmit={event => {
                  event.preventDefault();
                  if (!rename?.title.trim()) return;
                  operation(async () => {
                    const current = await currentSession(rename.session_id);
                    await simpleRequest(
                      connection,
                      '/sessions/' + encodeURIComponent(agent.id) + '/' + encodeURIComponent(rename.session_id),
                      {
                        method: 'PATCH',
                        body: JSON.stringify({ title: rename.title.trim(), expected_revision: current.revision }),
                      },
                    );
                    if (!isCurrent()) return;
                    await load();
                    if (isCurrent()) { setPanel(''); setRename(null); }
                  });
                }}>
                  <input
                    autoFocus
                    aria-label={text.rename}
                    value={rename?.title || ''}
                    maxLength={160}
                    disabled={busy}
                    onChange={event => setRename(previous => ({ ...previous, title: event.target.value }))}
                  />
                  <button type="submit" disabled={busy || !rename?.title.trim()}>{text.apply}</button>
                </form>
              ) : (
                <>
                  <SimpleSettings
                    locale={controller.language}
                    page={settingsPage}
                    onPageChange={nextPage => { setError(''); setConfirmAction(null); setSettingsPage(nextPage); }}
                    busy={busy}
                    native={native}
                    desktop={desktop}
                    browserUnavailableReason={desktop?.browser?.available === false ? componentMessage(desktop?.components, 'browser') : undefined}
                    connectionLabel={connection?.label || connection?.name || connection?.remote_url || ''}
                    connections={(controller.hashi.connections || []).map(item => ({
                      ...item,
                      ...(item.id === controller.hashi.active_connection ? connection : {}),
                    })).filter(Boolean)}
                    activeConnection={connection}
                    agentId={agent.id}
                    memoryAgents={controller.agents || [agent]}

                    commands={commands}
                    onRunCommand={commandName => operation(async () => {
                      setPanel('');
                      await controller.runAgentCommand(agent.id, '/' + commandName);
                    })}
                    onOpenBrowser={openBrowser}
                    onDesktopPreference={setDesktopPreference}
                    onDesktopAction={desktopAction}
                    onRefreshDesktop={refreshDesktopState}
                    theme={simpleTheme}
                    onThemeChange={onSimpleThemeChange}
                    language={controller.language}
                    onLanguageChange={onLanguageChange}
                    debugVisible={debugSettingsVisible}
                    onDebugVisibleChange={setDebugSettingsPreference}
                    confirmAction={confirmAction}
                    onConfirmAction={setConfirmAction}
                  />
                </>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
