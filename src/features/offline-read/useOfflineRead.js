import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createOfflineReadStorage } from './offlineReadStorage.js';
import { sameJsonValue } from '../workbench-runtime/stableValuePolicy.js';
import { clearConversationMediaStorage } from '../chat-panel/conversationMediaStorage.js';
import {
  clearOfflineReadConnectionMarker,
  inferOfflineReadConnectionMarker,
  makeOfflineSnapshot,
  mergeCommittedOfflineReadRows,
  sanitizeAgent,
  offlineReadConnectionMarker,
  offlineReadEnabled,
  offlineReadScope,
  offlineReadSnapshotFingerprint,
  offlineReadViewFromRows,
  patchOfflineSnapshotIdentity,
  resolveAgentSessionId,
  readOfflineReadConnectionMarker,
  selectOfflineReadRows,
  setOfflineReadEnabled,
  writeOfflineReadConnectionMarker,
} from './offlineReadPolicy.js';

const SNAPSHOT_WRITE_DEBOUNCE_MS = 750;

function updateStorageErrors(previous, operation, message) {
  if (message === null) {
    if (!(operation in previous)) return previous;
    const next = { ...previous };
    delete next[operation];
    return next;
  }
  if (previous[operation] === message) return previous;
  return { ...previous, [operation]: message };
}

function markerKey(marker) {
  return marker ? JSON.stringify([
    marker.accountId || '', marker.connectionId || '', marker.endpointFingerprint || '',
  ]) : '';
}

function newestContentAt(rows = []) {
  const newest = rows.reduce((max, row) => Math.max(max, Number(row.refreshedAt || 0)), 0);
  return newest || null;
}

