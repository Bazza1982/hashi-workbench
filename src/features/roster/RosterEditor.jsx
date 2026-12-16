import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DndContext, DragOverlay, KeyboardSensor, MouseSensor, pointerWithin,
  TouchSensor, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core';
import { rosterPointerCollision } from './rosterScrollPolicy.js';
import { createBrowserUuid } from '../../browserId.js';
import { getRosterText, rosterFormat, rosterUnavailableHint, rosterUnavailableStatus } from './rosterText.js';
import { materializeRosterDraft, rosterMemberPresence, unavailableMember, UNGROUPED_ID, addRosterGroup,
  renameRosterGroup, deleteRosterGroup, moveRosterGroups, moveRosterMembers,
  removeRosterReference } from './rosterPolicy.js';

function DragRow({ kind, itemId, groupId, label, disabled, children, className, ...props }) {
  const id = `${kind}:${itemId}`;
  const data = { kind, itemId, groupId, label };
  const drag = useDraggable({ id, data, disabled: disabled || itemId === UNGROUPED_ID });
  const drop = useDroppable({ id, data });
  return <div {...props} ref={drop.setNodeRef} data-roster-id={itemId}
    className={className + (drop.isOver ? ' is-over' : '') + (drag.isDragging ? ' is-dragging' : '')}>
    {itemId === UNGROUPED_ID ? null : <button type="button" data-ui-variant="quiet" className="roster-grip"
      disabled={disabled} ref={drag.setNodeRef} {...drag.attributes} {...drag.listeners} aria-label={label} title={label}>
      <svg aria-hidden="true" width="16" height="20" viewBox="0 0 16 20" fill="currentColor">
        {[4, 10, 16].map(y => <g key={y}><circle cx="5" cy={y} r="1.7" /><circle cx="11" cy={y} r="1.7" /></g>)}
      </svg>
    </button>}
    {children}
  </div>;
}

function rosterCollision(args) {
  const group = args.active.data.current.kind === 'group';
  const targets = args.droppableContainers.filter(({ data }) => !group ||
    (data.current.kind === 'group' && data.current.itemId !== UNGROUPED_ID));
  if (args.pointerCoordinates) return rosterPointerCollision(args.pointerCoordinates, targets);
  // Keyboard movement uses the grip's translated center.
  const rect = args.collisionRect;
  const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  return pointerWithin({ ...args, droppableContainers: targets, pointerCoordinates: point });
}

// Move by visible rows, independent of row height and the width of the grip.
function rosterKeyboardCoordinates(event, { context }) {
  if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.code)) return;
  const { active, over, collisionRect, droppableRects, droppableContainers } = context;
  const source = over || active;
  const kind = source.data.current.kind;
  const nextKind = event.code === 'ArrowLeft' ? 'group'
    : event.code === 'ArrowRight' ? active.data.current.kind : kind;
  const rows = droppableContainers.getEnabled()
    .filter(row => row.data.current.kind === nextKind && droppableRects.has(row.id)
      && !(active.data.current.kind === 'group' && row.data.current.itemId === UNGROUPED_ID))
    .map(row => ({ id: row.id, rect: droppableRects.get(row.id) }))
    .sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
  const step = event.code === 'ArrowUp' || event.code === 'ArrowLeft' ? -1 : 1;
  const index = kind !== nextKind ? 0 : rows.findIndex(row => row.id === source.id) + step;
  const target = rows[index]?.rect;
  if (!target) return;
  return { x: target.left + (target.width - collisionRect.width) / 2,
    y: target.top + (target.height - collisionRect.height) / 2 };
}

