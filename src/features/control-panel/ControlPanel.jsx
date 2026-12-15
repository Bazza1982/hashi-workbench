import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';

import { announcementText } from '../announcements/announcementText.js';
import { getRosterText } from '../roster/rosterText.js';
import AgentAvatar from '../agent-avatar/AgentAvatar.jsx';
import { agentStatusTone, agentRegistryStatus } from '../agent-registry/agentRegistryPolicy.js';
import { getAgentRegistryText } from '../agent-registry/agentRegistryText.js';
import {
  CONTROL_PANEL_ARRANGEMENTS,
  CONTROL_PANEL_DENSITIES,
  controlPanelGroupLabels,
  controlPanelPreview,
  controlPanelSections,
  moveControlPanelAgentToGroup,
  normalizeControlPanelArrangement,
  normalizeControlPanelDensity,
  selectControlPanelAgents,
} from './controlPanelPolicy.js';
import { getControlPanelText } from './controlPanelText.js';
import './control-panel.css';

const DENSITY_KEY = 'workbench-control-panel-density';
const ARRANGEMENT_KEY = 'workbench-control-panel-arrangement';
const SORT_KEY = 'workbench-control-panel-sort';
const CONTROL_PANEL_SORTS = new Set(['status', 'name', 'recent']);

function initialDensity() {
  try { return normalizeControlPanelDensity(localStorage.getItem(DENSITY_KEY)); }
  catch { return 'compact'; }
}

function initialArrangement() {
  try { return normalizeControlPanelArrangement(localStorage.getItem(ARRANGEMENT_KEY)); }
  catch { return 'grouped'; }
}

function initialSort() {
  try {
    const value = localStorage.getItem(SORT_KEY);
    return CONTROL_PANEL_SORTS.has(value) ? value : 'status';
  } catch { return 'status'; }
}

function relativeTime(value, language) {
  if (!Number.isSafeInteger(value)) return '';
  const elapsed = Math.max(0, Date.now() - value);
  const formatter = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  if (elapsed < 60_000) return formatter.format(0, 'second');
  if (elapsed < 3_600_000) return formatter.format(-Math.floor(elapsed / 60_000), 'minute');
  if (elapsed < 86_400_000) return formatter.format(-Math.floor(elapsed / 3_600_000), 'hour');
  return new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' }).format(new Date(value));
}

function ControlPanelDrawer({ title, text, onClose, children }) {
  useEffect(() => {
    const close = (event) => { if (event.key === 'Escape') onClose(); };
    globalThis.addEventListener?.('keydown', close);
    return () => globalThis.removeEventListener?.('keydown', close);
  }, [onClose]);
  return <div className="control-panel-drawer-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.currentTarget === event.target) onClose();
  }}>
    <aside className="control-panel-drawer" role="dialog" aria-modal="true" aria-label={title}>
      <div className="control-panel-drawer-heading">
        <h2>{title}</h2>
        <button type="button" data-ui-variant="quiet" onClick={onClose}>{text.close}</button>
      </div>
      <div className="control-panel-drawer-body">{children}</div>
    </aside>
  </div>;
}

function AgentCard({
  agent, connectionId, connectionScope, density, groupLabel, internetReachable = true, language, state, statusText, text, unread, onDetails,
}) {
  const status = agentRegistryStatus(agent, { internetReachable });
  const preview = controlPanelPreview(state);
  const name = agent.displayName || agent.display_name || agent.name || agent.id;
  return <button type="button" className="control-panel-agent-card" data-agent-id={agent.id}
    data-status={status} onClick={() => onDetails(agent)}>
    <span className="control-panel-agent-avatar">
      <AgentAvatar agent={agent} connectionId={connectionId} connectionScope={connectionScope}
        fallbackLabel={name} />
      <span className={'status-dot ' + agentStatusTone(agent, status)} title={statusText?.[status]} />
    </span>
    <span className="control-panel-agent-copy">
      <span className="control-panel-agent-title">
        <strong dir="auto">{name}</strong>
        {unread?.badge ? <span className="control-panel-unread"
          aria-label={unread.badge + ' ' + text.unread}>{unread.badge}</span> : null}
      </span>
      {groupLabel ? <span className="control-panel-agent-group" dir="auto">{groupLabel}</span> : null}
      <span className="control-panel-agent-meta" dir="auto">
        {(agent.role || agent.id) + ' · ' + (agent.activeBackend || agent.engine || text.backend)}
      </span>
      {density !== 'compact' ? <span className="control-panel-agent-preview" dir="auto">
        {preview.text || text.noPreview}
      </span> : null}
    </span>
    {density !== 'compact' && preview.time ? <time className="control-panel-agent-time"
      dateTime={new Date(preview.time).toISOString()}>{relativeTime(preview.time, language)}</time> : null}
  </button>;
}

