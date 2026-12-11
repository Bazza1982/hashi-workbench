import { useEffect, useMemo } from 'react';
import { emitDebugUiEvent } from '../../uiObservability.js';
import { conversationSummary } from './conversationPolicy.js';
import {
  conversationRecencyKey, encodeConversationRecency, readConversationRecency,
  reconcileConversationRecency, writeConversationRecency,
} from './conversationRecencyPolicy.js';

/** Controller-owned, so activity is retained even while Canvas/Console is open.
 * A fresh connection gets a fresh cache; the initial unknown connection never
 * writes into a shared "default" bucket. No messages or previews are persisted.
 */
export function useConversationRecency(connectionId, agents, stateMap) {
  const key = conversationRecencyKey(connectionId);
  const cache = useMemo(() => {
    const index = readConversationRecency(key);
    return { index, written: encodeConversationRecency(index), warned: false, summaries: new WeakMap() };
  }, [key]);
  const index = useMemo(() => reconcileConversationRecency(cache.index, agents, stateMap, messages => {
    if (!cache.summaries.has(messages)) cache.summaries.set(messages, conversationSummary(messages));
    return cache.summaries.get(messages);
  }),
    [cache, agents, stateMap]);
  useEffect(() => {
    cache.index = index;
    if (!key) return;
    const encoded = encodeConversationRecency(index);
    if (encoded === cache.written) return;
    if (writeConversationRecency(key, index)) {
      cache.written = encoded;
      cache.warned = false;
    } else if (!cache.warned) {
      cache.warned = true;
      emitDebugUiEvent('chat.recency_persist_failed', { persisted: false });
    }
  }, [key, cache, index]);
  return index;
}
