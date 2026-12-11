import { useCallback, useEffect, useMemo, useState } from 'react';
import { pinnedMessageScope } from './pinnedMessageSync.js';
import { subscribeWorkbenchEvent } from '../workbench-runtime/workbenchEvents.js';

const SECTION_NAMES = new Set(['workzone', 'usage', 'status', 'jobs', 'systemPrompts', 'parkedTopics']);
const entries = new Map();

function entryFor(scope) {
  if (!entries.has(scope)) entries.set(scope, {
    scope, revision: 0, sections: {}, pending: 0, error: false,
    listeners: new Set(), queue: Promise.resolve(),
  });
  return entries.get(scope);
}
function notify(entry) {
  const snapshot = { scope: entry.scope, sections: { ...entry.sections }, error: entry.error };
  for (const listener of entry.listeners) listener(snapshot);
}
function validRecord(entry, payload) {
  return payload?.ok === true && payload.scope === entry.scope
    && Number.isSafeInteger(payload.revision) && payload.revision >= 0
    && payload.sections && typeof payload.sections === 'object' && !Array.isArray(payload.sections)
    && Object.entries(payload.sections).every(([key, value]) => SECTION_NAMES.has(key) && typeof value === 'boolean');
}
async function pull(entry) {
  try {
    const response = await fetch(`/api/chat/insight-sections/${encodeURIComponent(entry.scope)}`, {
      cache: 'no-store', credentials: 'same-origin',
    });
    const payload = await response.json();
    if (!response.ok || !validRecord(entry, payload)) return;
    if (!entry.pending && payload.revision >= entry.revision) {
      entry.revision = payload.revision;
      entry.sections = { ...payload.sections };
      notify(entry);
    }
  } catch { /* retain the last visible state and retry on a later refresh */ }
}
function update(entry, section, open) {
  if (!SECTION_NAMES.has(section) || typeof open !== 'boolean' || Boolean(entry.sections[section]) === open) return;
  entry.sections = { ...entry.sections, [section]: open };
  entry.pending += 1;
  entry.error = false;
  notify(entry);
  entry.queue = entry.queue.catch(() => {}).then(async () => {
    try {
      const response = await fetch(`/api/chat/insight-sections/${encodeURIComponent(entry.scope)}/${section}`, {
        method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ open }),
      });
      const payload = await response.json();
      if (!response.ok || !validRecord(entry, payload)) throw new Error('insight_update_failed');
      entry.revision = Math.max(entry.revision, payload.revision);
    } catch {
      // An interrupted write may have committed. Do not automatically repeat it.
      entry.error = true;
    } finally {
      entry.pending -= 1;
      notify(entry);
      if (!entry.pending) await pull(entry);
      if (!entry.pending && !entry.listeners.size && entries.get(entry.scope) === entry) {
        entries.delete(entry.scope);
      }
    }
  });
}

export function useInsightSections({ connectionId, connectionScope, agentId }) {
  const scope = useMemo(
    () => pinnedMessageScope(connectionId, agentId, connectionScope),
    [connectionId, agentId, connectionScope],
  );
  const [view, setView] = useState({ scope: null, sections: {}, error: false });
  useEffect(() => {
    if (!scope) return undefined;
    const entry = entryFor(scope);
    const receive = snapshot => setView(snapshot);
    entry.listeners.add(receive);
    notify(entry);
    const refresh = () => void pull(entry);
    refresh();
    const unsubscribe = subscribeWorkbenchEvent(
      ['workbench.insight_sections.changed', 'canvas.events.reset'], refresh,
      // Events may have been missed before the first open or during reconnect.
      { onOpen: refresh },
    );
    globalThis.addEventListener?.('focus', refresh);
    return () => {
      entry.listeners.delete(receive);
      if (!entry.pending && !entry.listeners.size && entries.get(scope) === entry) entries.delete(scope);
      unsubscribe();
      globalThis.removeEventListener?.('focus', refresh);
    };
  }, [scope]);
  const setSection = useCallback((section, open) => {
    if (scope) update(entryFor(scope), section, open);
  }, [scope]);
  return {
    sections: view.scope === scope ? view.sections : (scope ? entryFor(scope).sections : {}),
    error: view.scope === scope && view.error,
    setSection,
  };
}
