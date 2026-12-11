import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { workzoneManagementText } from './workzoneManagementText.js';
import { operationFailureDetails, operationFailureMessage } from '../../../shared/operation_failure_contract.js';

const SLOT_IDS = ['main', ...Array.from({ length:9 }, (_, index) => String(index + 1))];

function workzoneSnapshot(workzone, registryState) {
  if (workzone?.management_supported !== true || !Number.isSafeInteger(workzone.revision)
      || workzone.revision < 0 || !Array.isArray(workzone.slots)) return null;
  if (Number.isSafeInteger(registryState?.revision) && registryState.revision > workzone.revision) return null;
  const slots = new Map();
  for (const item of workzone.slots) {
    const slot = String(item?.slot_id || item?.slot || '');
    const path = typeof item?.path === 'string' ? item.path.trim() : '';
    if (!SLOT_IDS.includes(slot) || !path || slots.has(slot)) return null;
    slots.set(slot, { slot, path });
  }
  if (registryState?.revision === workzone.revision && Array.isArray(registryState.slots)) {
    const registrySlots = new Map();
    for (const item of registryState.slots) {
      const slot = String(item?.slot_id || item?.slot || '');
      const path = typeof item?.path === 'string' ? item.path.trim() : '';
      if (!SLOT_IDS.includes(slot) || !path || registrySlots.has(slot)) return null;
      registrySlots.set(slot, path);
    }
    if (registrySlots.size !== slots.size
        || [...slots].some(([slot, item]) => registrySlots.get(slot) !== item.path)) return null;
  }
  return { revision:workzone.revision, slots, free:SLOT_IDS.filter(slot => !slots.has(slot)) };
}

export function useWorkzoneManagement({ agentId, connectionId, connectionScope, language,
  workzone, registryState, refresh }) {
  const text = workzoneManagementText(language);
  const scope = JSON.stringify([connectionId || '', connectionScope || '', agentId || '']);
  const scopeRef = useRef({ value:scope, active:true });
  if (scopeRef.current.value !== scope) scopeRef.current = { value:scope, active:true };
  const token = scopeRef.current;
  const isCurrent = captured => captured.active && scopeRef.current === captured;
  const busyRef = useRef(false);
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState(false);
  const snapshot = workzoneSnapshot(workzone, registryState);
  const visible = Boolean(snapshot);
  const available = Boolean(snapshot && agentId && connectionId && connectionScope);
  const canEdit = zone => Boolean(available && snapshot.slots.get(String(zone.slot_id))?.path === zone.path);

  useEffect(() => {
    token.active = true;
    busyRef.current = false;
    setBusy(false);
    setDialog(null);
    return () => { token.active = false; };
  }, [token]);

  function open(mode, zone) {
    if (!available || busyRef.current || !['add', 'edit', 'remove'].includes(mode)) return;
    if (mode === 'add' && !snapshot.free.length) return;
    if (mode !== 'add' && !canEdit(zone)) return;
    const selected = mode === 'add' ? snapshot.free[0] : String(zone.slot_id);
    setDialog({ mode, slot:selected, path:mode === 'add' ? '' : zone.path,
      free:[...snapshot.free], revision:snapshot.revision, agentId, scope:token, error:'', failureDetail:null, locked:false,
      headers:{ 'Content-Type':'application/json', 'X-Workbench-Connection-Id':connectionId,
        'X-Workbench-Connection-Scope':fingerprintText(String(connectionScope).trim()) } });
  }

  function change(patch) {
    setDialog(current => current && !busyRef.current && !current.locked ? { ...current, ...patch, error:'', failureDetail:null } : current);
  }

  async function submit(event) {
    event?.preventDefault();
    const captured = dialog;
    if (!captured || captured.locked || busyRef.current || !isCurrent(captured.scope)) return;
    const path = captured.path.trim();
    if ((captured.mode === 'add' && !captured.free.includes(captured.slot))
        || (captured.mode !== 'remove' && (!path || [...path].length > 4096 || /[\u0000-\u001f\u007f]/u.test(path)))) {
      setDialog(previous => previous ? { ...previous, error:'invalid', failureDetail:null } : previous);
      return;
    }
    busyRef.current = true; setBusy(true);
    const root = `/api/agents/${encodeURIComponent(captured.agentId)}/workzones/${encodeURIComponent(captured.slot)}`;
    const removing = captured.mode === 'remove';
    const body = removing
      ? { expected_revision:captured.revision, authorization:'explicit_user_authorization' }
      : { expected_revision:captured.revision, mode:captured.mode === 'add' ? 'add' : 'replace', path };
    try {
      const response = await fetch(removing ? `${root}/delete-if-unchanged` : root, {
        method:removing ? 'POST' : 'PUT', headers:captured.headers, body:JSON.stringify(body),
      });
      const payload = await response.json().catch(() => null);
      if (!isCurrent(captured.scope)) return;
      const failureDetail=operationFailureDetails(payload);
      if (response.ok && payload?.ok === true) {
        setDialog(null);
      } else if (response.status === 409
          && ['workzone_revision_conflict', 'snapshot_changed', 'workzone_slot_occupied', 'workzone_slot_missing']
            .includes(payload?.error_code)) {
        setDialog(previous => previous ? { ...previous, error:'changed', failureDetail, locked:true } : previous);
      } else if (response.status === 400 && ['workzone_path_invalid', 'invalid_action'].includes(payload?.error_code)) {
        setDialog(previous => previous ? { ...previous, error:'invalid', failureDetail } : previous);
      } else {
        setDialog(previous => previous ? { ...previous, error:'uncertain', failureDetail, locked:true } : previous);
      }
    } catch {
      if (isCurrent(captured.scope)) setDialog(previous => previous
        ? { ...previous, error:'uncertain', failureDetail:null, locked:true } : previous);
    } finally {
      if (isCurrent(captured.scope)) { busyRef.current = false; setBusy(false); refresh(); }
    }
  }

  return { text, visible, available, busy, canAdd:Boolean(snapshot?.free.length), canEdit, dialog, open, change, submit,
    cancel:() => { if (!busyRef.current) setDialog(null); } };
}

