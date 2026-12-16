import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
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
import { UNGROUPED_ID } from '../roster/rosterPolicy.js';
import { rosterPointerCollision } from '../roster/rosterScrollPolicy.js';
import { getRosterText } from '../roster/rosterText.js';
import AgentAvatar from '../agent-avatar/AgentAvatar.jsx';
import { agentStatusTone, agentRegistryStatus } from '../agent-registry/agentRegistryPolicy.js';
import { formatAgentRegistryText, getAgentRegistryText } from '../agent-registry/agentRegistryText.js';
import { isAgentActive } from '../workbench-runtime/runtimePolicy.js';
import { creationBackendOptions } from '../chat-panel/modelCataloguePolicy.js';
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
  try { return normalizeControlPanelDensity(localStorage.getItem(DENSITY_KEY) || 'list'); }
  catch { return 'list'; }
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

const inspectorQuery = '(min-width: 1120px)';
function watchInspector(onChange) {
  const query = globalThis.matchMedia?.(inspectorQuery);
  query?.addEventListener?.('change', onChange);
  return () => query?.removeEventListener?.('change', onChange);
}
const hasInspectorSpace = () => Boolean(globalThis.matchMedia?.(inspectorQuery).matches);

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
  agent, connectionId, connectionScope, density, groupLabel, internetReachable = true, language, state, statusText, text, unread, onDetails, currentId,
}) {
  const status = agentRegistryStatus(agent, { internetReachable });
  const preview = controlPanelPreview(state);
  const name = agent.displayName || agent.display_name || agent.name || agent.id;
  return <button type="button" className="control-panel-agent-card" data-agent-id={agent.id}
    aria-pressed={currentId === agent.id} data-status={status} onClick={() => onDetails(agent)}>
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
      {density !== 'list' && groupLabel ? <span className="control-panel-agent-group" dir="auto">{groupLabel}</span> : null}
      <span className="control-panel-agent-meta" dir="auto">
        {density === 'list' ? [agent.id, groupLabel].filter(Boolean).join(' · ')
          : (agent.role || agent.id) + ' · ' + (agent.activeBackend || agent.engine || text.backend)}
      </span>
      {density === 'standard' ? <span className="control-panel-agent-preview" dir="auto">
        {preview.text || text.noPreview}
      </span> : null}
    </span>
    {density === 'list' ? <>
      <span className="cp-column cp-role" dir="auto">{agent.role || '—'}</span>
      <span className="cp-column" dir="auto">{agent.activeBackend || agent.engine || '—'}</span>
      <span className="cp-status"><i className={'status-dot ' + agentStatusTone(agent, status)} />{statusText[status]}</span>
    </> : null}
    {density === 'standard' && preview.time ? <time className="control-panel-agent-time"
      dateTime={new Date(preview.time).toISOString()}>{relativeTime(preview.time, language)}</time> : null}
  </button>;
}

