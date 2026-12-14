import { useCallback, useEffect, useRef, useState } from 'react';
import {
  remoteDiagnosticsView,
  backendConnectionDisplayName,
  backendConnectionStatusText,
  backendConnectionIgnored,
  backendConnectionNotMonitored,
  connectionRouteVerified,
  mergeProbeStatus,
} from './hashiConnectionPresentation.js';
import { peerConnectivityText } from './peerConnectivityText.js';
import { peerConnectivityDetail, peerConnectivityStatus } from './peerConnectivityPresentation.js';
import './remote-diagnostics.css';

async function postJson(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok || !payload) {
    const message = payload?.error || payload?.reason_code || `HTTP ${response.status}`;
    throw new Error(message);
  }
  return payload;
}

/**
 * Stable target identity for fencing: the saved connection id plus the
 * normalised Remote URL actually targeted. Changing the URL of the same
 * saved connection produces a new key and invalidates old responses.
 */
export function remoteDiagnosticsTargetKey(connection) {
  const id = String(connection?.id || '').trim().toLowerCase();
  let url = String(connection?.remote_url || '').trim();
  try {
    const parsed = new URL(url);
    url = `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/u, '')}`;
  } catch {
    url = url.replace(/\/+$/u, '');
  }
  return `${id}|${url}`;
}

/**
 * Remote diagnostics for any saved or discovered HASHI instance.
 *
 * The entry point never depends on a live Backend connection: the panel
 * lists every known instance (online, offline, failing, unconfirmed or
 * disabled), the selected target is a local panel state that NEVER switches
 * the current Backend, and one bounded diagnostics run per explicit user
 * action inspects that exact target. Repair is only offered when the
 * confirmed diagnosis contains a firewall fault the existing repair action
 * can actually fix; everything else is reported honestly.
 */