export function WorkzoneManagementDialog({ management, portalRoot }) {
  const { dialog, text, busy, cancel, change, submit } = management;
  if (!dialog) return null;
  const removing = dialog.mode === 'remove';
  const title = dialog.mode === 'add' ? text.addTitle : removing ? text.removeTitle : text.editTitle;
  const onKeyDown = event => {
    if (event.key === 'Escape' && !busy) { event.preventDefault(); cancel(); return; }
    if (event.key !== 'Tab') return;
    const controls = [...event.currentTarget.querySelectorAll('input:not(:disabled),select:not(:disabled),button:not(:disabled)')];
    const first = controls[0], last = controls.at(-1);
    if (!first) return;
    if (event.shiftKey && (document.activeElement === first || !event.currentTarget.contains(document.activeElement))) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !event.currentTarget.contains(document.activeElement))) {
      event.preventDefault(); first.focus();
    }
  };
  return createPortal(
    <div className="insights-confirm-backdrop" onKeyDown={onKeyDown}>
      <form className="insights-confirm-surface is-workzone-management" role="dialog" aria-modal="true"
        aria-labelledby="workzone-management-title" onSubmit={event => void submit(event)}>
        <h2 id="workzone-management-title">{title}</h2>
        {removing ? <>
          <p>{text.removeHelp}</p><p dir="auto">{dialog.path}</p>
        </> : <>
          <div className="workzone-management-fields">
            {dialog.mode === 'add' ? <label>{text.slot}
              <select value={dialog.slot} disabled={busy || dialog.locked}
                onChange={event => change({slot:event.target.value})}>
                {dialog.free.map(slot => <option key={slot} value={slot}>{slot === 'main' ? text.main : slot}</option>)}
              </select>
            </label> : null}
            <label>{text.path}
              <input type="text" value={dialog.path} autoFocus disabled={busy || dialog.locked}
                onChange={event => change({path:event.target.value})} />
            </label>
          </div>
        </>}
        {dialog.error ? <p role="alert">{operationFailureMessage(dialog.failureDetail) || text[dialog.error]}</p> : null}
        <div className="insights-confirm-actions">
          <button type="button" autoFocus={removing} disabled={busy} onClick={cancel}>{text.cancel}</button>
          <button type="submit" data-ui-variant={removing ? 'danger' : 'primary'}
            disabled={busy || dialog.locked}>{removing ? text.confirmRemove : text.save}</button>
        </div>
      </form>
    </div>, portalRoot || document.body,
  );
}
