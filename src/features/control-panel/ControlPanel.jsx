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
import { agentRegistryStatus } from '../agent-registry/agentRegistryPolicy.js';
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

function statusTone(status) {
  if (status === 'active') return 'green';
  if (status === 'no_internet' || status === 'degraded' || status === 'starting') return 'yellow';
  return 'red';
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
      <span className={'status-dot ' + statusTone(status)} title={statusText?.[status]} />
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
  const mobileMenuEntries = [
    { id: 'agents', label: text.agentsEntry, hint: text.agentsEntryHint,
      onSelect: () => setMobileSection('agents') },
    renderSystemSettings ? { id: 'system', label: text.system, hint: text.systemEntryHint,
      onSelect: () => setDrawer({ kind: 'system' }) } : null,
    renderUserProfile ? { id: 'profile', label: text.profile,
      onSelect: () => setDrawer({ kind: 'profile' }) } : null,
    renderAnnouncements ? { id: 'announcements', label: announcementCopy.title,
      onSelect: () => setDrawer({ kind: 'announcements' }) } : null,
    renderCommandPanel ? { id: 'commands', label: commandPanelLabel,
      onSelect: () => setDrawer({ kind: 'commands' }) } : null,
    { id: 'manage', label: text.manageAgents,
      onSelect: () => setDrawer({ kind: 'agents', add: false, nonce: Date.now() }) },
    { id: 'refresh', label: refreshing ? text.refreshing : text.refresh,
      disabled: refreshing || !onRefresh, onSelect: () => onRefresh?.() },
  ].filter(Boolean);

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
    if (openSystemSettingsRequest) setDrawer({ kind:'system',request:openSystemSettingsRequest });
  }, [openSystemSettingsRequest]);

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
    <header className="control-panel-heading">
      {mobile && mobileSection === 'agents' ? <button type="button" data-ui-variant="quiet"
        className="control-panel-back" data-testid="control-panel-back"
        onClick={() => { setDrawer(null); setMobileSection('menu'); }}>
        <span aria-hidden="true">‹</span> {text.backToMenu}</button> : null}
      <h1>{text.title}</h1>
      {mobile ? null : <div className="control-panel-actions">
        {renderRosterControls?.({ label: text.groups, disabled: readOnly })}
        {renderCommandPanel ? <button type="button" data-ui-variant="secondary"
          onClick={() => setDrawer({ kind: 'commands' })}>
          {commandPanelLabel}</button> : null}
        <button type="button" data-ui-variant="secondary"
          onClick={() => setDrawer({ kind: 'agents', add: false, nonce: Date.now() })}>{text.manageAgents}</button>
        {renderUserProfile ? <button type="button" data-ui-variant="secondary"
          data-testid="control-panel-profile-entry"
          onClick={() => setDrawer({ kind: 'profile' })}>{text.profile}</button> : null}
        {renderSystemSettings ? <button type="button" data-ui-variant="secondary"
          data-testid="control-panel-system-entry"
          onClick={() => setDrawer({ kind: 'system' })}>{text.system}</button> : null}
        {renderAnnouncements ? <button type="button" data-ui-variant="secondary"
          data-testid="control-panel-announcements-entry"
          onClick={() => setDrawer({ kind: 'announcements' })}>{announcementCopy.title}</button> : null}
        <button type="button" data-ui-variant="secondary" data-testid="control-panel-refresh-entry"
          disabled={refreshing || !onRefresh}
          onClick={() => onRefresh?.()}>{refreshing ? text.refreshing : text.refresh}</button>
      </div>}
    </header>

    {mobile && mobileSection === 'menu' ? <nav className="control-panel-menu"
      data-testid="control-panel-mobile-menu" aria-label={text.title}>
      {mobileMenuEntries.map((entry) => <Fragment key={entry.id}>
        <button type="button"
          className="control-panel-menu-entry" data-testid={`control-panel-menu-${entry.id}`}
          disabled={entry.disabled === true} onClick={entry.onSelect}>
          <span className="control-panel-menu-copy">
            <strong dir="auto">{entry.label}</strong>
            {entry.hint ? <small dir="auto">{entry.hint}</small> : null}
          </span>
          <span aria-hidden="true" className="control-panel-menu-chevron">›</span>
        </button>
        {/* The phone menu lists the same sub-menu entries the desktop bar shows,
            so the grouping control keeps its place beside the Agent cards. */}
        {entry.id === 'agents' && renderRosterControls
          ? <div className="control-panel-menu-grouping" data-testid="control-panel-menu-grouping">
            {renderRosterControls({ label: text.groups, disabled: readOnly })}
          </div> : null}
      </Fragment>)}
    </nav> : <>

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
    </>}

    {drawer ? <ControlPanelDrawer
      title={drawer.kind === 'profile' ? text.profile
        : drawer.kind === 'system' ? text.system
          : drawer.kind === 'announcements' ? announcementCopy.title
            : drawer.kind === 'commands' ? commandPanelLabel
              : drawer.kind === 'identity' ? text.identity : drawer.add ? text.addAgent : text.manageAgents}
      text={text} onClose={closeDrawer}>
      {drawer.kind === 'commands' ? renderCommandPanel?.({ close: closeDrawer }) : null}
      {drawer.kind === 'profile' ? renderUserProfile?.() : null}
      {drawer.kind === 'system' ? renderSystemSettings?.() : null}
      {drawer.kind === 'announcements' ? renderAnnouncements?.() : null}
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
