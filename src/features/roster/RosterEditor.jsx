import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createBrowserUuid } from '../../browserId.js';
import { getRosterText, rosterFormat, rosterUnavailableHint, rosterUnavailableStatus } from './rosterText.js';
import { materializeRosterDraft, rosterMemberPresence, unavailableMember, UNGROUPED_ID, addRosterGroup,
  renameRosterGroup, deleteRosterGroup, moveRosterGroups, moveRosterMembers, reorderRosterMember,
  removeRosterReference } from './rosterPolicy.js';

export default function RosterEditor({ roster, members, language, presence = 'online', onClose }) {
  const text = getRosterText(language);
  const [draft, setDraft] = useState(() => materializeRosterDraft(roster.layout, members));
  const [baseRevision, setBaseRevision] = useState(roster.layout.revision);
  // The authority this draft belongs to, captured when it was opened. Reading it
  // again at save time is what let an old draft land on a freshly switched
  // source whenever the two copies happened to share a revision.
  const [draftSource, setDraftSource] = useState(roster.source || '');
  const [selected, setSelected] = useState([]); const [name, setName] = useState('');
  const [target, setTarget] = useState(UNGROUPED_ID); const [query, setQuery] = useState('');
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
  const visibleIds = groups.flatMap(group => group.member_ids.filter(id => matches(id, group)));
  const edit = fn => { try { setDraft(fn(draft)); setError(''); } catch { setError('invalid'); } };
  useEffect(() => {
    previousFocus.current = document.activeElement;
    dialogRef.current?.focus();
    return () => { previousFocus.current?.focus?.({ preventScroll: true }); };
  }, []);
  const onKeyDown = event => {
    if (event.key === 'Escape' && !roster.saving) { event.stopPropagation(); onClose(); }
    if (event.key !== 'Tab') return;
    const nodes = [...dialogRef.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]')];
    const first = nodes[0]; const last = nodes.at(-1);
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };
  const save = async () => {
    try {
      const result = await roster.save(draft, baseRevision, draftSource);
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
    setBaseRevision(fresh.revision); setError('');
  };
  const modalHost = document.querySelector('.app') || document.body;
  return createPortal(<div className="roster-modal-backdrop">
    <section ref={dialogRef} className="roster-editor" role="dialog" aria-modal="true"
      aria-labelledby="roster-editor-title" aria-describedby="roster-editor-hint" tabIndex={-1} onKeyDown={onKeyDown}>
      <header className="roster-editor-header">
        <h2 id="roster-editor-title">{text.title}</h2>
        <button type="button" data-ui-variant="secondary" disabled={roster.saving} onClick={onClose}>{text.cancel}</button>
      </header>
      <div className="roster-editor-body">
        <div className="roster-editor-intro">
          <p id="roster-editor-hint">{text.hint}</p><small>{text.routeScope}</small>
        </div>
        <fieldset className="roster-edit-fields" disabled={roster.saving}>
          <div className="roster-editor-toolbar">
            <div className="roster-editor-tool-section roster-editor-create">
              <label className="roster-editor-field">{text.name}<input value={name} maxLength={160} onChange={event => setName(event.target.value)} /></label>
              <button type="button" data-ui-variant="secondary" disabled={!name.trim() || roster.saving} onClick={() => {
                try { const next = addRosterGroup(draft, `group-${createBrowserUuid()}`, name); setDraft(next); setName(''); setError(''); }
                catch { setError('invalid'); }
              }}>{text.add}</button>
            </div>
            <div className="roster-editor-tool-section roster-editor-discovery">
              <label className="roster-editor-field">{text.search}<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
              <label className="roster-editor-field roster-editor-filter">{text.all}<select value={status} onChange={event => setStatus(event.target.value)}>
                {['all', 'active', 'inactive'].map(value => <option key={value} value={value}>{text[value]}</option>)}
              </select></label>
            </div>
          </div>
          <div className="roster-editor-bulk">
            <div className="roster-editor-selection">
              <strong aria-live="polite">{rosterFormat(text.selected, selected.length)}</strong>
              <div className="roster-editor-selection-actions">
                <button type="button" onClick={() => setSelected(visibleIds)}>{text.selectAll}</button>
                <button type="button" data-ui-variant="quiet" onClick={() => setSelected([])}>{text.clear}</button>
              </div>
            </div>
            <div className="roster-editor-move">
              <label className="roster-editor-field">{text.target}<select value={target} onChange={event => setTarget(event.target.value)}>
                {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
              </select></label>
              <button type="button" data-ui-variant="primary" disabled={!selected.length || roster.saving} onClick={() => {
                edit(current => moveRosterMembers(current, selected, target)); setSelected([]);
              }}>{text.move}</button>
            </div>
          </div>
          {filtered ? <p className="roster-editor-notice">{text.reorderFiltered}</p> : null}
          {members.some(member => !initialMembers.current.has(member.id)) ? <p className="roster-editor-notice" role="status">{text.newMembers}</p> : null}
          {members.some(member => member.identityVerified === false) ? <p className="roster-editor-notice" role="status">{text.unverifiedMembers}</p> : null}
          <div className="roster-editor-list">
            {groups.map((group, groupIndex) => <section key={group.id} className="roster-editor-group">
              <header className="roster-editor-group-header">
                <div className="roster-editor-group-title">
                  {group.id === UNGROUPED_ID ? <strong>{text.ungrouped}</strong> : <input
                    aria-label={text.name} defaultValue={group.name} key={`${group.id}:${baseRevision}`}
                    onBlur={event => { try { setDraft(renameRosterGroup(draft, group.id, event.target.value)); setError(''); }
                      catch { event.target.value = group.name; setError('invalid'); } }} />}
                </div>
                {group.id !== UNGROUPED_ID ? <div className="roster-editor-group-actions">
                  <button type="button" data-ui-density="compact" disabled={filtered || groupIndex === 0 || roster.saving} onClick={() => edit(current => moveRosterGroups(current, group.id, -1))}>{text.up}</button>
                  <button type="button" data-ui-density="compact" disabled={filtered || groupIndex === draft.groups.length - 1 || roster.saving} onClick={() => edit(current => moveRosterGroups(current, group.id, 1))}>{text.down}</button>
                  <button type="button" data-ui-density="compact" data-ui-variant="danger" disabled={roster.saving} onClick={() => setDeleteId(group.id)}>{text.remove}</button>
                </div> : null}
              </header>
              {deleteId === group.id ? <div className="roster-editor-confirmation" role="alert">
                <p>{text.confirmDelete}</p><div className="roster-editor-confirmation-actions">
                  <button type="button" data-ui-variant="danger" onClick={() => { edit(current => deleteRosterGroup(current, group.id)); setDeleteId(null); setTarget(UNGROUPED_ID); }}>{text.confirm}</button>
                  <button type="button" data-ui-variant="secondary" onClick={() => setDeleteId(null)}>{text.cancel}</button>
                </div>
              </div> : null}
              {group.member_ids.filter(id => matches(id, group)).map(id => {
                const member = memberMap.get(id); const index = group.member_ids.indexOf(id);
                const seat = member || unavailableMember(id, memberBySubject, seatPresence);
                return <div key={id} className="roster-editor-member"
                  data-roster-unavailable={member ? undefined : seat.unavailable}
                  title={member ? undefined : rosterUnavailableHint(text, seat.unavailable)}>
                  <label><input type="checkbox" checked={selected.includes(id)} onChange={event => setSelected(current => event.target.checked ? [...current, id] : current.filter(value => value !== id))} />
                    <span dir="auto">{seat.label || text.unavailableUnknown}</span>
                    {member ? null : <span className="roster-editor-member-status">{rosterUnavailableStatus(text, seat.unavailable)}</span>}</label>
                  <div className="roster-editor-member-actions">
                    {!member ? <button type="button" data-ui-density="compact" data-ui-variant="danger" onClick={() => { edit(current => removeRosterReference(current, id)); setSelected(current => current.filter(value => value !== id)); }}>{text.removeReference}</button> : null}
                    <button type="button" data-ui-density="compact" disabled={filtered || index === 0 || roster.saving} onClick={() => edit(current => reorderRosterMember(current, group.id, id, -1))}>{text.up}</button>
                    <button type="button" data-ui-density="compact" disabled={filtered || index === group.member_ids.length - 1 || roster.saving} onClick={() => edit(current => reorderRosterMember(current, group.id, id, 1))}>{text.down}</button>
                  </div>
                </div>;
              })}
              {!group.member_ids.length ? <p className="roster-editor-empty">{text.empty}</p> : null}
            </section>)}
          </div>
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
  </div>, modalHost);
}
