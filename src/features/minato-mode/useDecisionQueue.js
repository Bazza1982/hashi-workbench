import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { createBrowserUuid } from '../../browserId.js';
import { questionMatchesScope } from '../chat-panel/RunQuestionCards.jsx';
import { readPendingRequests } from '../chat-panel/permissionRequestDiscovery.js';
import { requestCommandUI } from '../command-menu/commandMenuClient.js';
import { normalizeCommandMenu } from '../command-menu/commandMenuPolicy.js';

// One poll feeds the whole console. A decision queue is small and a stale one is
// worse than a slightly late one, so this stays deliberately simple.
const POLL_MS = 5000;
// A menu that could not be read is retried on the next poll rather than wedging
// the row until the request changes.
const RETRY_MS = 8000;

function requestKey(entry) {
  return `${entry.agentId}:${entry.request.request_id}:${entry.request.revision}`;
}

function questionKey(entry) {
  return `${entry.agentId}:${entry.question.question_id}`;
}

function scopeKey(scope) {
  return `${scope.agentId}|${scope.sessionId}|${scope.contextGeneration}`;
}

function failureCode(caught) {
  return String(caught?.code || caught?.message || 'unknown').slice(0, 120);
}

/**
 * Runtime decisions that belong to Agent sessions rather than to a Canvas.
 *
 * The chat panel reads permission requests and run questions per session; the
 * console needs the same records for every Agent that has a session, and it must
 * decide through the same endpoints (the opaque `/safety prompt` command menu and
 * the run-question answer route). This hook is that fan-out and nothing more: it
 * keeps the session identity of each row so every decision travels with the
 * identity it was discovered under.
 */
