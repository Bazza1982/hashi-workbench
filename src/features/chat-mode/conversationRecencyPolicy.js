import { conversationSummary } from './conversationPolicy.js';

export const RECENCY_STORAGE_PREFIX = 'workbench-chat-recency-v1:';
export const MAX_RECENT_AGENTS = 512;
const MAX_STORAGE_LENGTH = 262144;
const EMPTY_MESSAGES = Object.freeze([]);
const validTime = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
const validOffset = (value) => Number.isSafeInteger(value) && value >= 0;
const validId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 256;

/** Connection IDs only: never put endpoints, credentials or message text in storage. */
export function conversationRecencyKey(connectionId) {
  if (typeof connectionId !== 'string' || !connectionId.trim() || connectionId.length > 512) return null;
  try { return `${RECENCY_STORAGE_PREFIX}${encodeURIComponent(connectionId)}`; }
  catch { return null; }
}

function boundedEntries(index) {
  return Object.entries(index || {})
    .filter(([id, entry]) => validId(id) && entry && validTime(entry.at))
    .sort((a, b) => b[1].at - a[1].at || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, MAX_RECENT_AGENTS)
    .map(([id, entry]) => [id, entry.at, validOffset(entry.offset) ? entry.offset : null]);
}

export function encodeConversationRecency(index) {
  return JSON.stringify({ version: 1, entries: boundedEntries(index) });
}

export function decodeConversationRecency(raw) {
  const empty = () => Object.create(null);
  if (typeof raw !== 'string' || raw.length > MAX_STORAGE_LENGTH) return empty();
  try {
    const data = JSON.parse(raw);
    if (data?.version !== 1 || !Array.isArray(data.entries) || data.entries.length > MAX_RECENT_AGENTS) return empty();
    const index = empty();
    for (const row of data.entries) {
      if (!Array.isArray(row) || row.length !== 3) continue;
      const [id, at, offset] = row;
      if (!validId(id) || !validTime(at) || !(offset === null || validOffset(offset))) continue;
      index[id] = { at, offset };
    }
    return index;
  } catch { return empty(); }
}

export function readConversationRecency(key, storage) {
  if (!key) return Object.create(null);
  try { return decodeConversationRecency((storage ?? globalThis.localStorage)?.getItem(key)); }
  catch { return Object.create(null); }
}

export function writeConversationRecency(key, index, storage) {
  if (!key) return false;
  try {
    const target = storage ?? globalThis.localStorage;
    if (!target) return false;
    target.setItem(key, encodeConversationRecency(index));
    return true;
  } catch { return false; }
}

/** Keep known recency through loading/errors/undated snapshots. A proven cursor
 * rewind or successful empty conversation clears stale recency. Old history is
 * never assigned the time of loading. Live message times remain authoritative
 * for forward progress, while the original registry array remains untouched.
 */
export function reconcileConversationRecency(previous = {}, agents = [], stateMap = {}, summaryFor = conversationSummary) {
  // An empty bootstrap list is not proof that all agents were deleted.
  if (!agents.length) return previous;
  const next = Object.create(null);
  for (const agent of agents) {
    if (!validId(agent.id)) continue;
    const cached = Object.hasOwn(previous, agent.id) ? previous[agent.id] : null;
    const state = stateMap[agent.id];
    const summary = summaryFor(state?.messages || EMPTY_MESSAGES);
    const ready = state?.hasTranscriptSnapshot === true && state?.historyStatus === 'ready';
    // A progress-only live window is not proof that the conversation was cleared.
    if (ready && !(state.messages || EMPTY_MESSAGES).length) continue;
    const offset = ready && validOffset(state.historyOffset) ? state.historyOffset : null;
    const rewound = offset !== null && validOffset(cached?.offset) && offset < cached.offset;
    const oldTime = !rewound && validTime(cached?.at) ? cached.at : null;
    const time = summary.time === null ? oldTime : Math.max(summary.time, oldTime ?? 0);
    if (time === null || !validTime(time)) continue;
    next[agent.id] = { at: time, offset: offset ?? (validOffset(cached?.offset) ? cached.offset : null) };
  }
  const encoded = encodeConversationRecency(next);
  return encoded === encodeConversationRecency(previous) ? previous : decodeConversationRecency(encoded);
}
