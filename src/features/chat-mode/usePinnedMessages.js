import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  CHAT_PIN_EVENT_NAME,
  chatPinScopeFingerprint,
  parseChatPinChangedEvent,
} from '../../../shared/chat_pin_contract.js';
import { subscribeWorkbenchEvent } from '../workbench-runtime/workbenchEvents.js';
import { startVisiblePolling } from '../workbench-runtime/visiblePolling.js';
import { refreshModeUnreadPollInterval } from '../workbench-runtime/refreshModePolicy.js';
import { emitDebugUiEvent } from '../../uiObservability.js';
import {
  createPinnedChatMessage,
  normalizePinnedChatMessage,
} from './pinnedMessagePolicy.js';
import {
  createPinnedMessageRemoteStorage,
  pinnedMessageScope,
} from './pinnedMessageSync.js';

const PENDING_STORAGE_KEY = 'workbench.chat.pinned_messages.pending.v1';
const SCOPED_CACHE_STORAGE_KEY = 'workbench.chat.pinned_messages.scoped.v1';

function readScopedCache() {
  try {
    const raw = globalThis.sessionStorage?.getItem?.(SCOPED_CACHE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [scopeToken, value] of Object.entries(parsed)) {
      if (!scopeToken) continue;
      const normalized = normalizePinnedChatMessage(value);
      if (normalized) out[scopeToken] = normalized;
    }
    return out;
  } catch {
    return {};
  }
}

function writeScopedCacheEntry(scopeToken, message) {
  if (!scopeToken) return;
  try {
    const storage = globalThis.sessionStorage;
    if (!storage?.setItem || !storage?.removeItem) return;
    const current = readScopedCache();
    if (!message) delete current[scopeToken];
    else {
      const normalized = normalizePinnedChatMessage(message);
      if (!normalized) return;
      current[scopeToken] = normalized;
    }
    if (!Object.keys(current).length) storage.removeItem(SCOPED_CACHE_STORAGE_KEY);
    else storage.setItem(SCOPED_CACHE_STORAGE_KEY, JSON.stringify(current));
  } catch { /* Storage can be unavailable in private/SSR contexts. */ }
}

