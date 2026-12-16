import { Children, Fragment, cloneElement, isValidElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getRosterText, rosterFormat, rosterNamed, rosterUnavailableHint, rosterUnavailableStatus } from './rosterText.js';
import { projectAgentMembers, projectRosterSections, rosterMarkableUnreadMembers, rosterMemberPresence, rosterUnreadSummary, UNGROUPED_ID } from './rosterPolicy.js';
import { orderRosterSectionMembers, placeAbsentRosterMembers } from './rosterIntegrationPolicy.js';
import { captureRosterAnchor, restoreRosterAnchor } from './rosterScrollPolicy.js';
import RosterEditor from './RosterEditor.jsx';
import './roster.css';

export function RosterControls({ roster, agents, language, buttonLabel, disabled = false, presence = 'online',
  open: openProp, onOpenChange, hideTrigger = false }) {
  const text = getRosterText(language);
  // A host (the Control Panel's grouped navigation) may own the open state: its
  // Groups row is the trigger, so the toolbar button disappears while the editor
  // stays the real one.
  const [openState, setOpenState] = useState(false);
  const open = openProp === undefined ? openState : openProp;
  const setOpen = (next) => { setOpenState(next); onOpenChange?.(next); };
  const members = useMemo(() => projectAgentMembers(agents, roster?.layout?.scope_id), [agents, roster?.layout?.scope_id]);
  // A connection change and a group-source change both invalidate an open draft:
  // the draft belongs to the previous authority, so it is closed rather than
  // carried over and saved somewhere it was never opened against.
  // The first reading is not a change of authority: the panel may mount with
  // the Groups editor already open, and closing then would undo the row click.
  // A later connection or group-source change still closes the old draft.
  const rosterAuthority = useRef(null);
  useEffect(() => {
    const next = { key: roster?.key ?? '', source: roster?.source ?? '' };
    const previous = rosterAuthority.current;
    rosterAuthority.current = next;
    if (!previous || !previous.key) return;
    if (previous.key === next.key && previous.source === next.source) return;
    setOpen(false);
  }, [roster?.key, roster?.source]);
  if (!roster) return null;
  const message = roster.status === 'unsupported' ? text.unsupported
    : roster.status === 'loading' || roster.status === 'idle' ? text.loading
      : roster.status === 'stale' ? text.stale : roster.status === 'error' ? text.unavailable : '';
  return <div className="roster-controls roster-controls-toolbar">
    {hideTrigger ? null : <button type="button" data-ui-variant="secondary" disabled={disabled || roster.status !== 'ready' || roster.saving}
      onClick={() => setOpen(true)}>{buttonLabel || text.manage}</button>}
    {message ? <><small role="status">{message}</small><button type="button" disabled={roster.saving || roster.status === 'unsupported'} onClick={() => void roster.refresh()}>{text.retry}</button></> : null}
    {open && roster.layout ? <RosterEditor inline={hideTrigger} key={`${roster.key}:${roster.source || ''}`} roster={roster} members={members} language={language}
      presence={presence} onClose={() => setOpen(false)} /> : null}
  </div>;
}
function readCollapsed(key) {
  try { const value = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(value) ? new Set(value.filter(id => typeof id === 'string').slice(0, 129)) : new Set();
  } catch { return new Set(); }
}

/** Children remain the original AgentRegistry / ChatMode row elements and handlers. */
// A failed layout read still yields a flat list; the members only need *a*
// scope id, and nothing outside the flat branch reads this synthetic one.
const FLAT_SCOPE_ID = 'ungrouped';