function DraggableAgentCard({
  agent, dragEnabled, dragDisabled, groupLabel, text, selected, onSelectionChange, readOnly, ...cardProps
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
    {cardProps.density === 'list' && onSelectionChange && !dragEnabled ? <label className="cp-pick">
      <input type="checkbox" checked={selected.includes(agent.id)} disabled={readOnly || !isAgentActive(agent)}
        aria-label={formatAgentRegistryText(cardProps.statusText.select, { name })}
        onChange={event => onSelectionChange(agent.id, event.target.checked)} />
    </label> : null}
    <AgentCard agent={agent} groupLabel={groupLabel} text={text} {...cardProps} />
    {dragEnabled ? <button type="button" className="control-panel-agent-drag-handle"
      disabled={dragDisabled} aria-label={`${text.dragAgent}: ${name}`}
      {...attributes} {...listeners}>⋮⋮</button> : null}
  </div>;
}

function directoryCollision(args) {
  return args.pointerCoordinates
    ? rosterPointerCollision(args.pointerCoordinates, args.droppableContainers)
    : closestCenter(args);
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
  selected = [], onSelectionChange, creationCatalogue,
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
  const [inspectedAgentId, setInspectedAgentId] = useState(null);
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
  const groupLabels = useMemo(() => controlPanelGroupLabels(agents, activeLayout, text.ungrouped),
    [agents, activeLayout, text.ungrouped]);
  const filtered = useMemo(
    () => selectControlPanelAgents(agents, stateMap, {
      query,
      status,
      sort: arrangement === 'grouped' ? 'manual' : sort,
      internetReachable,
      groupLabels,
    }),
    [agents, stateMap, query, status, sort, arrangement, internetReachable, groupLabels],
  );
  const sections = useMemo(
    () => arrangement === 'sorted'
      ? [{ id: 'all', name: '', agents: filtered }]
      : controlPanelSections(filtered, activeLayout, text.ungrouped, {
          includeEmpty: adjustingGroups,
        }),
    [filtered, activeLayout, text.ungrouped, arrangement, adjustingGroups],
  );
  const [groupFilter, setGroupFilter] = useState('');
  const filterGroups = activeLayout?.groups?.length ? [...activeLayout.groups, { id: UNGROUPED_ID, name: text.ungrouped }] : [];
  const selectedGroup = filterGroups.some(group => group.id === groupFilter) ? groupFilter : '';
  const visibleSections = arrangement === 'grouped' && !adjustingGroups && selectedGroup
    ? sections.filter(s => s.id === selectedGroup) : sections;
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
  const first = visibleSections.find(section => section.agents.length)?.agents[0];
  const selectedAgent = visibleSections.flatMap(section => section.agents)
    .find(agent => agent.id === inspectedAgentId) || first;
  const canAdd = !readOnly && creationBackendOptions(creationCatalogue).length > 0;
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
  const groupCount = roster?.layout?.groups.length || 0;
  const navSections = [
    { id: 'workspace', label: text.navWorkspace, items: [
      { id: 'agents', label: text.agentsEntry, icon: 'agents' },
      renderRosterControls ? { id: 'groups', label: text.groups, icon: 'groups', badge: groupCount, disabled: !rosterEditable } : null,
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
      {renderRosterControls({ label: text.groups, disabled: !rosterEditable,
        open: groupsOpen && rosterDraftable, onOpenChange: next => {
          setGroupsOpen(next);
          if (!next && !mobile) closeSection();
        }, hideTrigger: groupsOpen && rosterDraftable })}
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
      if (!namesAgent) {
        setDrawer(null);
        if (mobile) setMobileSection('menu');
        else setDesktopSection('agents');
      } else {
        setInspectedAgentId(agentManagementRequest.agentId);
        setDrawer({ kind: 'agents', add: false, nonce: Date.now(), action: agentManagementRequest.action });
      }
    }
    onAgentManagementRequestHandled?.();
  }, [agentManagementRequest, connectionId, connectionScope, readOnly, mobile, onAgentManagementRequestHandled]);

  const identity = selectedAgent ? (
      <div className="control-panel-identity">
        <div className="control-panel-identity-hero">
          <span className="control-panel-identity-avatar"><AgentAvatar agent={selectedAgent}
            connectionId={connectionId} connectionScope={connectionScope}
            fallbackLabel={selectedAgent.displayName || selectedAgent.id} /></span>
          <div><h3 dir="auto">{selectedAgent.displayName || selectedAgent.name || selectedAgent.id}</h3>
            <p dir="auto">{selectedPreview.text || text.noPreview}</p></div>
        </div>
        {selectedAgent.statusReason || selectedAgent.status_reason ? <p className="control-panel-notice">
          {selectedAgent.statusReason || selectedAgent.status_reason}
        </p> : null}
        <dl>
          <div><dt>{text.groups}</dt><dd>{groupLabels.get(selectedAgent.id) || text.ungrouped}</dd></div>
          <div><dt>{text.identifier}</dt><dd dir="auto">{selectedAgent.id}</dd></div>
          <div><dt>{text.role}</dt><dd dir="auto">{selectedAgent.role || '—'}</dd></div>
          <div><dt>{text.backend}</dt><dd dir="auto">{selectedAgent.activeBackend || selectedAgent.engine || '—'}</dd></div>
          <div><dt>{text.model}</dt><dd dir="auto">{selectedAgent.model || '—'}</dd></div>
          <div><dt>{text.recent}</dt><dd>{selectedPreview.time ? relativeTime(selectedPreview.time, language) : '—'}</dd></div>
        </dl>
        {onSelectionChange && density !== 'list' ? <label className="control-panel-inactive-preference">
          <input type="checkbox" checked={selected.includes(selectedAgent.id)} disabled={readOnly || !isAgentActive(selectedAgent)}
            onChange={event => onSelectionChange(selectedAgent.id, event.target.checked)} />
          {formatAgentRegistryText(statusText.select, { name: selectedAgent.displayName || selectedAgent.id })}
        </label> : null}
        <div className="control-panel-identity-actions">
          <button type="button" data-ui-variant="primary" onClick={() => {
            closeDrawer(); onOpenChat?.(selectedAgent.id);
          }}>{text.openChat}</button>
          <button type="button" data-ui-variant="secondary"
            onClick={() => {
              setInspectedAgentId(selectedAgent.id);
              setDrawer({ kind: 'agents', add: false, nonce: Date.now() });
            }}>{text.manage}</button>
        </div>
      </div>
  ) : null;
  const wide = useSyncExternalStore(watchInspector, hasInspectorSpace, () => false);
  const docked = wide && !mobile && activeSection === 'agents';
  const advancedFilter = status !== 'all' || arrangement !== 'grouped' || density === 'standard';

  return <main className={'control-panel density-' + density
    + (adjustingGroups ? ' is-adjusting-groups' : '')}
    data-testid="control-panel" data-arrangement={arrangement}>
    {mobile ? <header className="control-panel-heading">
      {mobileSection !== 'menu' ? <button type="button" data-ui-variant="quiet"
        className="control-panel-back" data-testid="control-panel-back"
        onClick={() => { setDrawer(null); setMobileSection('menu'); }}>
        <span aria-hidden="true">‹</span> {text.backToMenu} · {text.title}</button> : null}
      {mobileSection === 'menu' ? <h1>{text.title}</h1> : null}
    </header> : null}

    {mobile && mobileSection === 'menu' ? <nav className="control-panel-menu"
      data-testid="control-panel-mobile-menu" aria-label={text.title}>{navGroups}</nav> : <><div className={mobile ? 'control-panel-mobile-surface' : 'control-panel-shell'}>
      {mobile ? null : <aside className="control-panel-nav"><div className="control-panel-nav-head"><h1>{text.title}</h1></div>{navGroups}</aside>}
      <div className={mobile ? 'control-panel-mobile-body' : 'control-panel-main'}>
      {activeSection === 'groups' ? groupsPanel
        : activeSection === 'agents' ? <div className="cp-directory">
    <div className="cp-directory-list">
    <div className="cp-heading">
      <h2>{text.agentsEntry} <small>{agents.length}</small></h2>
      {onSelectionChange ? <small>{formatAgentRegistryText(statusText.selectedResults, { count: selected.length })}</small> : null}
        {canAdjustGroups ? <button type="button" data-ui-variant={adjustingGroups ? 'primary' : 'secondary'}
          disabled={dragDisabled} aria-pressed={adjustingGroups}
          onClick={finishGroupAdjustment}>
          {adjustingGroups ? text.finishAdjusting : text.adjustGroups}
        </button> : null}
      {renderAgentRegistry ? <button type="button" data-ui-variant="primary" disabled={!canAdd}
        title={canAdd ? text.addAgent : statusText.addAgentOffline}
        onClick={() => setDrawer({ kind: 'agents', add: true, nonce: Date.now() })}>＋ {text.addAgent}</button> : null}
    </div>
    <section className="control-panel-filters" aria-label={text.title}>
      <div className="control-panel-filter-bar">
        <label className="control-panel-search">
          <input type="search" aria-label={text.search} value={query} placeholder={text.search}
            onChange={(event) => setQuery(event.target.value)} />
        </label>
        {arrangement === 'grouped' && filterGroups.length && !adjustingGroups ? (
          <select className="cp-group-filter" aria-label={text.groups} value={selectedGroup}
            onChange={event => setGroupFilter(event.target.value)}>
            <option value="">{text.all} · {text.groups}</option>
            {filterGroups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select>
        ) : null}
        <div className="control-panel-segmented cp-view" role="group" aria-label={text.density}>
          {['list', 'compact'].map(value => <button key={value} type="button" aria-label={text[value]}
            title={text[value]} aria-pressed={density === value} onClick={() => selectDensity(value)}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <path d={value === 'list' ? 'M3 6h2m3 0h13M3 12h2m3 0h13M3 18h2m3 0h13' : 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'}/>
            </svg>
          </button>)}
        </div>
        <button type="button" data-ui-variant="secondary" aria-expanded={filtersOpen}
          aria-label={advancedFilter ? text.filtersActive : text.filters}
          aria-controls="control-panel-filter-options" onClick={() => setFiltersOpen((current) => !current)}>
          {text.filters}
          {advancedFilter
            ? <span className="control-panel-filter-indicator" aria-hidden="true" /> : null}
        </button>
      </div>
      {filtersOpen ? <div className="control-panel-filter-options" id="control-panel-filter-options">
      {onShowInactiveAgentsChange ? <label className="control-panel-inactive-preference">
        <input type="checkbox" checked={showInactiveAgents}
          onChange={(event) => onShowInactiveAgentsChange(event.target.checked)} />
        <span>{showInactiveAgentsLabel}</span>
      </label> : null}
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
      {arrangement === 'grouped' && (adjustingGroups || moveNotice) ? <div className="control-panel-layout-tools">
        <div>
          {adjustingGroups ? <strong>{text.groupMoveHint}</strong> : null}
          {moveNotice ? <span className={'control-panel-move-notice is-' + moveNotice.tone}
            role="status">{moveNotice.text}</span> : null}
        </div>
      </div> : null}
      <DndContext sensors={sensors} collisionDetection={directoryCollision} onDragEnd={moveAgent}>
        {visibleSections.map((section) => <AgentSection key={section.id}
          currentId={docked ? selectedAgent?.id : inspectedAgentId} selected={selected} onSelectionChange={onSelectionChange}
          section={section} adjustingGroups={adjustingGroups} dragDisabled={dragDisabled} readOnly={readOnly}
          groupLabels={arrangement === 'sorted' ? groupLabels : null} text={text} statusText={statusText}
          internetReachable={internetReachable}
          connectionId={connectionId} connectionScope={connectionScope}
          density={density} language={language}
          onDetails={(selected) => {
            setInspectedAgentId(selected.id);
            if (!docked) setDrawer({ kind: 'identity' });
          }}
          stateMap={stateMap} unreadByAgent={unreadByAgent} />)}
      </DndContext>
      {!visibleSections.some(section => section.agents.length) ? <p className="control-panel-empty">{text.noResults}</p> : null}
    </div>
    </div>
    {docked && identity ? <aside className="cp-inspector" aria-label={text.identity}>{identity}</aside> : null}
    </div>
        : <section className="control-panel-surface" data-testid={`control-panel-surface-${activeSection}`}>
            {activeSection === 'commands' ? renderCommandPanel?.({ close: closeSection }) : null}
            {activeSection === 'system' ? renderSystemSettings?.() : null}
            {activeSection === 'profile' ? renderUserProfile?.() : null}
            {activeSection === 'announcements' ? renderAnnouncements?.() : null}
          </section>}
      </div>
    </div></>}

    {drawer && !(docked && drawer.kind === 'identity') ? <ControlPanelDrawer
      title={drawer.kind === 'identity' ? text.identity : drawer.add ? text.addAgent : text.manage}
      text={text} onClose={closeDrawer}>
      {drawer.kind === 'agents' ? <>
        {renderAgentRegistry?.({ openAddOnMount: drawer.add, key: drawer.nonce, agentId: drawer.add ? undefined : inspectedAgentId, action: drawer.action })}
      </> : null}
      {drawer.kind === 'identity' ? identity : null}
    </ControlPanelDrawer> : null}
  </main>;
}