export function useOfflineRead({ agents = [], sessions = {}, stateMap = {}, hashi = {}, system = null, selectedSessions = {} } = {}) {
  const storageRef = useRef(null);
  if (!storageRef.current) storageRef.current = createOfflineReadStorage();
  const pendingWritesRef = useRef(new Map());
  const writtenFingerprintsRef = useRef(new Map());
  const snapshotSourcesRef = useRef(new Map());
  const writeTimerRef = useRef(null);
  const writeGenerationRef = useRef(0);
  const flushPromiseRef = useRef(Promise.resolve());
  const reloadRevisionRef = useRef(0);
  const [enabled, setEnabledState] = useState(() => offlineReadEnabled());
  const [restored, setRestored] = useState([]);
  const [lastContentAt, setLastContentAt] = useState(null);
  const [storageErrors, setStorageErrors] = useState({});
  const storageErrorOperation = ['clear', 'preference', 'write', 'media_write', 'read', 'media_read']
    .find(operation => storageErrors[operation]) || null;
  const storageError = storageErrorOperation ? storageErrors[storageErrorOperation] : null;
  const projectionRef = useRef({ revision: 0, rows: [], lastContentAt: null });
  const handoffSnapshotsRef = useRef(new Map());
  const [handoffRevision, setHandoffRevision] = useState(0);
  const [browserOnline, setBrowserOnline] = useState(() => globalThis.navigator?.onLine !== false);
  const [authenticationRequired, setAuthenticationRequired] = useState(false);
  useEffect(() => {
    const change = event => setAuthenticationRequired(event.detail?.required === true);
    window.addEventListener('hashi:authentication-status', change);
    return () => window.removeEventListener('hashi:authentication-status', change);
  }, []);
  // A grace-buffered /api/system answer keeps `online: true` after the bridge went away
  // (connectionGraceFetch degradedSystemPayload), so only a confirmed-healthy report may
  // let an offline browser keep reading and writing.
  const bridgeReport = system?.bridge || {};
  const bridgeOnline = bridgeReport.online === true
    && bridgeReport.degraded !== true && bridgeReport.connection_status !== 'degraded';
  const connection = hashi.connections?.find((item) => item.id === hashi.active_connection);
  const connectionId = hashi.active_connection || '';
  const endpoint = connection?.remote_url || '';
  const accountId = String(system?.account_id || system?.accountId || system?.identity?.account_id || '');
  const activeMarker = useMemo(() => offlineReadConnectionMarker({ accountId, connectionId, endpoint }),
    [accountId, connectionId, endpoint]);
  const mediaNamespace = useMemo(() => activeMarker ? JSON.stringify([
    activeMarker, hashi.authorization_namespace || '', hashi.authenticated_instance_id || '',
  ]) : '', [activeMarker, hashi.authorization_namespace, hashi.authenticated_instance_id]);
  const enabledRef = useRef(enabled);
  const activeMarkerRef = useRef(activeMarker);
  enabledRef.current = enabled;
  activeMarkerRef.current = activeMarker;
  // A reachable bridge wins over the browser's own internet guess: a machine with no
  // internet still serves Workbench (and its local models) over loopback, so the
  // absence of a WAN link must not lock the reader into offline read-only mode.
  const bridgeDown = system?.bridge?.online === false;
  const connectionStatus = authenticationRequired ? 'authentication' : bridgeDown || (!browserOnline && !bridgeOnline)
    ? 'offline' : bridgeOnline ? 'online' : 'connecting';
  const readOnly = authenticationRequired || (enabled && connectionStatus === 'offline');

  const publishProjection = useCallback((rows) => {
    const nextRows = Array.isArray(rows) ? rows : [];
    const next = {
      revision: projectionRef.current.revision + 1,
      rows: nextRows,
      lastContentAt: newestContentAt(nextRows),
    };
    projectionRef.current = next;
    setRestored(next.rows);
    setLastContentAt(next.lastContentAt);
    return next;
  }, []);

  useEffect(() => {
    const onOnline = () => setBrowserOnline(true);
    const onOffline = () => setBrowserOnline(false);
    globalThis.addEventListener?.('online', onOnline);
    globalThis.addEventListener?.('offline', onOffline);
    return () => {
      globalThis.removeEventListener?.('online', onOnline);
      globalThis.removeEventListener?.('offline', onOffline);
    };
  }, []);

  const flushWrites = useCallback(async () => {
    writeTimerRef.current = null;
    const writes = [...pendingWritesRef.current.values()];
    pendingWritesRef.current.clear();
    if (!writes.length) {
      await flushPromiseRef.current.catch(() => {});
      return;
    }
    const generation = writeGenerationRef.current;
    const task = flushPromiseRef.current.catch(() => {}).then(async () => {
      if (generation !== writeGenerationRef.current) return;
      const changes = await storageRef.current.putMany(
        writes.map(({ snapshot }) => snapshot),
        { returnChanges: true },
      );
      if (generation !== writeGenerationRef.current) return;
      const committedScopes = new Set(changes.committed.map((snapshot) => snapshot.scope));
      const removedScopes = new Set(changes.removedScopes);
      let handoffChanged = false;
      for (const { snapshot, fingerprint } of writes) {
        if (committedScopes.has(snapshot.scope)) {
          writtenFingerprintsRef.current.set(snapshot.scope, fingerprint);
          const handoff = handoffSnapshotsRef.current.get(snapshot.scope);
          if (handoff?.fingerprint === fingerprint) {
            handoffSnapshotsRef.current.delete(snapshot.scope);
            handoffChanged = true;
          }
        }
        if (removedScopes.has(snapshot.scope)) writtenFingerprintsRef.current.delete(snapshot.scope);
      }
      if (handoffChanged) setHandoffRevision((revision) => revision + 1);
      const marker = activeMarkerRef.current;
      const currentRows = selectOfflineReadRows(projectionRef.current.rows, marker);
      const committed = selectOfflineReadRows(changes.committed, marker);
      const removesCurrent = currentRows.some((row) => removedScopes.has(row.scope));
      if (marker && (committed.length || removesCurrent)) {
        publishProjection(mergeCommittedOfflineReadRows(
          currentRows,
          { committed, removedScopes: changes.removedScopes },
          marker,
        ));
      }
      setStorageErrors(current => updateStorageErrors(current, 'write', null));
    }).catch((error) => {
      if (generation === writeGenerationRef.current) {
        for (const item of writes) {
          if (!pendingWritesRef.current.has(item.snapshot.scope)) {
            pendingWritesRef.current.set(item.snapshot.scope, item);
          }
        }
        setStorageErrors(current => updateStorageErrors(
          current, 'write', error?.message || 'offline_write_failed',
        ));
      }
    });
    flushPromiseRef.current = task;
    try { await task; } finally {
      if (flushPromiseRef.current === task) flushPromiseRef.current = Promise.resolve();
    }
  }, [publishProjection]);

  const queueSnapshot = useCallback((snapshot, fingerprint = offlineReadSnapshotFingerprint(snapshot)) => {
    if (writtenFingerprintsRef.current.get(snapshot.scope) === fingerprint
        || pendingWritesRef.current.get(snapshot.scope)?.fingerprint === fingerprint) return;
    pendingWritesRef.current.set(snapshot.scope, { snapshot, fingerprint });
    handoffSnapshotsRef.current.set(snapshot.scope, { snapshot, fingerprint });
    setHandoffRevision((revision) => revision + 1);
    if (writeTimerRef.current === null) {
      writeTimerRef.current = setTimeout(() => { void flushWrites(); }, SNAPSHOT_WRITE_DEBOUNCE_MS);
    }
  }, [flushWrites]);

  const reload = useCallback(async () => {
    const revision = ++reloadRevisionRef.current;
    const projectionRevision = projectionRef.current.revision;
    const requestedMarker = activeMarkerRef.current;
    const requestedMarkerKey = markerKey(requestedMarker);
    if (!enabledRef.current) { publishProjection([]); return []; }
    try {
      const rows = await storageRef.current.list();
      if (revision !== reloadRevisionRef.current
          || projectionRevision !== projectionRef.current.revision
          || !enabledRef.current
          || markerKey(activeMarkerRef.current) !== requestedMarkerKey) return [];
      const marker = requestedMarker || readOfflineReadConnectionMarker() || inferOfflineReadConnectionMarker(rows);
      const matching = selectOfflineReadRows(rows, marker);
      writtenFingerprintsRef.current.clear();
      for (const row of matching) writtenFingerprintsRef.current.set(row.scope, offlineReadSnapshotFingerprint(row));
      setStorageErrors(current => updateStorageErrors(current, 'read', null));
      publishProjection(matching);
      return matching;
    } catch (error) {
      if (revision !== reloadRevisionRef.current
          || projectionRevision !== projectionRef.current.revision
          || !enabledRef.current
          || markerKey(activeMarkerRef.current) !== requestedMarkerKey) return [];
      setStorageErrors(current => updateStorageErrors(
        current, 'read', error?.message || 'offline_read_failed',
      ));
      if (!projectionRef.current.rows.length) publishProjection([]);
      return projectionRef.current.rows;
    }
  }, [activeMarker, enabled, publishProjection]);

  useEffect(() => { void reload(); }, [reload]);

  useEffect(() => {
    if (!readOnly) return undefined;
    let cancelled = false;
    void (async () => {
      await flushWrites();
      if (!cancelled) await reload();
    })();
    return () => { cancelled = true; };
  }, [flushWrites, readOnly, reload]);

  useEffect(() => {
    if (!enabled || !connectionId) return undefined;
    writeOfflineReadConnectionMarker(activeMarker);
    return undefined;
  }, [activeMarker, connectionId, enabled]);

  useEffect(() => {
    if (!enabled || !bridgeOnline || !connectionId) return undefined;
    const refreshedAt = Date.now();
    const scopes = new Set();
    for (const agent of agents) {
      const state = stateMap[agent.id];
      if (!state?.sessionId || !Array.isArray(state.messages) || !state.messages.length) continue;
      const scope = offlineReadScope({ accountId, connectionId, endpoint, agentId: agent.id,
        sessionId: state.sessionId, contextGeneration: state.contextGeneration });
      scopes.add(scope);
      // A refresh publishes the Agent list, lifecycle included, before the
      // conversation it keeps on screen has been refilled. The messages here
      // can therefore still belong to the conversation this Agent replaced,
      // and writing the new Agent over them relabels a correct stored snapshot
      // with a creation that never owned it.
      const lifecycle = typeof agent.agent_lifecycle_id === 'string' ? agent.agent_lifecycle_id.trim() : '';
      // The conversation on screen is either the Agent's own -- every report
      // names it -- or an alternate the server confirmed for this creation.
      // A selected view can still be showing cached messages while the server
      // checks it, even when the primary metadata is missing.
      const picked = selectedSessions[agent.id];
      const isPicked = picked?.sessionId === state.sessionId;
      if (isPicked && (!picked.confirmed || picked.lifecycle !== lifecycle)) continue;
      const chosen = isPicked && Boolean(lifecycle);
      if (!chosen && resolveAgentSessionId(agent, state, sessions[agent.id]) !== state.sessionId) continue;
      const previous = snapshotSourcesRef.current.get(scope);
      // The Agent's own Session record describes its primary conversation; a
      // browsed alternate carries its own title, so do not borrow that label.
      const sessionRecord = sessions[agent.id];
      const namedSession = sessionRecord
        && (sessionRecord.id === state.sessionId || sessionRecord.session_id === state.sessionId)
        ? sessionRecord : null;
      const metadata = { agent: sanitizeAgent(agent), label: namedSession?.label || namedSession?.name || '', mediaNamespace };
      // Preview/progress updates can replace the array without changing any
      // committed message. Compare references before sanitizing or hashing.
      const committed = previous?.messages === state.messages ? previous.committed
        : state.messages.filter(message => !message?.activityTransient && !message?.optimistic);
      if (previous && sameJsonValue(previous.metadata, metadata)
          && previous.committed.length === committed.length
          && committed.every((message, index) => message === previous.committed[index])) {
        previous.messages = state.messages;
        queueSnapshot(previous.snapshot, previous.fingerprint);
        continue;
      }
      const snapshot = makeOfflineSnapshot({ scope, accountId, connectionId, endpoint,
        mediaNamespace, agent, session: namedSession || {}, state: { ...state, messages: committed }, refreshedAt });
      if (snapshot) {
        const fingerprint = offlineReadSnapshotFingerprint(snapshot);
        snapshotSourcesRef.current.set(scope, { messages: state.messages, committed, metadata, snapshot, fingerprint });
        queueSnapshot(snapshot, fingerprint);
      }
    }
    for (const scope of snapshotSourcesRef.current.keys()) {
      if (!scopes.has(scope)) snapshotSourcesRef.current.delete(scope);
    }
    return undefined;
  }, [accountId, agents, bridgeOnline, connectionId, enabled, endpoint, mediaNamespace, queueSnapshot, selectedSessions, sessions, stateMap]);

  // An Agent whose conversation this client never opens keeps whatever the
  // cache stored, and a cache written before identities were kept has none: its
  // saved group would lose that member on the first offline restore after an
  // upgrade. Repair those stored rows from the connected Agent list, by
  // immutable id, and only when the stored conversation is still the Agent's
  // current one: the id is a reusable route, so a rebuilt Agent reporting a new
  // session must not adopt the previous incarnation's snapshot.
  const identityRepairRef = useRef('');
  useEffect(() => {
    if (!enabled || !bridgeOnline || !connectionId || !activeMarker) return undefined;
    const identityByAgentId = new Map();
    for (const agent of agents) {
      const id = typeof agent?.id === 'string' ? agent.id.trim() : '';
      const lifecycle = typeof agent?.agent_lifecycle_id === 'string' ? agent.agent_lifecycle_id.trim() : '';
      if (!id || !lifecycle) continue;
      const state = stateMap[id];
      // An open conversation is refreshed by the snapshot write above; the
      // ones this client never opens are the ones that need repairing.
      if (state?.sessionId && Array.isArray(state.messages) && state.messages.length) continue;
      // The Agent's current conversation is the evidence that a stored snapshot
      // belongs to this creation; without it the row keeps its unconfirmed
      // state instead of borrowing a lifecycle it was never proven to have.
      const sessionId = resolveAgentSessionId(agent, state, sessions[id]);
      if (!sessionId) continue;
      identityByAgentId.set(id, { lifecycle, sessionId });
    }
    if (!identityByAgentId.size) return undefined;
    const signature = JSON.stringify([markerKey(activeMarker),
      [...identityByAgentId].map(([id, value]) => [id, value.lifecycle, value.sessionId]).sort()]);
    if (identityRepairRef.current === signature) return undefined;
    identityRepairRef.current = signature;
    let cancelled = false;
    void (async () => {
      try {
        const patched = await storageRef.current.patchRows((row) => (
          selectOfflineReadRows([row], activeMarker).length
            ? patchOfflineSnapshotIdentity(row, identityByAgentId)
            : null
        ));
        if (cancelled || !patched.length) return;
        // Publish from storage rather than from this scan so the restored rows
        // stay one consistent read instead of a mix of patched and not.
        await reload();
      } catch (error) {
        if (cancelled) return;
        identityRepairRef.current = '';
        setStorageErrors(current => updateStorageErrors(
          current, 'write', error?.message || 'offline_write_failed',
        ));
      }
    })();
    return () => { cancelled = true; };
  }, [activeMarker, agents, bridgeOnline, connectionId, enabled, reload, sessions, stateMap]);

  useEffect(() => () => {
    reloadRevisionRef.current += 1;
    writeGenerationRef.current += 1;
    if (writeTimerRef.current !== null) clearTimeout(writeTimerRef.current);
    writeTimerRef.current = null;
    pendingWritesRef.current.clear();
    handoffSnapshotsRef.current.clear();
  }, []);

  const setEnabled = useCallback(async (value) => {
    const next = Boolean(value);
    if (!setOfflineReadEnabled(next)) {
      setStorageErrors(current => updateStorageErrors(
        current, 'preference', 'offline_preference_save_failed',
      ));
      return { ok: false, error: 'offline_preference_save_failed' };
    }
    setStorageErrors(current => updateStorageErrors(current, 'preference', null));
    enabledRef.current = next;
    setEnabledState(next);
    globalThis.dispatchEvent?.(new CustomEvent('hashi:offline-read-policy', { detail: { enabled: next } }));
    if (!next) {
      reloadRevisionRef.current += 1;
      writeGenerationRef.current += 1;
      pendingWritesRef.current.clear();
      if (writeTimerRef.current !== null) clearTimeout(writeTimerRef.current);
      writeTimerRef.current = null;
      await flushPromiseRef.current.catch(() => {});
      let clearError = null;
      try { await clearConversationMediaStorage(); } catch (error) { clearError = error; }
      try { await storageRef.current.clear(); } catch (error) { clearError = clearError || error; }
      if (!clearError && !clearOfflineReadConnectionMarker()) {
        clearError = new Error('offline_marker_clear_failed');
      }
      if (clearError) {
        setStorageErrors(current => updateStorageErrors(
          current, 'clear', clearError?.message || 'offline_clear_failed',
        ));
        return { ok: false, error: clearError?.message || 'offline_clear_failed' };
      }
      setStorageErrors({});
      handoffSnapshotsRef.current.clear();
      setHandoffRevision((revision) => revision + 1);
      publishProjection([]); writtenFingerprintsRef.current.clear();
      snapshotSourcesRef.current.clear();
    }
    return { ok: true };
  }, [publishProjection]);

  const clear = useCallback(async () => {
    reloadRevisionRef.current += 1;
    writeGenerationRef.current += 1;
    pendingWritesRef.current.clear();
    if (writeTimerRef.current !== null) clearTimeout(writeTimerRef.current);
    writeTimerRef.current = null;
    await flushPromiseRef.current.catch(() => {});
    try {
      await clearConversationMediaStorage();
      await storageRef.current.clear();
    } catch (error) {
      const code = error?.message || 'offline_clear_failed';
      setStorageErrors(current => updateStorageErrors(current, 'clear', code));
      return { ok: false, error: code };
    }
    setStorageErrors({});
    pendingWritesRef.current.clear();
    writtenFingerprintsRef.current.clear();
    snapshotSourcesRef.current.clear();
    handoffSnapshotsRef.current.clear();
    setHandoffRevision((revision) => revision + 1);
    publishProjection([]);
    return { ok: true };
  }, [publishProjection]);

  const reportMediaStorageError = useCallback((operation, error) => {
    if (operation !== 'media_write' && operation !== 'media_read') return;
    setStorageErrors(current => updateStorageErrors(
      current, operation, error === null ? null : error?.message || 'offline_media_failed',
    ));
  }, []);

  const activeRestored = useMemo(() => {
    const rows = activeMarker ? selectOfflineReadRows(restored, activeMarker) : restored;
    const verified = Boolean(hashi.authorization_namespace || hashi.authenticated_instance_id);
    return verified ? rows.filter(row => !row.mediaNamespace || row.mediaNamespace === mediaNamespace) : rows;
  }, [activeMarker, restored, mediaNamespace, hashi.authorization_namespace, hashi.authenticated_instance_id]);
  const handoffRows = useMemo(() => {
    if (!readOnly || !activeMarker) return [];
    return selectOfflineReadRows(
      [...handoffSnapshotsRef.current.values()].map(({ snapshot }) => snapshot),
      activeMarker,
    );
  }, [activeMarker, handoffRevision, readOnly]);
  const displayedRows = useMemo(() => handoffRows.length
    ? mergeCommittedOfflineReadRows(activeRestored, { committed: handoffRows, removedScopes: [] }, activeMarker)
    : activeRestored, [activeMarker, activeRestored, handoffRows]);
  const restoredView = useMemo(() => offlineReadViewFromRows(displayedRows), [displayedRows]);
  const cachedStateMap = useMemo(() => offlineReadViewFromRows(activeRestored.filter(
    row => row.mediaNamespace === mediaNamespace,
  )).stateMap, [activeRestored, mediaNamespace]);
  const restoredByAgent = useMemo(() => Object.fromEntries(activeRestored.map((row) => [row.agent.id, row])), [activeRestored]);
  const cachedConnectionId = restoredView.connectionId || activeMarker?.connectionId || '';
  return {
    enabled, setEnabled, clear, readOnly, connectionStatus, storageError, storageErrorOperation, reportMediaStorageError,
    restored: activeRestored, restoredByAgent,
    cachedStateMap, mediaNamespace: readOnly ? restoredView.mediaNamespace || mediaNamespace : mediaNamespace,
    lastContentAt: readOnly ? restoredView.lastContentAt : lastContentAt, reload,
    agents: restoredView.agents, sessions: restoredView.sessions, stateMap: restoredView.stateMap,
    connectionId: cachedConnectionId, connectionScope: restoredView.connectionScope,
  };
}