export default function HashiRemoteDiagnostics({
  connections = [], activeConnectionId = '', ui = {}, language, connectivityRefresh, connectivityVisible = true,
}) {
  const [open, setOpen] = useState(false);
  const [peerSnapshot, setPeerSnapshot] = useState(null);

  // Use the shell's existing system refresh cadence only while this panel is
  // visible. This read shows Remote's last status and never runs diagnostics.
  useEffect(() => {
    if (!open || !connectivityVisible || connectivityRefresh === undefined || document.hidden) {
      setPeerSnapshot(null);
      return undefined;
    }
    const controller = new AbortController();
    void fetch('/api/hashi/connectivity', { cache: 'no-store', signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(snapshot => {
        if (controller.signal.aborted) return;
        setPeerSnapshot(snapshot?.schema_version === 1 && snapshot.available === true && Array.isArray(snapshot.peers)
          ? { activeConnectionId, peers: snapshot.peers } : null);
      })
      .catch(() => { if (!controller.signal.aborted) setPeerSnapshot(null); });
    return () => controller.abort();
  }, [open, connectivityVisible, connectivityRefresh, activeConnectionId]);
  const [selectedKey, setSelectedKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [diagnostics, setDiagnostics] = useState(null);
  const [guidance, setGuidance] = useState(null);
  const [probeStatus, setProbeStatus] = useState(null);
  const [repairApplicable, setRepairApplicable] = useState(false);
  const [repairReason, setRepairReason] = useState('');
  const [unverifiedLocal, setUnverifiedLocal] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copiedDiagnose, setCopiedDiagnose] = useState(false);
  const [copiedRepair, setCopiedRepair] = useState(false);
  // The instance whose ignore/resume request is in flight: the row is disabled
  // while the answer is outstanding so one click cannot become two writes.
  const [monitorBusy, setMonitorBusy] = useState('');

  const openRef = useRef(false);
  const selectedKeyRef = useRef('');
  const listRef = useRef([]);
  const inFlightRef = useRef(null);
  // A run owns the marker it sets: a late response must never release the run
  // that replaced it, so the owner is compared alongside the marker.
  const inFlightOwnerRef = useRef(0);
  const requestSeqRef = useRef(0);
  const targetRef = useRef('');
  // The toggle is a real control: closing the panel must hand focus back to it
  // instead of dropping focus onto <body>, which loses the keyboard position.
  const toggleRef = useRef(null);
  const restoreFocusRef = useRef(false);

  useEffect(() => {
    if (open) { restoreFocusRef.current = true; return undefined; }
    if (!restoreFocusRef.current) return undefined;
    restoreFocusRef.current = false;
    const active = typeof document === 'undefined' ? null : document.activeElement;
    // Only reclaim focus when it was actually dropped by the unmounted panel;
    // never steal it from wherever the user moved next.
    if (!active || active === document.body) toggleRef.current?.focus();
    return undefined;
  }, [open]);

  // A lightweight recheck returns the freshly observed connections in its
  // response. They are used until the parent pushes a newer prop snapshot, so
  // the refresh is visible without re-running the deep Windows doctor.
  const [recheckSnapshot, setRecheckSnapshot] = useState(null);
  const list = Array.isArray(recheckSnapshot) && recheckSnapshot.length > 0
    ? recheckSnapshot
    : (Array.isArray(connections) ? connections : []);
  listRef.current = list;

  useEffect(() => {
    setRecheckSnapshot(null);
  }, [connections]);
  const selected = list.find((item) => remoteDiagnosticsTargetKey(item) === selectedKey) || null;
  const peerText = peerConnectivityText(language);
  const peers = peerSnapshot?.activeConnectionId === activeConnectionId ? peerSnapshot.peers : [];
  const peerFor = connection => connection?.enabled === false ? null : peers.find(peer => peer.instance_id === connection?.id);
  const peerDetail = peerConnectivityDetail(peerFor(selected), peerText, id =>
    backendConnectionDisplayName(list.find(item => item.id === id) || { id }));

  const resetPayload = useCallback(() => {
    setDiagnostics(null);
    setGuidance(null);
    setProbeStatus(null);
    setRepairApplicable(false);
    setRepairReason('');
    setUnverifiedLocal(false);
    setError('');
    setNotice('');
    setCopiedDiagnose(false);
    setCopiedRepair(false);
  }, []);

  const applyPayload = useCallback((payload, seq, target) => {
    if (!payload) return;
    if (requestSeqRef.current !== seq || targetRef.current !== target) return;
    if (!openRef.current) return;
    if (target !== selectedKeyRef.current) return;
    setError('');
    if (payload?.reason_code === 'ctl_path_unresolved') {
      // Local controller mapping for this connection is missing: say so
      // directly instead of showing an empty panel or implying the Remote
      // is broken.
      setDiagnostics(null);
      setGuidance(payload.guidance || null);
      setNotice(ui.remoteDiagnosticsLocalControllerMissing);
      return;
    }
    if (payload?.skipped) {
      setNotice(ui.remoteDiagnosticsInFlight);
      return;
    }
    if (payload?.connection_changed) {
      setNotice(ui.remoteDiagnosticsConnectionChanged);
      return;
    }
    setProbeStatus(payload?.probe_status || null);
    setRepairApplicable(payload?.repair_applicable === true);
    setRepairReason(payload?.repair_reason || '');
    if (payload?.unverified_local) {
      // The Remote could not be verified (offline) but the doctor produced a
      // valid local report. Show it as an unverified local diagnosis; repair
      // stays unavailable under the existing identity policy.
      setUnverifiedLocal(true);
      setDiagnostics(payload.diagnostics || null);
      setGuidance(payload.guidance || null);
      setNotice(payload?.repair_requested
        ? ui.remoteDiagnosticsUnverifiedRepairRefused
        : ui.remoteDiagnosticsUnverifiedLocal);
      return;
    }
    setUnverifiedLocal(false);
    if (payload?.binding && !payload.binding.ok) {
      setDiagnostics(null);
      setGuidance(payload.guidance || null);
      setNotice(payload?.repair_requested
        ? ui.remoteDiagnosticsRepairRefused
        : ui.remoteDiagnosticsBindingFailed);
      return;
    }
    if (payload?.execution_failed) {
      setDiagnostics(null);
      setGuidance(payload.guidance || null);
      setNotice(payload?.error || ui.remoteDiagnosticsFailed);
      return;
    }
    if (payload?.repair_requested) {
      if (payload?.repair_refused) {
        if (payload?.repair_refused_reason === 'repair_unavailable_unverified') {
          setNotice(ui.remoteDiagnosticsUnverifiedRepairRefused);
        } else if (payload?.repair_refused_reason === 'firewall_issue_not_auto_repairable') {
          setNotice(ui.remoteDiagnosticsRepairNotFixable);
        } else if (payload?.repair_refused_reason === 'repair_unavailable_conflicting') {
          setNotice(ui.remoteDiagnosticsRepairRefused);
        } else if (payload?.repair_refused_reason === 'route_verified_no_repair_needed') {
          // The target answered from this PC at the moment of the request, so
          // repair is unnecessary: say that rather than "declined".
          setNotice(ui.remoteDiagnosticsRouteVerifiedNoRepair);
        } else {
          setNotice(ui.remoteDiagnosticsRepairDeclined);
        }
      } else if (payload?.repair_outcome?.repaired) {
        setNotice(ui.remoteDiagnosticsRepairDone);
      } else if (payload?.repair_outcome?.uac_declined) {
        setNotice(ui.remoteDiagnosticsRepairDeclined);
      } else {
        setNotice(payload?.error || ui.remoteDiagnosticsRepairFailed);
      }
    }
    setDiagnostics(payload.diagnostics || null);
    setGuidance(payload.guidance || null);
  }, [ui]);

  // Fetch the diagnostics report for the currently selected connection. Only
  // the explicit per-target deep button (and its repair follow-up) calls this.
  const runDiagnostics = useCallback(async ({ repair = false } = {}) => {
    const selectedAtStart = listRef.current.find(
      (item) => remoteDiagnosticsTargetKey(item) === selectedKeyRef.current,
    ) || null;
    if (!selectedAtStart) return;
    const target = remoteDiagnosticsTargetKey(selectedAtStart);
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    targetRef.current = target;
    if (inFlightRef.current) return; // coalesce onto the in-flight run
    inFlightRef.current = target;
    inFlightOwnerRef.current = seq;
    setBusy(true);
    try {
      const payload = await postJson(
        `/api/hashi/connections/${encodeURIComponent(selectedAtStart.id)}/diagnostics`,
        repair ? { repair: true } : {},
      );
      applyPayload(payload, seq, target);
    } catch (err) {
      if (requestSeqRef.current === seq && targetRef.current === target && openRef.current) {
        resetPayload();
        setError(String(err?.message || ui.remoteDiagnosticsFailed));
      }
    } finally {
      if (inFlightRef.current === target && inFlightOwnerRef.current === seq) inFlightRef.current = null;
      if (requestSeqRef.current === seq && targetRef.current === target) {
        setBusy(false);
        // A target switch is never allowed to launch a deep run of its own:
        // the overview follows the newly selected connection, and the deep
        // Windows doctor stays an explicit per-target user action.
      }
    }
  }, [applyPayload, resetPayload, ui]);

  // Keep the selection valid across connection changes without ever
  // switching the Backend: follow the active connection only as a default
  // when the previous target disappeared or on first selection.
  useEffect(() => {
    const keys = list.map(remoteDiagnosticsTargetKey);
    if (selectedKeyRef.current && keys.includes(selectedKeyRef.current)) return;
    const active = list.find(
      (item) => String(item.id || '').toLowerCase() === String(activeConnectionId || '').toLowerCase(),
    );
    const next = active || list[0] || null;
    const nextKey = next ? remoteDiagnosticsTargetKey(next) : '';
    selectedKeyRef.current = nextKey;
    setSelectedKey(nextKey);
    resetPayload();
  }, [activeConnectionId, list, resetPayload, selectedKey]);

  // Opening the panel must be instant: it shows the connection, Remote/Core
  // state and the last check time that already exist. The 11-second Windows
  // deep run only happens when the user explicitly asks for it.
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  const selectTarget = useCallback((connection) => {
    const key = remoteDiagnosticsTargetKey(connection);
    if (!key || key === selectedKeyRef.current) return;
    selectedKeyRef.current = key;
    setSelectedKey(key);
    resetPayload();
  }, [resetPayload]);

  const recheck = useCallback(async () => {
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    targetRef.current = selectedKeyRef.current || '__discovery__';
    if (inFlightRef.current) return; // coalesce onto the in-flight run
    inFlightRef.current = '__recheck__';
    inFlightOwnerRef.current = seq;
    setBusy(true);
    // Recheck the connection this panel is showing. Passing no target would
    // let the server bypass the failed-route cooldown for the active backend
    // and leave the inspected (offline) instance unprobed.
    const selectedAtStart = listRef.current.find(
      (item) => remoteDiagnosticsTargetKey(item) === selectedKeyRef.current,
    ) || null;
    try {
      const refresh = await postJson('/api/hashi/discovery/recheck', {
        connection_id: selectedAtStart?.id || '',
      });
      if (requestSeqRef.current !== seq) return;
      if (!refresh?.ok) {
        // Discovery itself failed; it must never be reported as a successful
        // recheck: skip the diagnostics fetch and surface the refresh failure.
        resetPayload();
        setError(String(refresh?.error || ui.remoteDiagnosticsRecheckFailed));
        return;
      }
      if (!selectedKeyRef.current) {
        // Empty state: discovery only. Newly found instances appear through
        // the connections prop; nothing is fabricated locally.
        setNotice(refresh?.probed === true
          ? ui.remoteDiagnosticsNoConnectionsHint
          : ui.remoteDiagnosticsRecheckNoProbe);
        return;
      }
      if (refresh?.probed !== true) setNotice(ui.remoteDiagnosticsRecheckNoProbe);
      else setNotice('');
      // Lightweight recheck: apply the freshly observed connections and drop
      // any older per-target probe override. The 11-second Windows doctor
      // stays behind the explicit deep-diagnostics button.
      const freshConnections = Array.isArray(refresh?.connections) ? refresh.connections : null;
      setRecheckSnapshot(freshConnections);
      setProbeStatus(null);
      // A fresh observation can prove the selected route now answers. Repair
      // advertised by an older report must not survive that evidence: the
      // button is withdrawn and the panel says why.
      const freshSelected = freshConnections?.find(
        (item) => remoteDiagnosticsTargetKey(item) === selectedKeyRef.current,
      ) || null;
      if (connectionRouteVerified(freshSelected)) {
        setRepairApplicable(false);
        setRepairReason('route_verified_no_repair_needed');
      }
    } catch (err) {
      if (requestSeqRef.current === seq) {
        resetPayload();
        setError(String(err?.message || ui.remoteDiagnosticsRecheckFailed));
      }
    } finally {
      if (inFlightRef.current === '__recheck__' && inFlightOwnerRef.current === seq) inFlightRef.current = null;
      if (requestSeqRef.current === seq) setBusy(false);
    }
  }, [resetPayload, ui]);

  const repair = useCallback(async () => {
    if (!selected) return;
    if (!window.confirm(ui.remoteDiagnosticsRepairConfirm)) {
      setNotice(ui.remoteDiagnosticsRepairDeclined);
      return;
    }
    await runDiagnostics({ repair: true });
  }, [runDiagnostics, selected, ui]);

  const copyDiagnose = useCallback(async () => {
    const command = guidance?.diagnose_command || '';
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      setCopiedDiagnose(true);
    } catch {
      // Clipboard unavailable: the command text stays visible for manual copy.
    }
  }, [guidance]);

  const copyRepair = useCallback(async () => {
    const command = guidance?.repair_command || '';
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      setCopiedRepair(true);
    } catch {
      // Clipboard unavailable: the command text stays visible for manual copy.
    }
  }, [guidance]);

  const stateLabel = (state) => {
    const suffix = {
      ok: 'Ok',
      degraded: 'Degraded',
      offline: 'Offline',
      stale: 'Stale',
      unverified: 'Unverified',
    }[state] || 'Unknown';
    return ui[`remoteDiagnosticsState${suffix}`] || String(state || '');
  };

  // A deep probe re-measures the route. It does not necessarily carry the Core
  // lifecycle, so merging (instead of replacing) keeps a known Core state from
  // turning into "not provided by this version".
  const effectiveConnection = selected
    ? { ...selected, discovery_status: mergeProbeStatus(selected.discovery_status, probeStatus) }
    : null;
  // An ignored instance is not monitored: whatever was observed before it was
  // ignored is history, so the detail must not keep reporting the timeout that
  // made the user ignore it. The folded row keeps the one-click way back.
  const selectedIgnored = Boolean(effectiveConnection && effectiveConnection.enabled === false);
  const view = effectiveConnection && !selectedIgnored
    ? remoteDiagnosticsView(effectiveConnection, diagnostics, ui, Date.now(), { unverifiedAttribution: unverifiedLocal })
    : null;

  // Ignoring an instance is the saved connection's existing `enabled` flag:
  // nothing new is stored, and the PATCH answers with the fresh connection
  // list, so the panel reflects the change without state of its own.
  const setMonitored = useCallback(async (connection, monitored) => {
    const id = String(connection?.id || '').trim();
    if (!id || monitorBusy) return;
    setMonitorBusy(id.toLowerCase());
    setError('');
    try {
      const response = await fetch(`/api/hashi/connections/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: monitored }),
      });
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.error || `HTTP ${response.status}`);
      }
      if (Array.isArray(payload.connections)) setRecheckSnapshot(payload.connections);
      if (!monitored) {
        // A run issued before the ignore describes an instance that is no
        // longer monitored: drop it instead of letting it re-report the fault.
        const target = remoteDiagnosticsTargetKey(connection);
        if (targetRef.current === target) requestSeqRef.current += 1;
        // The lightweight recheck marks itself `__recheck__`, so matching only
        // the instance key left it holding the busy state for ever. Release the
        // marker here as well, and hand the owner back so the retired run
        // cannot free a later run's marker when its answer finally lands.
        const inFlight = inFlightRef.current;
        if (inFlight === target || (inFlight === '__recheck__' && targetRef.current === target)) {
          inFlightRef.current = null;
          inFlightOwnerRef.current = 0;
          setBusy(false);
        }
        // Ignoring the instance whose detail is open drops the fault it was
        // reporting; the panel falls back to the neutral ignored state.
        if (target === selectedKeyRef.current) resetPayload();
      }
      setNotice(monitored ? ui.remoteDiagnosticsResumed : ui.remoteDiagnosticsIgnored);
    } catch (err) {
      setError(String(err?.message || ui.remoteDiagnosticsFailed));
    } finally {
      setMonitorBusy('');
    }
  }, [monitorBusy, ui]);

  // Removing is not the same as ignoring: ignoring keeps the saved row and only
  // stops monitoring it, while removing deletes the record outright. A instance
  // that comes back is discovered, or added by hand, all over again.
  const removeTarget = useCallback(async (connection) => {
    const id = String(connection?.id || '').trim();
    if (!id || monitorBusy) return;
    setMonitorBusy(id.toLowerCase());
    setNotice('');
    setError('');
    try {
      const response = await fetch(`/api/hashi/connections/${encodeURIComponent(id)}`, { method: 'DELETE' });
      let payload = null;
      try { payload = await response.json(); } catch { payload = null; }
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.error || `HTTP ${response.status}`);
      }
      // The answer already carries the list without the removed row, so the
      // panel can show the result without a second round trip.
      if (Array.isArray(payload.connections)) setRecheckSnapshot(payload.connections);
      setNotice(ui.remoteDiagnosticsRemoved);
    } catch (err) {
      setError(String(err?.message || ui.remoteDiagnosticsFailed));
    } finally {
      setMonitorBusy('');
    }
  }, [monitorBusy, ui]);

  // Live targets stay visible so a dead saved connection cannot crowd out the
  // instance the user actually wants to inspect. Unreachable rows keep the
  // "saved · not connected" group; ignored rows get their own section at the
  // bottom, because "not connected" and "ignored on purpose" are different
  // facts and only the ignore list carries the one-click way back. Both stay
  // selectable and restorable.
  const liveTargets = list.filter((item) => !backendConnectionNotMonitored(item));
  const offlineTargets = list.filter(
    (item) => backendConnectionNotMonitored(item) && !backendConnectionIgnored(item),
  );
  const ignoredTargets = list.filter((item) => backendConnectionIgnored(item));
  const renderTarget = (item) => {
    const key = remoteDiagnosticsTargetKey(item);
    const active = key === selectedKey;
    const ignored = item?.enabled === false;
    // The selected backend is the one this Workbench is running on: ignoring it
    // would cut the app off from itself, so that card never offers the action.
    const isBackend = String(item?.id || '').toLowerCase()
      === String(activeConnectionId || '').toLowerCase();
    return (
      <div className="hashi-diagnostics-target-row" key={key}>
        <button
          type="button"
          className="hashi-diagnostics-target"
          aria-pressed={active}
          data-target={item.id}
          title={backendConnectionDisplayName(item)}
          onClick={() => selectTarget(item)}
        >
          <span className="hashi-diagnostics-target-name">{backendConnectionDisplayName(item)}</span>
          <span className="hashi-diagnostics-target-status">{peerConnectivityStatus(peerFor(item), peerText)
            || backendConnectionStatusText(item, ui)}</span>
        </button>
        {isBackend ? null : (
          <button
            type="button"
            className="hashi-diagnostics-target-action"
            data-ui-action={ignored ? 'resume-instance' : 'ignore-instance'}
            disabled={monitorBusy !== ''}
            // One click toggles the flag: an ignored instance becomes monitored
            // again, a monitored one stops being watched.
            onClick={() => setMonitored(item, ignored)}
          >
            {ignored ? ui.remoteDiagnosticsResume : ui.remoteDiagnosticsIgnore}
          </button>
        )}
        {/* A saved instance that is not the one this Workbench runs on can be
            forgotten here; that deletes the record, it does not disable it. */}
        {!isBackend && (ignored || backendConnectionNotMonitored(item)) ? (
          <button
            type="button"
            className="hashi-diagnostics-remove"
            data-remove={item.id}
            title={ui.remoteDiagnosticsRemove}
            disabled={monitorBusy !== ''}
            onClick={() => removeTarget(item)}
          >
            {ui.remoteDiagnosticsRemove}
          </button>
        ) : null}
      </div>
    );
  };

  const toggle = (
    <button
      ref={toggleRef}
      type="button"
      className="metric-chip theme-chip hashi-diagnostics-toggle"
      aria-expanded={open}
      title={ui.remoteDiagnosticsTitle}
      onClick={() => setOpen((value) => !value)}
    >
      {ui.remoteDiagnosticsOpen}
    </button>
  );

  return (
    <span className="hashi-diagnostics-wrap">
      {toggle}
      {open ? (
        <section
          className={`hashi-diagnostics-panel is-${view?.severity || 'unknown'}`}
          role="dialog"
          aria-label={ui.remoteDiagnosticsTitle}
        >
          <header className="hashi-diagnostics-header">
            <strong>{ui.remoteDiagnosticsTitle}</strong>
            <button type="button" onClick={() => setOpen(false)}>{ui.remoteDiagnosticsClose}</button>
          </header>

          {peerDetail ? (
            <div className="hashi-peer-detail" role="status">
              {peerDetail.direction ? <strong>{peerDetail.direction} · {peerDetail.affected}</strong> : null}
              {peerDetail.reason ? <span>{peerDetail.reason} {peerDetail.action}</span> : null}
              {peerDetail.recovery ? <span>{peerDetail.recovery}</span> : null}
            </div>
          ) : null}

          {list.length > 0 ? (
            <div className="hashi-diagnostics-targets" role="group" aria-label={ui.remoteDiagnosticsSelectTarget}>
              {liveTargets.map(renderTarget)}
              {offlineTargets.length > 0 ? (
                <details className="hashi-diagnostics-offline">
                  <summary>
                    {String(ui.remoteDiagnosticsSavedOfflineGroup || '')
                      .replace('{count}', String(offlineTargets.length))}
                  </summary>
                  {offlineTargets.map(renderTarget)}
                </details>
              ) : null}
              {ignoredTargets.length > 0 ? (
                <details className="hashi-diagnostics-offline hashi-diagnostics-ignored">
                  <summary>
                    {String(ui.remoteDiagnosticsIgnoredGroup || '')
                      .replace('{count}', String(ignoredTargets.length))}
                  </summary>
                  {ignoredTargets.map(renderTarget)}
                </details>
              ) : null}
            </div>
          ) : (
            <p className="hashi-diagnostics-note">
              {ui.remoteDiagnosticsNoConnections}
              <br />
              {ui.remoteDiagnosticsNoConnectionsHint}
            </p>
          )}


          {busy ? <p className="hashi-diagnostics-note" role="status">{ui.remoteDiagnosticsRun}</p> : null}
          {error ? <p className="hashi-diagnostics-note is-error" role="alert">{error}</p> : null}
          {notice ? <p className="hashi-diagnostics-note" role="status">{notice}</p> : null}
          {selectedIgnored ? (
            <p className="hashi-diagnostics-note">{ui.remoteDiagnosticsIgnoredDetail}</p>
          ) : null}

          {view ? (
            <ul className="hashi-diagnostics-rows">
              {view.rows.map((row) => {
                const displayState = row.display_state || row.state;
                const verificationNote = row.verification === 'stale'
                  ? ui.remoteDiagnosticsStateStale
                  : row.verification === 'unverified'
                    ? ui.remoteDiagnosticsStateUnverified
                    : '';
                const lastKnown = verificationNote && row.raw_state && row.raw_state !== 'unknown'
                  ? `${ui.remoteDiagnosticsLastKnown}: ${stateLabel(row.raw_state)}`
                  : '';
                // The state column already carries the verdict; repeating it as
                // the detail printed "正常 正常" (OK OK) under every healthy row.
                const stateText = stateLabel(displayState);
                const detailText = row.detail === stateText ? '' : row.detail;
                return (
                  <li key={row.key} className={`hashi-diagnostics-row is-${displayState}`} data-scope={row.scope_key}>
                    <span className="hashi-diagnostics-row-label">{row.label}</span>
                    <span className="hashi-diagnostics-row-state" data-state={displayState}>{stateText}</span>
                    {detailText || verificationNote || lastKnown ? (
                      <span className="hashi-diagnostics-row-detail">
                        {verificationNote ? `${verificationNote}; ` : ''}
                        {lastKnown ? `${lastKnown} · ` : ''}
                        {detailText}
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          {view?.last_verified ? (
            <p className="hashi-diagnostics-note">
              {ui.remoteDiagnosticsLastVerified}: {new Date(view.last_verified).toLocaleString()}
            </p>
          ) : null}
          {view?.lan_stale === true ? (
            <p className="hashi-diagnostics-note is-stale">{ui.remoteDiagnosticsStale}</p>
          ) : null}
          {view?.attribution_unverified ? (
            <p className="hashi-diagnostics-note">{ui.remoteDiagnosticsUnverifiedLocal}</p>
          ) : null}
          {view && !repairApplicable && repairReason === 'route_verified_no_repair_needed' ? (
            <p className="hashi-diagnostics-note">{ui.remoteDiagnosticsRouteVerifiedNoRepair}</p>
          ) : null}
          {view && !repairApplicable && repairReason === 'firewall_issue_not_auto_repairable' ? (
            <p className="hashi-diagnostics-note is-error">{ui.remoteDiagnosticsRepairNotFixable}</p>
          ) : null}
          {view && !repairApplicable && repairReason === 'repair_unavailable_manual_only' ? (
            <p className="hashi-diagnostics-note">{ui.remoteDiagnosticsLocalOnly}</p>
          ) : null}

          {guidance ? (
            <details className="hashi-diagnostics-guidance">
              <summary>{ui.remoteDiagnosticsManualTitle}</summary>
              <p className="hashi-diagnostics-note">{ui.remoteDiagnosticsRunOnTarget || ''}</p>
              {guidance.command_is_template ? (
                <p className="hashi-diagnostics-note">{ui.remoteDiagnosticsCommandTemplateNote}</p>
              ) : null}
              {guidance.diagnose_command ? (
                <div className="hashi-diagnostics-command">
                  <pre>{guidance.diagnose_command}</pre>
                  <button type="button" onClick={copyDiagnose}>
                    {copiedDiagnose ? ui.remoteDiagnosticsCopied : ui.remoteDiagnosticsCopyCommand}
                  </button>
                </div>
              ) : null}
              {guidance.repair_command ? (
                <div className="hashi-diagnostics-command">
                  <pre>{guidance.repair_command}</pre>
                  <button type="button" onClick={copyRepair}>
                    {copiedRepair ? ui.remoteDiagnosticsCopied : ui.remoteDiagnosticsCopyRepairCommand}
                  </button>
                </div>
              ) : null}
            </details>
          ) : null}

          {/* An ignored instance is not monitored, so it offers no recheck,
              deep run or repair: the folded row's one click resumes it. */}
          {selectedIgnored ? null : (
            <footer className="hashi-diagnostics-actions">
              <button type="button" disabled={busy} onClick={recheck}>
                {busy ? ui.remoteDiagnosticsRechecking : ui.remoteDiagnosticsRecheck}
              </button>
              <button type="button" data-ui-action="deep-diagnostics" disabled={busy} onClick={() => runDiagnostics({})}>
                {busy ? ui.remoteDiagnosticsRun : ui.remoteDiagnosticsRunDeep}
              </button>
              {repairApplicable && selected && !connectionRouteVerified(effectiveConnection) ? (
                <button type="button" data-ui-variant="primary" disabled={busy} onClick={repair}>
                  {busy ? ui.remoteDiagnosticsRepairing : ui.remoteDiagnosticsRepair}
                </button>
              ) : null}
            </footer>
          )}
        </section>
      ) : null}
    </span>
  );
}