function DraggableAgentCard({
  agent, dragEnabled, dragDisabled, groupLabel, text, ...cardProps
}) {
  const {
    attributes, listeners, setNodeRef, transform, isDragging,
  } = useDraggable({
    id: `agent:${agent.id}`,
    data: { agentId: agent.id },
    disabled: !dragEnabled || dragDisabled,
  });
  const name = agent.displayName || agent.display_name || agent.name || agent.id;
  return <div ref={setNodeRef}
    className={'control-panel-agent-card-shell' + (isDragging ? ' is-dragging' : '')}
    data-agent-shell-id={agent.id}
    style={{ transform: CSS.Translate.toString(transform) }}>
    <AgentCard agent={agent} groupLabel={groupLabel} text={text} {...cardProps} />
    {dragEnabled ? <button type="button" className="control-panel-agent-drag-handle"
      disabled={dragDisabled} aria-label={`${text.dragAgent}: ${name}`}
      {...attributes} {...listeners}>⋮⋮</button> : null}
  </div>;
}

function AgentSection({
  section,
  adjustingGroups,
  dragDisabled,
  groupLabels,
  stateMap,
  unreadByAgent,
  text,
  ...cardProps
}) {
  const { isOver, setNodeRef } = useDroppable({
    id: `group:${section.id}`,
    data: { groupId: section.id },
    disabled: !adjustingGroups || dragDisabled,
  });
  return <section ref={setNodeRef}
    className={'control-panel-section'
      + (adjustingGroups ? ' is-drop-zone' : '')
      + (isOver ? ' is-drop-target' : '')}
    data-group-id={section.id}>
    {section.name ? <div className="control-panel-section-heading">
      <h2 dir="auto">{section.name}</h2><span>{section.agents.length}</span>
    </div> : null}
    <div className="control-panel-agent-grid">
      {section.agents.map((agent) => <DraggableAgentCard key={agent.id} agent={agent}
        dragEnabled={adjustingGroups} dragDisabled={dragDisabled}
        groupLabel={groupLabels?.get(agent.id) || ''} text={text}
        state={stateMap?.[agent.id]} unread={unreadByAgent?.[agent.id]}
        {...cardProps} />)}
      {adjustingGroups && !section.agents.length
        ? <div className="control-panel-empty-group">{text.emptyGroup}</div> : null}
    </div>
  </section>;
}