export function RosterSections({ roster, agents, language, view, query = '', unreadByAgent = {}, revealAgentId = null,
  revealRequest = 0, onMarkGroupRead, presence = 'online', children }) {
  const layout = roster?.layout;
  const text = getRosterText(language);
  const rootRef = useRef(null); const anchor = useRef(null);
  const storageKey = `workbench-roster-collapse-v1:${layout?.scope_id || ''}:${view}`;
  const [collapseState, setCollapseState] = useState(() => ({ key: storageKey, ids: readCollapsed(storageKey) }));
  const collapsed = collapseState.key === storageKey ? collapseState.ids : new Set();
  const [expandedPages, setExpandedPages] = useState(new Set());
  // Group acknowledgement is confirmed by the unread service, never optimistically.
  const [markingGroups, setMarkingGroups] = useState(() => new Set());
  const [markErrors, setMarkErrors] = useState({});
  const [markAnnouncement, setMarkAnnouncement] = useState('');
  // The order each group was last shown in. A seat that goes briefly missing has
  // no recency of its own, so this is the only evidence of where it belongs.
  const shownOrder = useRef(new Map());
  const members = useMemo(() => projectAgentMembers(agents, layout?.scope_id), [agents, layout?.scope_id]);
  const allChildren = Children.toArray(children);
  const bySubject = new Map();
  const subjectOrder = new Map();
  for (const child of allChildren) if (isValidElement(child)) {
    // Prefer explicit data identity; React.Children prefixes element keys.
    const id = child.props['data-agent-id'];
    if (id) {
      bySubject.set(id, child);
      subjectOrder.set(id, subjectOrder.size);
    }
  }
  // What this list can prove about a saved seat with no live Agent: an
  // unreachable instance or a list that is still loading says nothing about
  // whether that Agent was removed.
  const memberPresence = rosterMemberPresence(roster, presence);
  const projection = projectRosterSections(layout, members, member => bySubject.has(member.subjectId), memberPresence);
  const listElement = () => view === 'chat' ? rootRef.current?.closest('.telegram-chat-list') : rootRef.current;
  const capture = () => { anchor.current = captureRosterAnchor(listElement()); };
  useEffect(() => { anchor.current = null; setCollapseState({ key: storageKey, ids: readCollapsed(storageKey) }); setExpandedPages(new Set()); }, [storageKey]);
  useEffect(() => {
    const element = listElement();
    if (!element || projection.legacy) return undefined;
    const remember = () => { anchor.current = captureRosterAnchor(element); };
    element.addEventListener('scroll', remember, { passive: true });
    return () => element.removeEventListener('scroll', remember);
  }, [view, storageKey, projection.legacy]);
  useLayoutEffect(() => { restoreRosterAnchor(listElement(), anchor.current); },
    [layout?.revision, collapseState, expandedPages, query]);
  useEffect(() => {
    if (!revealAgentId || !revealRequest || !layout?.groups.length) return;
    const group = projection.sections.find(section => section.all.some(member => member.subjectId === revealAgentId));
    if (group) setCollapseState(current => { const ids = new Set(current.key === storageKey ? current.ids : []); ids.delete(group.id); return { key: storageKey, ids }; });
    // Explicit navigation reveals once; incoming messages/revisions do not reopen groups.
  }, [revealRequest, storageKey]);
  const nextOrder = new Map();
  useLayoutEffect(() => { shownOrder.current = nextOrder; });
  const markGroupRead = async (section, label) => {
    if (!onMarkGroupRead || markingGroups.has(section.id)) return;
    const agentIds = rosterMarkableUnreadMembers(section, unreadByAgent);
    if (!agentIds.length) return;
    setMarkingGroups(current => new Set(current).add(section.id));
    setMarkErrors(current => {
      if (!Object.hasOwn(current, section.id)) return current;
      const next = { ...current }; delete next[section.id]; return next;
    });
    let outcome;
    try { outcome = await onMarkGroupRead(agentIds); } catch { outcome = { ok: false }; }
    setMarkingGroups(current => { const next = new Set(current); next.delete(section.id); return next; });
    if (outcome && outcome.ok !== false) {
      setMarkAnnouncement(rosterNamed(text.markGroupReadDone, label));
      return;
    }
    // A commit the service could only persist in part must not promise that the
    // counts are untouched; a commit whose receipt never came back must not
    // promise anything at all.
    const outcomeText = outcome?.code === 'unread_group_scope_limit'
      ? text.markGroupReadTooLarge
      : (outcome?.undetermined
        ? text.markGroupReadUndetermined
        : (outcome?.committed?.length ? text.markGroupReadPartial : text.markGroupReadFailed));
    setMarkErrors(current => ({ ...current, [section.id]: outcomeText }));
    setMarkAnnouncement(outcomeText);
  };
  if (projection.legacy) {
    // No groups exist yet, so the list is one flat run with no heading to hang
    // the action on. Show "mark all read" on its own row rather than inventing
    // an "Ungrouped" title.
    // A layout that failed to load leaves the same flat run: the rows are the
    // current Agents, so derive them from the agents rather than from the
    // missing scope (projectAgentMembers needs one and would return nothing).
    const flatMembers = members.length ? members : projectAgentMembers(agents, FLAT_SCOPE_ID);
    const flat = { id: UNGROUPED_ID, all: flatMembers };
    const flatUnread = view === 'chat' ? rosterUnreadSummary(flat, unreadByAgent) : null;
    const showFlatAction = Boolean(onMarkGroupRead) && (flatUnread?.count > 0);
    // The run and the live region stay mounted while the action row appears and
    // disappears: remounting the rows on the first unread would drop keyboard
    // focus, and unmounting the region would leave a success receipt nowhere to
    // land. Keys keep both subtrees in place.
    return <>
      <p key="mark-announcement" className="roster-visually-hidden" role="status" aria-live="polite">{markAnnouncement}</p>
      {showFlatAction ? <div key="mark-row" className="roster-mark-read-row">
        <button type="button" className="roster-section-mark-read" data-ui-variant="quiet"
          disabled={markingGroups.has(UNGROUPED_ID)}
          aria-label={text.markGroupRead}
          onClick={() => void markGroupRead(flat, text.markGroupRead)}>{text.markGroupRead}</button>
      </div> : null}
      {markErrors[UNGROUPED_ID] ? <small key="mark-error" className="roster-section-mark-error" role="alert">{markErrors[UNGROUPED_ID]}</small> : null}
      <Fragment key="roster-run">{children}</Fragment>
    </>;
  }
  return <div ref={rootRef} className={`roster-sections roster-sections-${view}`} onScrollCapture={capture}>
    <p className="roster-visually-hidden" role="status" aria-live="polite">{markAnnouncement}</p>
    {projection.sections.map(section => {
      const expanded = query.trim() || !collapsed.has(section.id);
      const unread = view === 'chat' ? rosterUnreadSummary(section, unreadByAgent) : null;
      const showMarkRead = Boolean(onMarkGroupRead) && unread?.count > 0;
      const markingGroup = markingGroups.has(section.id);
      const pageSize = view === 'registry' && !expandedPages.has(section.id) ? 12 : Infinity;
      const name = section.id === UNGROUPED_ID ? text.ungrouped : section.name;
      const liveRows = orderRosterSectionMembers(section.members, subjectOrder, view);
      const absent = section.all.filter(member => member.missing);
      // An absent seat sits where it last sat, next to the neighbours that are
      // still live; before that is known the saved order is the best evidence.
      const placed = placeAbsentRosterMembers(liveRows, absent,
        shownOrder.current.get(section.id) || section.all.map(member => member.id));
      nextOrder.set(section.id, placed.map(member => member.id));
      const needle = String(query || '').trim().toLocaleLowerCase();
      const shownAbsent = needle
        ? placed.filter(member => member.missing && String(member.label || '').toLocaleLowerCase().includes(needle))
        : placed.filter(member => member.missing);
      const rows = needle
        ? placed.filter(member => !member.missing || shownAbsent.includes(member))
        : placed;
      // Rows a filter hid are one number, whatever made them invisible.
      const hiddenRows = (section.hiddenCount || 0) + (absent.length - shownAbsent.length);
      const rowCount = rows.length;
      // The heading counts what is on screen; the "show all" action offers the rest.
      const headingCount = expanded ? Math.min(rowCount, pageSize) : section.all.length;
      return <section key={section.id} className="roster-section" aria-label={name}>
        <div className="roster-section-header">
          <button type="button" className="roster-section-heading" aria-expanded={Boolean(expanded)}
            data-roster-item-id={`group:${section.id}`} onClick={() => {
              capture(); const ids = new Set(collapsed); if (ids.has(section.id)) ids.delete(section.id); else ids.add(section.id);
              setCollapseState({ key: storageKey, ids }); try { localStorage.setItem(storageKey, JSON.stringify([...ids])); } catch {}
            }}>
            <span aria-hidden="true">{expanded ? '▾' : '▸'}</span><strong dir="auto">{name}</strong>
            <span className="roster-section-count">{headingCount}</span>
            {unread?.count > 0 ? <span>{rosterFormat(text.unread, unread.count)}</span> : null}
            {unread && (unread.unknown || unread.storageError || unread.syncError) ? <span title={text.unknownUnread} aria-label={text.unknownUnread}>~</span> : null}
          </button>
          {showMarkRead ? <button type="button" className="roster-section-mark-read" data-ui-variant="quiet"
            disabled={markingGroup}
            aria-label={rosterNamed(text.markGroupReadAria, name)}
            onClick={() => void markGroupRead(section, name)}>{text.markGroupRead}</button> : null}
        </div>
        {markErrors[section.id] ? <small className="roster-section-mark-error" role="alert">{markErrors[section.id]}</small> : null}
        {hiddenRows ? <small>{rosterFormat(text.hidden, hiddenRows)}</small> : null}
        {expanded ? <div className={view === 'registry' ? 'selector roster-member-grid' : 'roster-member-list'} role="list">
          {rows.slice(0, pageSize).map(member => member.missing
            ? <div key={member.id} className="roster-member-unavailable" role="listitem"
                data-roster-item-id={`member:${member.id}`} data-roster-group-id={section.id}
                data-roster-unavailable={member.unavailable} title={rosterUnavailableHint(text, member.unavailable)}>
                <span className="roster-member-unavailable-name" dir="auto">{member.label || text.unavailableUnknown}</span>
                <span className="roster-member-unavailable-status">{rosterUnavailableStatus(text, member.unavailable)}</span>
              </div>
            : cloneElement(bySubject.get(member.subjectId), {
                key: member.id, 'data-roster-item-id': `member:${member.id}`, 'data-roster-group-id': section.id,
              }))}
          {!rowCount && !hiddenRows ? <p className="roster-empty">{text.empty}</p> : null}
        </div> : null}
        {expanded && rowCount > pageSize ? <button type="button" onClick={() => {
          capture(); setExpandedPages(current => new Set([...current, section.id]));
        }}>{rosterFormat(text.more, rowCount)}</button> : null}
      </section>;
    })}
  </div>;
}