function readPendingMutations() {
  try {
    const raw = globalThis.sessionStorage?.getItem?.(PENDING_STORAGE_KEY);
    if (!raw) return new Map();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return new Map();
    const map = new Map();
    for (const [scopeToken, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object') continue;
      if (typeof entry.sequence !== 'number') continue;
      map.set(scopeToken, { message: entry.message ?? null, sequence: entry.sequence });
    }
    return map;
  } catch {
    return new Map();
  }
}

function writePendingMutations(map) {
  try {
    const storage = globalThis.sessionStorage;
    if (!storage?.setItem || !storage?.removeItem) return;
    if (!map.size) {
      storage.removeItem(PENDING_STORAGE_KEY);
      return;
    }
    storage.setItem(PENDING_STORAGE_KEY, JSON.stringify(Object.fromEntries(map)));
  } catch { /* Storage can be unavailable in private/SSR contexts. */ }
}

function agentIdSetKey(agents = []) {
  return JSON.stringify([...new Set(agents.map((agent) => String(agent?.id || '').trim()).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right)));
}

export function usePinnedMessages({
  agents = [],
  connectionId,
  connectionScope = '',
  readOnly = false,
  refreshMode = 'normal',
} = {}) {
  const [pinnedByScope, setPinnedByScope] = useState({});
  const pinnedByScopeRef = useRef(pinnedByScope);
  const remoteRef = useRef(null);
  const scopeQueueRef = useRef(new Map());
  const pendingRef = useRef(null);
  if (pendingRef.current === null) pendingRef.current = readPendingMutations();
  const mutationSequenceRef = useRef(
    Math.max(0, ...[...pendingRef.current.values()].map((item) => Number(item?.sequence || 0))),
  );
  pinnedByScopeRef.current = pinnedByScope;

  const agentKey = useMemo(() => agentIdSetKey(agents), [agents]);
  const scopeEntries = useMemo(() => {
    if (!connectionId) return [];
    return JSON.parse(agentKey).map((agentId) => ({
      agentId,
      scopeToken: pinnedMessageScope(connectionId, agentId, connectionScope),
    })).filter((entry) => entry.scopeToken);
  }, [agentKey, connectionId, connectionScope]);
  const scopeKey = useMemo(
    () => JSON.stringify(scopeEntries.map(({ agentId, scopeToken }) => [agentId, scopeToken])),
    [scopeEntries],
  );

  const pinnedByAgent = useMemo(() => {
    const next = {};
    for (const { agentId, scopeToken } of scopeEntries) {
      if (pinnedByScope[scopeToken]) next[agentId] = pinnedByScope[scopeToken];
    }
    return next;
  }, [pinnedByScope, scopeEntries]);

  const applyRecord = useCallback((scopeToken, record, remote, { ignorePending = false } = {}) => {
    if (remoteRef.current !== remote) return;
    if (!ignorePending && pendingRef.current.has(scopeToken)) return;
    const pin = record?.pin && !record.deleted ? record.pin : null;
    setPinnedByScope((current) => {
      const next = { ...current };
      if (pin) next[scopeToken] = pin;
      else delete next[scopeToken];
      return next;
    });
    writeScopedCacheEntry(scopeToken, pin);
  }, []);

  const flushScope = useCallback((scopeToken, remote = remoteRef.current) => {
    if (!remote || !scopeToken) return Promise.resolve();
    const prev = scopeQueueRef.current.get(scopeToken) || Promise.resolve();
    const next = prev.catch(() => {}).then(async () => {
      while (remoteRef.current === remote) {
        const pending = pendingRef.current.get(scopeToken);
        if (!pending) break;
        try {
          const result = await remote.write(scopeToken, pending.message);
          if (remoteRef.current !== remote) break;
          const latest = pendingRef.current.get(scopeToken);
          if (!latest || latest.sequence !== pending.sequence) continue;
          const record = result.records?.[scopeToken];
          if (!result.ok || !record) break;
          pendingRef.current.delete(scopeToken);
          writePendingMutations(pendingRef.current);
          applyRecord(scopeToken, record, remote, { ignorePending: true });
          break;
        } catch {
          // Keep the explicit user intent in memory/session storage and retry on
          // the next focus, visible poll, or Workbench event.
          break;
        }
      }
    });
    scopeQueueRef.current.set(scopeToken, next);
    return next;
  }, [applyRecord]);

  const flushPending = useCallback(async (remote = remoteRef.current) => {
    if (!remote) return;
    const tokens = [...pendingRef.current.keys()];
    await Promise.all(tokens.map((scopeToken) => flushScope(scopeToken, remote)));
  }, [flushScope]);

  const pullScopes = useCallback(async (scopeTokens, remote = remoteRef.current) => {
    if (!remote || !scopeTokens.length) return;
    try {
      await flushPending(remote);
      const result = await remote.pull(scopeTokens);
      if (remoteRef.current !== remote) return;
      for (const [scopeToken, record] of Object.entries(result.records)) {
        applyRecord(scopeToken, record, remote);
      }
    } catch (error) {
      if (remoteRef.current === remote && error?.partialResult?.records) {
        for (const [scopeToken, record] of Object.entries(error.partialResult.records)) {
          applyRecord(scopeToken, record, remote);
        }
      }
      // SSE is advisory and focus/poll retry. The last visible state remains
      // usable while the local Workbench service is temporarily unavailable.
    }
  }, [applyRecord, flushPending]);

  useEffect(() => {
    const entries = new Map(JSON.parse(scopeKey));
    const scopeTokens = [...entries.values()];
    const scopedCache = readScopedCache();
    setPinnedByScope((current) => {
      const next = {};
      for (const scopeToken of scopeTokens) {
        const pending = pendingRef.current.get(scopeToken);
        if (pending) {
          if (pending.message) next[scopeToken] = pending.message;
        } else if (current[scopeToken]) {
          next[scopeToken] = current[scopeToken];
        } else if (scopedCache[scopeToken]) {
          next[scopeToken] = scopedCache[scopeToken];
        }
      }
      return next;
    });
    if (!scopeTokens.length) {
      remoteRef.current = null;
      return undefined;
    }

    const remote = createPinnedMessageRemoteStorage();
    remoteRef.current = remote;
    let active = true;

    const hydrate = async () => {
      try {
        await flushPending(remote);
        const pulled = await remote.pull(scopeTokens);
        if (!active || remoteRef.current !== remote) return;
        for (const [scopeToken, record] of Object.entries(pulled.records)) {
          applyRecord(scopeToken, record, remote);
        }
      } catch (error) {
        if (active && remoteRef.current === remote && error?.partialResult?.records) {
          for (const [scopeToken, record] of Object.entries(error.partialResult.records)) {
            applyRecord(scopeToken, record, remote);
          }
        }
        // Preserve the scoped cache until service hydration succeeds.
      }
    };

    const unsubscribePin = subscribeWorkbenchEvent(CHAT_PIN_EVENT_NAME, (event) => {
      const change = parseChatPinChangedEvent(event);
      if (!change) return;
      const affected = scopeTokens.filter((scopeToken) => (
        change.scope_fingerprints.includes(chatPinScopeFingerprint(scopeToken))
      ));
      if (affected.length) void pullScopes(affected, remote);
    });
    const unsubscribeReset = subscribeWorkbenchEvent('canvas.events.reset', () => {
      void pullScopes(scopeTokens, remote);
    });
    const refresh = () => {
      if (globalThis.document?.visibilityState === 'hidden') return;
      void pullScopes(scopeTokens, remote);
    };
    const stopPolling = startVisiblePolling(
      refresh,
      refreshModeUnreadPollInterval(refreshMode),
    );
    globalThis.addEventListener?.('focus', refresh);
    void hydrate();

    return () => {
      active = false;
      unsubscribePin();
      unsubscribeReset();
      stopPolling();
      globalThis.removeEventListener?.('focus', refresh);
      remote.close();
      if (remoteRef.current === remote) remoteRef.current = null;
      scopeQueueRef.current.clear();
    };
  }, [applyRecord, flushPending, pullScopes, refreshMode, scopeKey]);

  const pinMessageToTop = useCallback((agent, message, messageKey) => {
    const agentId = String(agent?.id || '').trim();
    const scopeToken = scopeEntries.find((entry) => entry.agentId === agentId)?.scopeToken;
    const next = createPinnedChatMessage({ agent, message, messageKey });
    if (!scopeToken || !next) return;
    const previous = pinnedByScopeRef.current[scopeToken] || null;
    setPinnedByScope((current) => ({ ...current, [scopeToken]: next }));
    writeScopedCacheEntry(scopeToken, next);
    mutationSequenceRef.current += 1;
    pendingRef.current.set(scopeToken, {
      message: next,
      sequence: mutationSequenceRef.current,
    });
    writePendingMutations(pendingRef.current);
    emitDebugUiEvent('chat.pinned_message_set', {
      source_agent_id: agentId,
      replaced: Boolean(previous && previous.messageRef !== next.messageRef),
    });
    void flushScope(scopeToken);
  }, [flushScope, scopeEntries]);

  const clearPinnedMessage = useCallback((agentId) => {
    const sourceAgentId = String(agentId || '').trim();
    const scopeToken = scopeEntries.find((entry) => entry.agentId === sourceAgentId)?.scopeToken;
    if (!scopeToken) return;
    setPinnedByScope((current) => {
      const next = { ...current };
      delete next[scopeToken];
      return next;
    });
    writeScopedCacheEntry(scopeToken, null);
    mutationSequenceRef.current += 1;
    pendingRef.current.set(scopeToken, {
      message: null,
      sequence: mutationSequenceRef.current,
    });
    writePendingMutations(pendingRef.current);
    emitDebugUiEvent('chat.pinned_message_cleared', { source_agent_id: sourceAgentId });
    void flushScope(scopeToken);
  }, [flushScope, scopeEntries]);

  return { pinnedByAgent, pinMessageToTop, clearPinnedMessage };
}