const NAV_ICON_PROPS = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' };
const NAV_ICONS = {
  agents: <svg {...NAV_ICON_PROPS}><circle cx="9" cy="8" r="3" /><path d="M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5" /><path d="M16 6.5a3 3 0 0 1 0 5.6" /><path d="M17.5 19c0-2.4-1-4.2-2.5-5" /></svg>,
  groups: <svg {...NAV_ICON_PROPS}><path d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /></svg>,
  manage: <svg {...NAV_ICON_PROPS}><path d="M4 7h10M4 12h10M4 17h6" /><circle cx="18" cy="8" r="2" /><path d="M15.5 17c0-1.4 1.1-2.5 2.5-2.5s2.5 1.1 2.5 2.5" /></svg>,
  commands: <svg {...NAV_ICON_PROPS}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 9l3 3-3 3M12.5 15H17" /></svg>,
  system: <svg {...NAV_ICON_PROPS}><circle cx="12" cy="12" r="3" /><path d="M12 3v2.2M12 18.8V21M4.9 6.4l1.6 1.6M17.5 16l1.6 1.6M3 12h2.2M18.8 12H21M4.9 17.6l1.6-1.6M17.5 8l1.6-1.6" /></svg>,
  profile: <svg {...NAV_ICON_PROPS}><circle cx="12" cy="8.5" r="3.5" /><path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6" /></svg>,
  announcements: <svg {...NAV_ICON_PROPS}><path d="M4 10v4l5 1 6 4V5l-6 4z" /><path d="M19 9.5a3 3 0 0 1 0 5" /></svg>,
};
export default function ControlPanel({
  agents,
  stateMap,
  unreadByAgent,
  connectionId,
  connectionScope,
  language,
  refreshing,
  onRefresh,
  onOpenChat,
  agentManagementRequest = null,
  onAgentManagementRequestHandled,
  roster,
  readOnly = false,
  mobile = false,
  renderAgentRegistry,
  renderUserProfile,
  renderSystemSettings,
  renderAnnouncements,
  renderCommandPanel = null,
  commandPanelLabel = '',
  renderRosterControls,
  openSystemSettingsRequest = 0,
  showInactiveAgents = true,
  onShowInactiveAgentsChange,
  showInactiveAgentsLabel = '',
  internetReachable = true,
}) {
  const text = getControlPanelText(language);
  const statusText = getAgentRegistryText(language);
  const announcementCopy = announcementText(language);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [sort, setSort] = useState(initialSort);
  const [density, setDensity] = useState(initialDensity);
  const [arrangement, setArrangement] = useState(initialArrangement);
  const [adjustingGroups, setAdjustingGroups] = useState(false);
  const [optimisticLayout, setOptimisticLayout] = useState(null);
  const [movePending, setMovePending] = useState(false);
  const [moveNotice, setMoveNotice] = useState(null);
  const [drawer, setDrawer] = useState(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // On phones the panel opens on a sub-menu list; the Agent cards are one entry
  // among several instead of being the whole first screen.
  const [mobileSection, setMobileSection] = useState('menu');
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 12 } }),
    useSensor(KeyboardSensor),
  );
  const activeLayout = optimisticLayout || roster?.layout;
  const filtered = useMemo(
    () => selectControlPanelAgents(agents, stateMap, {
      query,
      status,
      sort: arrangement === 'grouped' ? 'manual' : sort,
      internetReachable,
    }),
    [agents, stateMap, query, status, sort, arrangement, internetReachable],
  );
  const sections = useMemo(
    () => arrangement === 'sorted'
      ? [{ id: 'all', name: '', agents: filtered }]
      : controlPanelSections(filtered, activeLayout, text.ungrouped, {
          includeEmpty: adjustingGroups,
        }),
    [filtered, activeLayout, text.ungrouped, arrangement, adjustingGroups],
  );
  const groupLabels = useMemo(
    () => arrangement === 'sorted'
      ? controlPanelGroupLabels(agents, activeLayout, text.ungrouped)
      : null,
    [agents, activeLayout, text.ungrouped, arrangement],
  );
  const dragDisabled = movePending || Boolean(roster?.saving);
  const canAdjustGroups = arrangement === 'grouped'
    && roster?.status === 'ready'
    && Boolean(activeLayout?.scope_id && activeLayout?.groups?.length)
    && !readOnly;
  // The same gate the toolbar button has always used: the editor only opens when
  // the layout is actually loaded, ready and writable. A stale roster or an
  // offline (read-only) workbench must not expose editable fields nobody can save.
  const rosterEditable = roster?.status === 'ready'
    && !roster?.saving
    && Boolean(roster?.layout)
    && !readOnly;
  // Opening stays gated on a settled roster, but an editor that is already open
  // must outlive a save in flight: rosterClient publishes saving:true the moment
  // Save is pressed, and the draft plus the conflict recovery controls live
  // inside that editor. Only a stale roster, a lost layout, a read-only
  // workbench or a connection change may close it.
  const rosterDraftable = roster?.status === 'ready'
    && Boolean(roster?.layout)
    && !readOnly;
  const selectedAgent = drawer?.kind === 'identity'
    ? agents.find((agent) => agent.id === drawer.agentId) : null;
  const selectedState = selectedAgent ? stateMap[selectedAgent.id] : null;
  const selectedPreview = controlPanelPreview(selectedState);

  const selectDensity = (value) => {
    const next = normalizeControlPanelDensity(value);
    setDensity(next);
    try { localStorage.setItem(DENSITY_KEY, next); } catch {}
  };
  const selectArrangement = (value) => {
    const next = normalizeControlPanelArrangement(value);
    setArrangement(next);
    setAdjustingGroups(false);
    setMoveNotice(null);
    try { localStorage.setItem(ARRANGEMENT_KEY, next); } catch {}
  };
  const selectSort = (value) => {
    const next = CONTROL_PANEL_SORTS.has(value) ? value : 'status';
    setSort(next);
    try { localStorage.setItem(SORT_KEY, next); } catch {}
  };
  const finishGroupAdjustment = () => {
    if (dragDisabled) return;
    setAdjustingGroups((current) => !current);
    setMoveNotice(null);
  };
  const moveAgent = async ({ active, over }) => {
    const agentId = active?.data?.current?.agentId;
    const targetGroupId = over?.data?.current?.groupId;
    const previous = activeLayout;
    if (!adjustingGroups || dragDisabled || !agentId || !targetGroupId || !previous) return;
    try {
      const next = moveControlPanelAgentToGroup(previous, agents, agentId, targetGroupId);
      if (next === previous) return;
      setMovePending(true);
      setMoveNotice(null);
      setOptimisticLayout(next);
      const result = await roster.save(next, previous.revision);
      if (result?.ok) {
        setOptimisticLayout(result.layout || next);
        setMoveNotice({ tone: 'success', text: text.groupMoveSaved });
      } else {
        setOptimisticLayout(null);
        setMoveNotice({
          tone: 'error',
          text: result?.code === 'roster_revision_conflict'
            ? text.groupMoveConflict : text.groupMoveFailed,
        });
      }
    } catch (error) {
      setOptimisticLayout(null);
      setMoveNotice({ tone: 'error', text: error?.code === 'roster_identity_unavailable'
        ? getRosterText(language).unverifiedMembers : text.groupMoveFailed });
    } finally {
      setMovePending(false);
    }
  };
  const closeDrawer = () => setDrawer(null);
  const [desktopSection, setDesktopSection] = useState('agents');
  const [groupsOpen, setGroupsOpen] = useState(false);
  // Every row picks the content instead of dropping a drawer over the panel:
  // the desktop column and the phone drill-down show the same section body.
  const openNavItem = (id) => {
    // Offline (read-only) or a stale roster leaves the editor unable to save, so
    // the Groups row must not lead into nine editable fields that cannot be kept.
    if (id === 'groups' && !rosterEditable) return;
    setDrawer(null);
    if (id === 'groups') setGroupsOpen(true);
    if (mobile) { setMobileSection(id); return; }
    setDesktopSection(id);
  };
  const closeSection = () => {
    if (mobile) { setMobileSection('menu'); return; }
    setDesktopSection('agents');
  };
  const activeSection = mobile ? mobileSection : desktopSection;
  const groupCount = arrangement === 'grouped' ? sections.length : 0;
  const navSections = [
    { id: 'workspace', label: text.navWorkspace, items: [
      { id: 'agents', label: text.agentsEntry, icon: 'agents' },
      renderRosterControls ? { id: 'groups', label: text.groups, icon: 'groups', badge: groupCount, disabled: !rosterEditable } : null,
      { id: 'manage', label: text.manageAgents, icon: 'manage' },
      renderCommandPanel ? { id: 'commands', label: commandPanelLabel, icon: 'commands' } : null,
    ].filter(Boolean) },
    { id: 'preferences', label: text.navPreferences, items: [
      renderSystemSettings ? { id: 'system', label: text.system, icon: 'system' } : null,
      renderUserProfile ? { id: 'profile', label: text.profile, icon: 'profile' } : null,
      renderAnnouncements ? { id: 'announcements', label: announcementCopy.title, icon: 'announcements' } : null,
    ].filter(Boolean) },
  ].filter((section) => section.items.length);
  const renderNavRow = (item) => (
    <button key={item.id} type="button"
      className={'control-panel-nav-row' + (activeSection === item.id ? ' is-active' : '')
        + (item.disabled ? ' is-disabled' : '')}
      data-testid={mobile ? `control-panel-menu-${item.id}` : `control-panel-nav-${item.id}`}
      disabled={item.disabled === true}
      aria-disabled={item.disabled === true ? 'true' : undefined}
      aria-current={activeSection === item.id ? 'page' : undefined}
      onClick={() => openNavItem(item.id)}>
      <span aria-hidden="true" className="control-panel-nav-icon">{NAV_ICONS[item.icon]}</span>
      <span className="control-panel-nav-name" dir="auto">{item.label}</span>
      {item.badge ? <span className="control-panel-nav-badge">{item.badge}</span> : null}
      {mobile ? <span aria-hidden="true" className="control-panel-nav-chevron">›</span> : null}
    </button>
  );
  const navGroups = navSections.map((section) => (
    <div key={section.id} className="control-panel-nav-group" data-testid={`control-panel-nav-group-${section.id}`}>
      <span className="control-panel-nav-label">{section.label}</span>
      <div className="control-panel-nav-card">{section.items.map(renderNavRow)}</div>
    </div>
  ));
  const groupsPanel = renderRosterControls ? (
    <section className="control-panel-groups" data-testid="control-panel-groups" aria-label={text.groups}>
      <h2 className="control-panel-section-heading">{text.groups}</h2>
      {renderRosterControls({ label: text.groups, disabled: !rosterEditable,
        open: groupsOpen && rosterDraftable, onOpenChange: setGroupsOpen, hideTrigger: true })}
    </section>
  ) : null;

  useEffect(() => {
    if (!movePending && optimisticLayout && roster?.layout
        && roster.layout.revision >= optimisticLayout.revision) {
      setOptimisticLayout(null);
    }
  }, [movePending, optimisticLayout, roster?.layout]);

  useEffect(() => {
    if (!canAdjustGroups) setAdjustingGroups(false);
  }, [canAdjustGroups]);

  useEffect(() => {
    if (!rosterDraftable) setGroupsOpen(false);
  }, [rosterDraftable]);

  useEffect(() => {
    if (!openSystemSettingsRequest) return;
    setDrawer(null);
    if (mobile) { setMobileSection('system'); return; }
    setDesktopSection('system');
  }, [openSystemSettingsRequest, mobile]);

  useEffect(() => {
    if (!agentManagementRequest) return;
    if (agentManagementRequest.connectionId === connectionId
        && agentManagementRequest.connectionScope === connectionScope && !readOnly) {
      // A phone opens on the sub-menu. Only a request that names an Agent is a
      // real deep link (rename, Telegram settings, one Agent's details); the
      // generic "open the panel" request must not drop a drawer over that first
      // screen, where its backdrop would eat the menu taps.
      const namesAgent = Boolean(agentManagementRequest.agentId);
      if (mobile && !namesAgent) {
        setMobileSection('menu');
      } else {
        setDrawer({ kind: 'agents', add: false, nonce: Date.now(),
          agentId: agentManagementRequest.agentId, action: agentManagementRequest.action });
      }
    }
    onAgentManagementRequestHandled?.();
  }, [agentManagementRequest, connectionId, connectionScope, readOnly, mobile, onAgentManagementRequestHandled]);

  return <main className={'control-panel density-' + density
    + (adjustingGroups ? ' is-adjusting-groups' : '')}
    data-testid="control-panel" data-arrangement={arrangement}>
    {mobile ? <header className="control-panel-heading">
      {mobileSection !== 'menu' ? <button type="button" data-ui-variant="quiet"
        className="control-panel-back" data-testid="control-panel-back"
        onClick={() => { setDrawer(null); setMobileSection('menu'); }}>
        <span aria-hidden="true">‹</span> {text.backToMenu}</button> : null}
      <h1>{text.title}</h1>
    </header> : null}

    {mobile && mobileSection === 'menu' ? <nav className="control-panel-menu"
      data-testid="control-panel-mobile-menu" aria-label={text.title}>{navGroups}</nav> : <><div className={mobile ? 'control-panel-mobile-surface' : 'control-panel-shell'}>
      {mobile ? null : <aside className="control-panel-nav"><div className="control-panel-nav-head"><h1>{text.title}</h1></div>{navGroups}</aside>}
      <div className={mobile ? 'control-panel-mobile-body' : 'control-panel-main'}>
      {activeSection === 'groups' ? groupsPanel
        : activeSection === 'agents' ? <>

    <section className="control-panel-filters" aria-label={text.title}>
      <div className="control-panel-filter-bar">
        <label className="control-panel-search">
          <input type="search" aria-label={text.search} value={query} placeholder={text.search}
            onChange={(event) => setQuery(event.target.value)} />
        </label>
        <button type="button" data-ui-variant="secondary" aria-expanded={filtersOpen}
          aria-label={status !== 'all' || arrangement !== 'grouped' || density !== 'compact' ? text.filtersActive : text.filters}
          aria-controls="control-panel-filter-options" onClick={() => setFiltersOpen((current) => !current)}>
          {text.filters}
          {status !== 'all' || arrangement !== 'grouped' || density !== 'compact'
            ? <span className="control-panel-filter-indicator" aria-hidden="true" /> : null}
        </button>
      </div>
      {onShowInactiveAgentsChange ? <label className="control-panel-inactive-preference">
        <input type="checkbox" checked={showInactiveAgents}
          onChange={(event) => onShowInactiveAgentsChange(event.target.checked)} />
        <span>{showInactiveAgentsLabel}</span>
      </label> : null}
      {filtersOpen ? <div className="control-panel-filter-options" id="control-panel-filter-options">
        <div className="control-panel-segmented" role="group" aria-label={text.all}>
          {['all','active','degraded','inactive'].map((filter) => <button key={filter}
            type="button" aria-pressed={status === filter} onClick={() => setStatus(filter)}>
            {text[filter]}
          </button>)}
        </div>
        <div className="control-panel-arrangement">
          <span>{text.arrangement}</span>
          <div className="control-panel-segmented" role="group" aria-label={text.arrangement}>
            {CONTROL_PANEL_ARRANGEMENTS.map((value) => <button key={value} type="button"
              aria-pressed={arrangement === value} onClick={() => selectArrangement(value)}>
              {value === 'grouped' ? text.arrangementGrouped : text.arrangementSorted}
            </button>)}
          </div>
        </div>
        {arrangement === 'sorted' ? <label><span>{text.sort}</span><select value={sort}
          onChange={(event) => selectSort(event.target.value)}>
          <option value="status">{text.sortStatus}</option>
          <option value="name">{text.sortName}</option>
          <option value="recent">{text.sortRecent}</option>
        </select></label> : null}
        <label><span>{text.density}</span><select value={density}
          onChange={(event) => selectDensity(event.target.value)}>
          {CONTROL_PANEL_DENSITIES.map((value) => <option key={value} value={value}>{text[value]}</option>)}
        </select></label>
      </div> : null}
    </section>

    <div className="control-panel-scroll">
      {arrangement === 'grouped' && (canAdjustGroups || adjustingGroups || moveNotice) ? <div className="control-panel-layout-tools">
        <div>
          {adjustingGroups ? <strong>{text.groupMoveHint}</strong> : null}
          {moveNotice ? <span className={'control-panel-move-notice is-' + moveNotice.tone}
            role="status">{moveNotice.text}</span> : null}
        </div>
        {canAdjustGroups ? <button type="button" data-ui-variant={adjustingGroups ? 'primary' : 'secondary'}
          disabled={dragDisabled} aria-pressed={adjustingGroups}
          onClick={finishGroupAdjustment}>
          {adjustingGroups ? text.finishAdjusting : text.adjustGroups}
        </button> : null}
      </div> : null}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={moveAgent}>
        {sections.map((section) => <AgentSection key={section.id}
          section={section} adjustingGroups={adjustingGroups} dragDisabled={dragDisabled}
          groupLabels={groupLabels} text={text} statusText={statusText}
          internetReachable={internetReachable}
          connectionId={connectionId} connectionScope={connectionScope}
          density={density} language={language}
          onDetails={(selected) => setDrawer({ kind: 'identity', agentId: selected.id })}
          stateMap={stateMap} unreadByAgent={unreadByAgent} />)}
      </DndContext>
      {!filtered.length ? <p className="control-panel-empty">{text.noResults}</p> : null}
    </div>
      </>
        : <section className="control-panel-surface" data-testid={`control-panel-surface-${activeSection}`}>
            {activeSection === 'manage' ? renderAgentRegistry?.({ openAddOnMount: false, key: 'manage' }) : null}
            {activeSection === 'commands' ? renderCommandPanel?.({ close: closeSection }) : null}
            {activeSection === 'system' ? renderSystemSettings?.() : null}
            {activeSection === 'profile' ? renderUserProfile?.() : null}
            {activeSection === 'announcements' ? renderAnnouncements?.() : null}
          </section>}
      </div>
    </div></>}

    {drawer ? <ControlPanelDrawer
      title={drawer.kind === 'identity' ? text.identity : drawer.add ? text.addAgent : text.manageAgents}
      text={text} onClose={closeDrawer}>
      {drawer.kind === 'agents' ? <>
        {renderAgentRegistry?.({ openAddOnMount: drawer.add, key: drawer.nonce, agentId: drawer.agentId, action: drawer.action })}
      </> : null}
      {drawer.kind === 'identity' && selectedAgent ? <div className="control-panel-identity">
        <div className="control-panel-identity-hero">
          <span className="control-panel-identity-avatar"><AgentAvatar agent={selectedAgent}
            connectionId={connectionId} connectionScope={connectionScope}
            fallbackLabel={selectedAgent.displayName || selectedAgent.id} /></span>
          <div><h3 dir="auto">{selectedAgent.displayName || selectedAgent.name || selectedAgent.id}</h3>
            <p dir="auto">{selectedPreview.text || text.noPreview}</p></div>
        </div>
        <dl>
          <div><dt>{text.identifier}</dt><dd dir="auto">{selectedAgent.id}</dd></div>
          <div><dt>{text.role}</dt><dd dir="auto">{selectedAgent.role || '—'}</dd></div>
          <div><dt>{text.backend}</dt><dd dir="auto">{selectedAgent.activeBackend || selectedAgent.engine || '—'}</dd></div>
          <div><dt>{text.model}</dt><dd dir="auto">{selectedAgent.model || '—'}</dd></div>
          <div><dt>{text.recent}</dt><dd>{selectedPreview.time ? relativeTime(selectedPreview.time, language) : '—'}</dd></div>
        </dl>
        <div className="control-panel-identity-actions">
          <button type="button" data-ui-variant="primary" onClick={() => {
            closeDrawer(); onOpenChat?.(selectedAgent.id);
          }}>{text.openChat}</button>
          <button type="button" data-ui-variant="secondary"
            onClick={() => setDrawer({ kind: 'agents', add: false, nonce: Date.now() })}>{text.manage}</button>
        </div>
      </div> : null}
    </ControlPanelDrawer> : null}
  </main>;
}
