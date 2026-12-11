import { useEffect, useRef, useState } from 'react';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { emitDebugUiEvent } from '../../uiObservability.js';
import { RosterLayoutClient, rosterContextKey, ROSTER_SOURCE_CHANGED_EVENT } from './rosterClient.js';
import { startVisiblePolling } from '../workbench-runtime/visiblePolling.js';
import { refreshModeRosterPollInterval } from '../workbench-runtime/refreshModePolicy.js';
import { retainEqualJson } from '../workbench-runtime/stableValuePolicy.js';
import { subscribeWorkbenchEvent } from '../workbench-runtime/workbenchEvents.js';

export function useRosterLayout({ connectionId, connectionScope, visible, refreshMode = 'normal' }) {
  const clientRef = useRef(null);
  if (!clientRef.current) clientRef.current = new RosterLayoutClient({ onEvent: emitDebugUiEvent });
  const client = clientRef.current;
  const [state, setState] = useState(client.state);
  const endpointFingerprint = connectionScope ? fingerprintText(String(connectionScope).trim()) : '';
  const context = { connectionId: connectionId || '', endpointFingerprint };
  const key = rosterContextKey(context);
  useEffect(() => client.subscribe(incoming => setState(previous => retainEqualJson(previous, incoming))), [client]);
  useEffect(() => { client.setContext({ connectionId: connectionId || '', endpointFingerprint }); }, [client, key]);
  useEffect(() => subscribeWorkbenchEvent(['workbench.roster.changed', 'canvas.events.reset'], event => {
    try {
      const scope = JSON.parse(event?.data || '{}').surface_id;
      if (scope && state.layout?.scope_id && scope !== state.layout.scope_id) return;
    } catch { /* An invalidation without metadata still reconciles the current source. */ }
    void client.load();
  }), [client, key, state.layout?.scope_id]);
  // Changing where groups come from must take effect now, not at the next poll:
  // the rows on screen belong to the previous authority until this reload runs.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    const reload = () => { void client.load(); };
    window.addEventListener(ROSTER_SOURCE_CHANGED_EVENT, reload);
    return () => window.removeEventListener(ROSTER_SOURCE_CHANGED_EVENT, reload);
  }, [client]);
  useEffect(() => {
    if (!visible) return undefined;
    const refresh = () => { if (document.visibilityState !== 'hidden') void client.load(); };
    const stop = startVisiblePolling(refresh, refreshModeRosterPollInterval(refreshMode), { immediate: true });
    window.addEventListener('focus', refresh);
    return () => { stop(); window.removeEventListener('focus', refresh); };
  }, [client, key, visible, refreshMode]);
  // Do not dispose a shared instance in StrictMode's synthetic cleanup/setup cycle.
  // Source changes abort pending work; subscription cleanup makes unmount safe.
  const presented = state.key === key ? state : { key, status: 'loading', layout: null, error: null, saving: false, source: '' };
  return {
    ...presented,
    refresh: () => client.load(),
    save: (draft, revision, source) => client.save(draft, revision, source),
  };
}