export function useDecisionQueue({
  connectionId = '',
  connectionScope = '',
  language = 'en',
  scopes = [],
  visible = true,
} = {}) {
  const [entries, setEntries] = useState({ permission: [], questions: [], failed: false });
  const [menus, setMenus] = useState({});
  const [busyKey, setBusyKey] = useState('');
  const [error, setError] = useState('');
  const [retryTick, setRetryTick] = useState(0);
  const generation = useRef(0);
  const requested = useRef(new Set());
  const inflight = useRef(new Set());
  // Decisions the server has already accepted. The row leaves the queue at once
  // and stays out even if a read that started earlier still carries it.
  const settled = useRef(new Set());
  // Where the last read of each session stands, so one session can be published
  // without every other session having answered first.
  const slices = useRef({});
  const sliceRound = useRef({});
  const mounted = useRef(true);
  // The console re-renders often; the poll must key on the session identities,
  // not on the array instance, or every render would restart it.
  const scopesRef = useRef(scopes);
  scopesRef.current = scopes;
  const scopesKey = scopes
    .map((scope) => `${scope.agentId}|${scope.sessionId}|${scope.contextGeneration}`)
    .join(',');

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const headers = useMemo(() => ({
    'X-Workbench-Connection-Id': connectionId,
    'X-Workbench-Connection-Scope': fingerprintText(connectionScope || ''),
  }), [connectionId, connectionScope]);

  // Sessions are read and published one at a time. An Agent that is slow to
  // answer must not withhold the decisions the other sessions already returned,
  // and a round that outlives the poll interval must not be discarded just
  // because a newer round started.
  const publish = useCallback(() => {
    const scopesNow = scopesRef.current;
    const keep = new Set(scopesNow.map(scopeKey));
    for (const key of Object.keys(slices.current)) {
      if (keep.has(key)) continue;
      delete slices.current[key];
      delete sliceRound.current[key];
    }
    const permission = [];
    const questions = [];
    const live = new Set();
    let failed = false;
    for (const scope of scopesNow) {
      const slice = slices.current[scopeKey(scope)];
      if (!slice) continue;
      if (slice.failed) failed = true;
      for (const request of slice.permission) {
        const entry = { ...scope, request };
        const key = requestKey(entry);
        live.add(key);
        if (!settled.current.has(key)) permission.push(entry);
      }
      for (const question of slice.questions) {
        const entry = { ...scope, question };
        const key = questionKey(entry);
        live.add(key);
        if (!settled.current.has(key)) questions.push(entry);
      }
    }
    // A settled decision the server no longer reports has nothing left to hide.
    for (const key of [...settled.current]) {
      if (!live.has(key)) settled.current.delete(key);
    }
    setEntries({ permission, questions, failed });
  }, []);

  const read = useCallback(async (signal) => {
    const current = scopesRef.current;
    if (!visible || !connectionId || !connectionScope || !current.length) return;
    const mine = generation.current + 1;
    generation.current = mine;
    await Promise.all(current.map(async (scope) => {
      const key = scopeKey(scope);
      const slice = { permission: [], questions: [], failed: false };
      const publishSlice = () => {
        if (signal?.aborted || !mounted.current) return;
        // A round that started earlier must not overwrite what a later one read.
        if (mine < (sliceRound.current[key] || 0)) return;
        sliceRound.current[key] = mine;
        slices.current[key] = slice;
        publish();
      };
      try {
        const result = await readPendingRequests(
          scope.agentId, scope.sessionId, scope.contextGeneration, headers, signal,
        );
        if (result.partial) slice.failed = true;
        slice.permission.push(...result.requests);
      } catch (caught) {
        if (caught?.name === 'AbortError' || signal?.aborted) return;
        slice.failed = true;
      }
      try {
        const response = await fetch(`/api/run-questions/${encodeURIComponent(scope.sessionId)}`, {
          headers: { ...headers, 'Content-Type': 'application/json' },
          signal,
          cache: 'no-store',
        });
        const payload = await response.json();
        if (!response.ok || payload?.ok !== true || !Array.isArray(payload.questions)) {
          slice.failed = true;
          publishSlice();
          return;
        }
        for (const question of payload.questions) {
          if (question?.state === 'pending' && questionMatchesScope(question, scope)) {
            slice.questions.push(question);
          }
        }
      } catch (caught) {
        if (caught?.name === 'AbortError' || signal?.aborted) return;
        slice.failed = true;
      }
      publishSlice();
    }));
  }, [connectionId, connectionScope, headers, publish, scopesKey, visible]);

  useEffect(() => {
    if (!visible || !connectionId || !connectionScope || !scopesKey) return undefined;
    const controller = new AbortController();
    void read(controller.signal);
    const timer = setInterval(() => {
      if (!globalThis.document?.hidden) void read(controller.signal);
    }, POLL_MS);
    const onFocus = () => void read(controller.signal);
    globalThis.addEventListener?.('focus', onFocus);
    return () => {
      clearInterval(timer);
      globalThis.removeEventListener?.('focus', onFocus);
      controller.abort();
    };
  }, [connectionId, connectionScope, read, scopesKey, visible]);

  const permissionKey = entries.permission.map(requestKey).join(',');

  // A permission request is decided through an opaque command menu, so the menu
  // is read once per request revision and then offered as its own buttons.
  //
  // The read owns its own lifetime on purpose. Queue changes (a second request
  // arriving, one being decided elsewhere) must not cancel a read that is already
  // in flight: a request that is still pending has to finish loading, and a
  // cancelled read would leave it marked as requested with only "reading" forever.
  const loadMenu = useCallback(async (entry, key) => {
    try {
      const scope = {
        connectionId,
        language,
        sessionId: entry.sessionId,
        contextGeneration: entry.contextGeneration,
      };
      const opened = await requestCommandUI(
        entry.agentId,
        { op: 'open', command: `/safety prompt ${entry.request.request_id}` },
        scope,
      );
      const message = (opened.payload.messages || [])
        .find((item) => normalizeCommandMenu(item.command_ui)?.rows.length);
      const menu = message ? normalizeCommandMenu(message.command_ui) : null;
      if (!opened.ok || !menu) throw Object.assign(new Error('permission_menu_unavailable'));
      // Fence: a menu issued for one revision must not be pressed for another.
      const { requests } = await readPendingRequests(
        entry.agentId, entry.sessionId, entry.contextGeneration, headers,
      );
      const current = requests.find((item) => item.request_id === entry.request.request_id);
      if (!current || current.revision !== entry.request.revision) {
        throw Object.assign(new Error('permission_request_changed'));
      }
      if (!mounted.current) {
        requested.current.delete(key);
        return;
      }
      setMenus((value) => ({ ...value, [key]: { state: 'ready', menu } }));
    } catch (caught) {
      if (!mounted.current) {
        requested.current.delete(key);
        return;
      }
      setMenus((value) => ({ ...value, [key]: { state: 'failed', code: failureCode(caught) } }));
      requested.current.delete(key);
      setTimeout(() => {
        if (mounted.current) setRetryTick((value) => value + 1);
      }, RETRY_MS);
    } finally {
      inflight.current.delete(key);
    }
  }, [connectionId, headers, language]);

  // Dispatch only starts reads nobody has started; the reads themselves are
  // independent of this effect's cleanup.
  useEffect(() => {
    for (const entry of entries.permission) {
      const key = requestKey(entry);
      if (requested.current.has(key) || inflight.current.has(key)) continue;
      requested.current.add(key);
      inflight.current.add(key);
      setMenus((current) => ({ ...current, [key]: { state: 'loading' } }));
      void loadMenu(entry, key);
    }
  }, [loadMenu, permissionKey, retryTick]);

  // Menus of requests that are gone must not keep an entry alive. A read that is
  // still in flight is not gone: it keeps its row and its chip until it settles.
  useEffect(() => {
    const keep = new Set(entries.permission.map(requestKey));
    for (const key of [...requested.current]) {
      if (!keep.has(key) && !inflight.current.has(key)) requested.current.delete(key);
    }
    setMenus((current) => {
      const next = {};
      let changed = false;
      for (const [key, value] of Object.entries(current)) {
        if (keep.has(key) || inflight.current.has(key)) next[key] = value;
        else changed = true;
      }
      return changed ? next : current;
    });
  }, [permissionKey]);

  // The server has taken the decision: take the row out of the queue and let go
  // of the submit lock at once. A refresh can take as long as the slowest Agent,
  // and no other decision may wait for it. Keeping the id settled is what stops
  // the same decision from being submitted twice while the refresh is in flight.
  const settle = useCallback((key) => {
    settled.current.add(key);
    requested.current.delete(key);
    setMenus((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    publish();
  }, [publish]);

  const decidePermission = useCallback(async (row, button) => {
    const menu = menus[row.id]?.menu;
    if (!menu || button?.disabled || !button?.button_id || busyKey || settled.current.has(row.id)) return false;
    setBusyKey(row.id);
    setError('');
    try {
      const result = await requestCommandUI(row.agentId, {
        op: 'act',
        menu_id: menu.menu_id,
        revision: menu.revision,
        connection_key: menu.connection_key,
        button_id: button.button_id,
      }, {
        connectionId,
        language,
        sessionId: row.sessionId,
        contextGeneration: row.contextGeneration,
      });
      if (!result.ok) throw Object.assign(new Error('decision_unconfirmed'));
      settle(row.id);
    } catch (caught) {
      setError(failureCode(caught));
      return false;
    } finally {
      setBusyKey('');
    }
    void read();
    return true;
  }, [busyKey, connectionId, language, menus, read, settle]);

  const answerQuestion = useCallback(async (row, { optionId = '', text = '' } = {}) => {
    if (busyKey || settled.current.has(row.id)) return false;
    setBusyKey(row.id);
    setError('');
    try {
      const response = await fetch(
        `/api/run-questions/${encodeURIComponent(row.sessionId)}`
        + `/${encodeURIComponent(row.questionId)}/answer`,
        {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ option_id: optionId || null, text, idempotency_key: createBrowserUuid() }),
        },
      );
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok !== true) {
        throw Object.assign(new Error('answer_failed'), { code: String(payload?.error_code || `HTTP_${response.status}`) });
      }
      settle(row.id);
    } catch (caught) {
      setError(failureCode(caught));
      return false;
    } finally {
      setBusyKey('');
    }
    void read();
    return true;
  }, [busyKey, headers, read, settle]);

  return {
    answerQuestion,
    busyKey,
    decidePermission,
    error,
    failed: entries.failed,
    menus,
    permission: entries.permission,
    questions: entries.questions,
    refresh: read,
  };
}
