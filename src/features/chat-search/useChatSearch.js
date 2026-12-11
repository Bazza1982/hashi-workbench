import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { ChatSearchClient } from './chatSearchClient.js';
import { emitDebugUiEvent } from '../../uiObservability.js';
import { writeWorkbenchHistoryEntry } from '../chat-panel/imageViewerHistory.js';

export function useChatSearch({ connectionId, connectionScope = '', activeAgentId, mobile, visible, onReturnCurrent, disabled = false }) {
  const client = useMemo(() => new ChatSearchClient({ connectionId,
    report: (event, details) => emitDebugUiEvent(`search.${event}`, details),
  }), [connectionId, connectionScope]);
  const state = useSyncExternalStore(client.subscribe, client.getSnapshot, client.getSnapshot);
  useEffect(() => {
    if (disabled) client.suspend();
  }, [client, disabled]);
  const inputRef = useRef(null), triggerRef = useRef(null);
  const token = useRef(`search-${Math.random().toString(36).slice(2)}`);
  const lastMobile = useRef(mobile); lastMobile.current = mobile;
  const stageHistory = (pane, push = true) => {
    if (!lastMobile.current) return;
    const existing = window.history.state || {};
    if (existing.workbenchSearch?.token === token.current && existing.workbenchSearch.pane === pane) return;
    writeWorkbenchHistoryEntry(window, { ...existing, workbenchSearch: { token: token.current, pane } },
      window.location.href, { replace: !push });
  };
  const open = (agentId = null, trigger) => {
    if (disabled) return;
    triggerRef.current = trigger || document.activeElement;
    stageHistory('results', !client.state.open);
    client.open(agentId);
  };
  const select = hit => {
    document.activeElement?.blur?.();
    stageHistory('history', client.state.stage !== 'history');
    void client.select(hit);
  };
  const back = () => {
    const own = window.history.state?.workbenchSearch;
    if (lastMobile.current && own?.token === token.current && own.pane === 'history') window.history.back();
    client.backToResults();
  };
  const close = () => {
    const own = window.history.state?.workbenchSearch;
    if (lastMobile.current && own?.token === token.current && own.pane === 'results') window.history.back();
    client.close();
    requestAnimationFrame(() => {
      const target = triggerRef.current;
      if (target?.isConnected && !target.closest('[hidden]')) target.focus?.({ preventScroll: true });
    });
  };
  const returnCurrent = () => {
    const id = client.returnCurrent();
    const own = window.history.state?.workbenchSearch;
    if (own?.token === token.current) {
      const next = { ...window.history.state }; delete next.workbenchSearch; window.history.replaceState(next, '');
    }
    onReturnCurrent?.(id || activeAgentId);
  };
  useEffect(() => () => client.destroy(), [client]);
  useEffect(() => {
    if (!state.open || !visible || (mobile && state.stage !== 'results')) return undefined;
    const frame = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [state.focusRequest, state.open, visible, mobile, state.stage]);
  useEffect(() => {
    if (!visible || disabled) return undefined;
    const keydown = event => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        if (event.key.toLowerCase() === 'k') { event.preventDefault(); open(null); }
        else if (event.key.toLowerCase() === 'f' && activeAgentId) { event.preventDefault(); open(client.state.history?.hit.agent_id || activeAgentId); }
      } else if (event.key === 'Escape' && client.state.open) {
        event.preventDefault();
        if (lastMobile.current && client.state.stage === 'history') back(); else close();
      }
    };
    const popstate = event => {
      const own = event.state?.workbenchSearch;
      if (own?.token === token.current) {
        if (own.pane === 'history' && client.state.history) client.update({ open: true, stage: 'history' });
        else client.backToResults();
      } else if (client.state.open) client.close();
    };
    window.addEventListener('keydown', keydown);
    window.addEventListener('popstate', popstate);
    return () => { window.removeEventListener('keydown', keydown); window.removeEventListener('popstate', popstate); };
  }, [client, activeAgentId, disabled, visible]);
  return { client, state, inputRef, open, select, back, close, returnCurrent };
}