export default function RosterEditor({ roster, members, language, presence = 'online', inline = false, onClose }) {
  const text = getRosterText(language);
  const [draft, setDraft] = useState(() => materializeRosterDraft(roster.layout, members));
  const [baseRevision, setBaseRevision] = useState(roster.layout.revision);
  // The authority this draft belongs to, captured when it was opened. Reading it
  // again at save time is what let an old draft land on a freshly switched
  // source whenever the two copies happened to share a revision.
  const [draftSource, setDraftSource] = useState(roster.source || '');
  const [selected, setSelected] = useState([]); const [name, setName] = useState('');
  const [currentGroupId, setCurrentGroupId] = useState(draft.groups.find(g => g.member_ids.length)?.id ?? UNGROUPED_ID);
  const [dragging, setDragging] = useState(null);
  const [undo, setUndo] = useState(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all'); const [error, setError] = useState('');
  const [deleteId, setDeleteId] = useState(null); const dialogRef = useRef(null);
  const previousFocus = useRef(null); const initialMembers = useRef(new Set(members.map(member => member.id)));
  const memberMap = useMemo(() => new Map(members.map(member => [member.id, member])), [members]);
  const memberBySubject = useMemo(() => new Map(members.map(member => [member.subjectId, member])), [members]);
  // The editor reports a saved seat the same way the list does: what this list
  // can prove, never that the Agent was removed.
  const seatPresence = rosterMemberPresence(roster, presence);
  const filtered = Boolean(query.trim() || status !== 'all');
  const groups = [...draft.groups, { id: UNGROUPED_ID, name: text.ungrouped, member_ids: draft.ungrouped_member_ids }];
  const matches = (id, group) => {
    const member = memberMap.get(id); const agent = member?.data;
    const active = (agent?.isActive ?? agent?.is_active ?? true) !== false;
    if (status !== 'all' && (!member || (status === 'active' ? !active : active))) return false;
    // A seat outside this list has no status to filter on, but it still has a name to search for.
    const search = query.trim().toLocaleLowerCase();
    return !search || `${group.name} ${member?.label || id} ${member?.subjectId || ''}`.toLocaleLowerCase().includes(search);
  };
  const activeGroup = groups.find(group => group.id === currentGroupId) || groups[0];
  const displayed = !inline || filtered ? groups.filter(group => !filtered || group.member_ids.some(id => matches(id, group))
    || group.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) && status === 'all') : [activeGroup];
  const visibleIds = displayed.flatMap(group => group.member_ids.filter(id => matches(id, group)));
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: rosterKeyboardCoordinates }));
  const edit = (fn, moving = false) => {
    try {
      setDraft(fn(draft));
      setUndo(moving ? draft : null);
      if (error === 'invalid') setError('');
    } catch { setError('invalid'); }
  };
  const movingIds = id => selected.includes(id) ? selected : [id];
  const drop = ({ active, over }) => {
    setDragging(null);
    if (!over || over.id === active.id || roster.saving) return;
    const from = active.data.current;
    const to = over.data.current;
    if (from.kind === 'group') {
      if (filtered || to.kind !== 'group' || to.itemId === UNGROUPED_ID) return;
      const index = id => draft.groups.findIndex(group => group.id === id);
      edit(current => moveRosterGroups(current, from.itemId, index(to.itemId) - index(from.itemId)), true);
      return;
    }
    const ids = movingIds(from.itemId);
    const anchor = to.kind === 'member' ? to.itemId : null;
    if (anchor && (filtered || ids.includes(anchor))) return;
    const list = groups.find(group => group.id === to.groupId).member_ids;
    if (!anchor && ids.every(id => list.includes(id))) return;
    const after = from.groupId === to.groupId && list.indexOf(from.itemId) < list.indexOf(anchor);
    edit(current => moveRosterMembers(current, ids, to.groupId, { anchorId: anchor, after }), true);
    setSelected([]);
  };
  useEffect(() => {
    previousFocus.current = document.activeElement;
    dialogRef.current?.focus();
    return () => { previousFocus.current?.focus?.({ preventScroll: true }); };
  }, []);
  const onKeyDown = event => {
    if (dragging) return;
    if (event.key === 'Escape' && !roster.saving) { event.stopPropagation(); onClose(); }
    if (inline || event.key !== 'Tab') return;
    const nodes = [...dialogRef.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]')];
    const first = nodes[0]; const last = nodes.at(-1);
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };
  const save = async () => {
    try {
      const result = await roster.save(draft, baseRevision, draftSource);
      // Navigation may already have unmounted this editor while the save was in flight.
      if (!dialogRef.current) return;
      if (result.ok) onClose();
      else if (result.code === 'roster_source_changed') setError('sourceChanged');
      else if (result.code === 'roster_admin_required') setError('adminRequired');
      else if (result.code === 'roster_unknown_member' || result.code === 'roster_duplicate_member') setError('memberConflict');
      else setError(result.code === 'roster_revision_conflict' ? 'conflict' : 'uncertain');
    } catch { setError('invalid'); }
  };
  const reconcile = async keepDraft => {
    const fresh = await roster.refresh();
    if (!fresh || fresh.scope_id !== draft.scope_id) { setError('uncertain'); return; }
    if (!keepDraft) {
      setDraft(materializeRosterDraft(fresh, members));
      setSelected([]);
      setDraftSource(roster.source || draftSource);
    }
    setUndo(null); setBaseRevision(fresh.revision); setError('');
  };
  const modalHost = document.querySelector('.app') || document.body;
  const editor = (
    <section ref={dialogRef} className={'roster-editor' + (inline ? ' is-inline' : '')}
      role={inline ? 'region' : 'dialog'} aria-modal={inline ? undefined : true}
      aria-labelledby="roster-editor-title" aria-describedby="roster-editor-hint" tabIndex={-1} onKeyDown={onKeyDown}>
      <header className="roster-editor-header">
        <h2 id="roster-editor-title">{inline ? text.manage : text.title}</h2>
        <button type="button" data-ui-variant="secondary" disabled={!undo || roster.saving}
          onClick={() => { setDraft(undo); setUndo(null); setSelected([]); }}>{text.undo}</button>
      </header>
      <div className="roster-editor-body">
        <details className="roster-editor-intro">
          <summary id="roster-editor-hint">{text.dragHelp}</summary>
          <small>{text.dragKeys} {text.hint} {text.routeScope}</small>
        </details>
        <fieldset className="roster-edit-fields" disabled={roster.saving}>
          <div className="roster-editor-toolbar">
            <div className="roster-editor-tool-section roster-editor-create">
              <input aria-label={text.name} placeholder={text.name} value={name} maxLength={160} onChange={event => setName(event.target.value)} />
              <button type="button" data-ui-variant="secondary" disabled={!name.trim() || roster.saving} onClick={() => {
                try {
                  const id = `group-${createBrowserUuid()}`;
                  setDraft(addRosterGroup(draft, id, name)); setCurrentGroupId(id); setUndo(null);
                  setName(''); setQuery(''); setStatus('all'); if (error === 'invalid') setError('');
                }
                catch { setError('invalid'); }
              }}>{text.add}</button>
            </div>
            <div className="roster-editor-tool-section roster-editor-discovery">
              <input aria-label={text.search} placeholder={text.search} type="search" value={query} onChange={event => setQuery(event.target.value)} />
              <select aria-label={text.all} value={status} onChange={event => setStatus(event.target.value)}>
                {['all', 'active', 'inactive'].map(value => <option key={value} value={value}>{text[value]}</option>)}
              </select>
            </div>
          </div>
          <div className="roster-editor-bulk">
            <div className="roster-editor-selection">
              <strong aria-live="polite">{rosterFormat(text.selected, selected.length)}</strong>
              <div className="roster-editor-selection-actions">
                <button type="button" data-ui-variant="quiet" onClick={() => setSelected(current => [...new Set([...current, ...visibleIds])])}>{text.selectAll}</button>
                <button type="button" data-ui-variant="quiet" onClick={() => setSelected([])}>{text.clear}</button>
              </div>
            </div>
          </div>
          {filtered ? <p className="roster-editor-notice">{text.reorderFiltered}</p> : null}
          {members.some(member => !initialMembers.current.has(member.id)) ? <p className="roster-editor-notice" role="status">{text.newMembers}</p> : null}
          {members.some(member => member.identityVerified === false) ? <p className="roster-editor-notice" role="status">{text.unverifiedMembers}</p> : null}
          <DndContext sensors={sensors} collisionDetection={rosterCollision}
            onDragStart={({ active }) => setDragging(active.data.current)}
            onDragCancel={() => setDragging(null)} onDragEnd={drop}>
            <div className="roster-editor-workspace">
              <div className="roster-targets">
                {groups.map(group => <DragRow key={group.id} kind="group" itemId={group.id} groupId={group.id}
                  className="roster-target" label={`${text.drag} ${group.name}`} disabled={filtered || roster.saving}>
                  <button type="button" data-ui-variant="quiet" className="roster-target-name"
                    aria-pressed={inline && !filtered && group.id === activeGroup.id} title={group.name}
                    onClick={() => {
                      setCurrentGroupId(group.id); setDeleteId(null);
                      setQuery(''); setStatus('all');
                      if (!inline) dialogRef.current.querySelectorAll('.roster-editor-group')[groups.indexOf(group)]?.scrollIntoView({ block: 'nearest' });
                    }}><span>{group.name}</span><small>{group.member_ids.length}</small></button>
                </DragRow>)}
              </div>
              <div className="roster-editor-list">
              {!displayed.length ? <p className="roster-editor-empty">{text.empty}</p> : null}
              {displayed.map(group => <section key={group.id} className="roster-editor-group">
              <header className="roster-editor-group-header">
                <div className="roster-editor-group-title">
                  {group.id === UNGROUPED_ID ? <strong>{text.ungrouped}</strong> : <input
                    aria-label={text.name} defaultValue={group.name} key={`${group.id}:${baseRevision}`}
                    onBlur={event => { try {
                      if (event.target.value === group.name) return;
                      setDraft(renameRosterGroup(draft, group.id, event.target.value)); setUndo(null);
                      if (error === 'invalid') setError('');
                    }
                      catch { event.target.value = group.name; setError('invalid'); } }} />}
                </div>
                {group.id !== UNGROUPED_ID ? <div className="roster-editor-group-actions">
                  <button type="button" data-ui-density="compact" data-ui-variant="danger" disabled={roster.saving} onClick={() => setDeleteId(group.id)}>{text.remove}</button>
                </div> : null}
              </header>
              {deleteId === group.id ? <div className="roster-editor-confirmation" role="alert">
                <p>{text.confirmDelete}</p><div className="roster-editor-confirmation-actions">
                  <button type="button" data-ui-variant="danger" onClick={() => { edit(current => deleteRosterGroup(current, group.id)); setDeleteId(null); setCurrentGroupId(UNGROUPED_ID); }}>{text.confirm}</button>
                  <button type="button" data-ui-variant="secondary" onClick={() => setDeleteId(null)}>{text.cancel}</button>
                </div>
              </div> : null}
              {group.member_ids.filter(id => matches(id, group)).map(id => {
                const member = memberMap.get(id);
                const seat = member || unavailableMember(id, memberBySubject, seatPresence);
                return <DragRow key={id} kind="member" itemId={id} groupId={group.id} className="roster-editor-member"
                  label={`${text.drag} ${seat.label || text.unavailableUnknown}`} disabled={roster.saving}
                  data-roster-unavailable={member ? undefined : seat.unavailable}
                  title={member ? undefined : rosterUnavailableHint(text, seat.unavailable)}>
                  <label><input type="checkbox" checked={selected.includes(id)} onChange={event => setSelected(current => event.target.checked ? [...current, id] : current.filter(value => value !== id))} />
                    <span dir="auto">{seat.label || text.unavailableUnknown}</span>
                    {member ? null : <span className="roster-editor-member-status">{rosterUnavailableStatus(text, seat.unavailable)}</span>}</label>
                    {!member ? <button type="button" data-ui-density="compact" data-ui-variant="danger" onClick={() => { edit(current => removeRosterReference(current, id)); setSelected(current => current.filter(value => value !== id)); }}>{text.removeReference}</button> : null}
                </DragRow>;
              })}
              {!group.member_ids.length ? <p className="roster-editor-empty">{text.empty}</p> : null}
            </section>)}
              </div>
            </div>
            <DragOverlay dropAnimation={null} style={{ pointerEvents: 'none' }}>
              {dragging ? <span className="roster-ghost">{dragging.kind === 'member' && movingIds(dragging.itemId).length > 1
                ? rosterFormat(text.selected, selected.length) : dragging.label}</span> : null}
            </DragOverlay>
          </DndContext>
        </fieldset>
      </div>
      {error ? <div className="roster-editor-alert" role="alert"><p>{text[error] || text.invalid}</p>
        {['conflict', 'uncertain'].includes(error) ? <div className="roster-editor-alert-actions">
          <button type="button" data-ui-variant="secondary" disabled={roster.saving} onClick={() => void reconcile(false)}>{text.reload}</button>
          <button type="button" disabled={roster.saving} onClick={() => void reconcile(true)}>{text.reapply}</button>
        </div> : null}</div> : null}
      <footer className="roster-editor-footer">
        <button type="button" data-ui-variant="primary" disabled={roster.saving || roster.status !== 'ready' || ['conflict', 'uncertain'].includes(error)} onClick={() => void save()}>{roster.saving ? text.saving : text.save}</button>
        <button type="button" data-ui-variant="secondary" disabled={roster.saving} onClick={onClose}>{text.cancel}</button>
      </footer>
    </section>
  );
  return inline ? editor : createPortal(<div className="roster-modal-backdrop">{editor}</div>, modalHost);
}
