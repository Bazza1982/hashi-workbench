import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { conversationSummary } from '../src/features/chat-mode/conversationPolicy.js';
import { declaredMessageChannel, hchatReplyOriginOf, normalizeMessages } from '../src/features/chat-panel/messagePolicy.js';
import { writeDurableFile } from './state_file_durability.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');
// Rebuild disposable previews/cursors: older policies skipped visible system/command
// messages and noticed media whose copy lives only in the attachment caption, so a
// retained offset would never rediscover them. Bumping the version is the one-time
// rebuild: the next read starts from a snapshot instead of the stale cursor.
const SCHEMA_VERSION = 6;
const MAX_SCOPES = 16;
const MAX_AGENTS = 512;
const MAX_CANDIDATE_TEXT = 4096;
const MODES = new Set(['normal', 'power', 'high']);

function cleanText(value, maximum = 256) {
  return String(value || '').trim().slice(0, maximum);
}

function safeInteger(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

function safeTime(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 && number <= 8.64e15 ? number : null;
}

function normalizeMode(value) {
  const mode = String(value || '').trim().toLowerCase();
  return MODES.has(mode) ? mode : 'normal';
}

function activeAgent(agent) {
  if (!agent || agent.isActive === false || agent.is_active === false) return false;
  return !['inactive', 'stopped', 'deleted'].includes(String(agent.status || '').trim().toLowerCase());
}

export function conversationSessionScope(agent) {
  const canonical = cleanText(agent?.frontend_session_id || agent?.frontendSessionId, 256);
  return {
    sessionId: canonical || cleanText(agent?.session_id || agent?.sessionId, 256),
    contextGeneration: safeInteger(canonical
      ? agent?.frontend_context_generation ?? agent?.frontendContextGeneration
      : agent?.context_generation ?? agent?.contextGeneration),
  };
}

export function indexesCurrentConversation(requestedSessionId, agent) {
  const requested = cleanText(requestedSessionId, 256);
  if (!requested) return true;
  const current = conversationSessionScope(agent).sessionId;
  return Boolean(current && requested === current);
}

function candidateAttachments(message) {
  if (!Array.isArray(message.attachments)) return [];
  return message.attachments.map(attachment => ({
    caption: cleanText(attachment?.caption, 512) || null,
    filename: cleanText(attachment?.filename, 256) || null,
    semantic_role: cleanText(attachment?.semantic_role || attachment?.semanticRole, 64) || null,
  }));
}

function candidateReplyOrigin(from) {
  if (!from || typeof from !== 'object') return null;
  const agent = cleanText(from.agent, 128);
  const instance = cleanText(from.instance, 128);
  if (!agent && !instance) return null;
  return { agent: agent || '', instance: instance || '' };
}

function candidateMessage(message) {
  if (!message || typeof message !== 'object') return null;
  return {
    role: cleanText(message.role, 32),
    content: String(message.content || '').slice(0, MAX_CANDIDATE_TEXT),
    // A caption-only media notice has no body; without its caption the retained
    // candidate would drop out of the next incremental summary.
    attachments: candidateAttachments(message),
    contentFormat: cleanText(message.contentFormat, 32) || 'markdown',
    ...(message.plainContent ? { plainContent: String(message.plainContent).slice(0, MAX_CANDIDATE_TEXT) } : {}),
    source: cleanText(message.source, 128),
    timestamp: cleanText(message.timestamp, 80) || null,
    messageRef: cleanText(message.messageRef, 256) || null,
    sessionId: cleanText(message.sessionId, 256) || null,
    requestId: cleanText(message.requestId, 256) || null,
    runId: cleanText(message.runId, 256) || null,
    contextGeneration: safeInteger(message.contextGeneration),
    // The raw transcript keeps the receipt marker on presentation_channel.
    channel: cleanText(declaredMessageChannel(message), 64) || null,
    kind: cleanText(message.kind, 64) || null,
    // An incremental refresh rebuilds the summary from this candidate: a receipt
    // that lost its origin here would read back with an empty sender label.
    hchatReplyFrom: candidateReplyOrigin(hchatReplyOriginOf(message)),
    canonical: message.canonical === true,
    presentationOnly: message.presentationOnly === true,
    activityTransient: message.activityTransient === true,
    activityChannel: cleanText(message.activityChannel, 64) || null,
    streamPresentationEcho: message.streamPresentationEcho === true,
    updatedAt: cleanText(message.updatedAt, 80) || null,
    presentationEnabled: message.presentationEnabled,
    admittedToWorkbench: message.admittedToWorkbench,
    hidden: message.hidden === true,
    presentationChannel: cleanText(message.presentationChannel, 64) || null,
    hasVisibleContent: message.hasVisibleContent !== false,
    deliveryClass: cleanText(message.deliveryClass, 32) || null,
  };
}

function publicEntry(entry) {
  if (!entry) return null;
  return {
    indexed: true,
    preview: cleanText(entry.preview, 280),
    receipt_only: entry.receipt_only === true,
    receipt_sender: cleanText(entry.receipt_sender, 128) || null,
    role: cleanText(entry.role, 32) || null,
    timestamp: cleanText(entry.timestamp, 80),
    time: safeTime(entry.time),
    message_ref: cleanText(entry.message_ref, 256) || null,
    session_id: cleanText(entry.session_id, 256) || null,
    context_generation: safeInteger(entry.context_generation),
    transcript_generation: cleanText(entry.transcript_generation, 256) || null,
  };
}

function semanticEntry(entry) {
  if (!entry) return null;
  const { updated_at: _updatedAt, ...semantic } = entry;
  return semantic;
}

function sameValue(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function atomicJson(io, filePath, value) {
  io.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeDurableFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { io });
    io.renameSync(temporary, filePath);
  } finally {
    try { io.rmSync(temporary, { force: true }); } catch { /* already replaced */ }
  }
}

export class ConversationPreviewStore {
  constructor({ stateDir, filePath, env = process.env, io = fs, now = () => Date.now() } = {}) {
    const root = path.resolve(stateDir || env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR);
    this.filePath = path.resolve(filePath || path.join(root, 'conversation-previews.json'));
    this.io = io;
    this.now = now;
    this.loaded = false;
    this.state = { schema_version: SCHEMA_VERSION, revision: 0, scopes: {} };
  }

  load() {
    if (this.loaded) return;
    this.loaded = true;
    let parsed;
    try { parsed = JSON.parse(this.io.readFileSync(this.filePath, 'utf8')); }
    catch (error) {
      if (error?.code !== 'ENOENT') this.state = { schema_version: SCHEMA_VERSION, revision: 0, scopes: {} };
      return;
    }
    if (parsed?.schema_version !== SCHEMA_VERSION || !parsed.scopes || typeof parsed.scopes !== 'object') return;
    const scopes = {};
    for (const [scope, record] of Object.entries(parsed.scopes).slice(-MAX_SCOPES)) {
      if (!scope || !record?.agents || typeof record.agents !== 'object') continue;
      scopes[scope] = {
        touched_at: safeTime(record.touched_at) || 0,
        agents: Object.fromEntries(Object.entries(record.agents).slice(-MAX_AGENTS)),
      };
    }
    this.state = {
      schema_version: SCHEMA_VERSION,
      revision: safeInteger(parsed.revision, 0),
      scopes,
    };
  }

  save() {
    atomicJson(this.io, this.filePath, this.state);
  }

  scope(scopeKey, create = false) {
    this.load();
    const key = cleanText(scopeKey, 1024);
    if (!key) return null;
    if (!this.state.scopes[key] && create) {
      const keys = Object.keys(this.state.scopes);
      if (keys.length >= MAX_SCOPES) {
        keys.sort((left, right) => (this.state.scopes[left]?.touched_at || 0)
          - (this.state.scopes[right]?.touched_at || 0));
        delete this.state.scopes[keys[0]];
      }
      this.state.scopes[key] = { touched_at: this.now(), agents: {} };
    }
    return this.state.scopes[key] || null;
  }

  internal(scopeKey, agentId) {
    return this.scope(scopeKey)?.agents?.[cleanText(agentId, 256)] || null;
  }

  read(scopeKey, agentIds) {
    const scope = this.scope(scopeKey);
    if (!scope) return { revision: this.state.revision, previews: {} };
    const restricted = Array.isArray(agentIds);
    const allowed = new Set((agentIds || []).map(id => cleanText(id, 256)).filter(Boolean));
    const previews = {};
    for (const [agentId, entry] of Object.entries(scope.agents)) {
      if (restricted && !allowed.has(agentId)) continue;
      previews[agentId] = publicEntry(entry);
    }
    return { revision: this.state.revision, previews };
  }

  matchesAgent(scopeKey, agent) {
    const entry = this.internal(scopeKey, agent?.id || agent?.name);
    if (!entry) return false;
    const { sessionId, contextGeneration } = conversationSessionScope(agent);
    const indexedAgentSessionId = cleanText(entry.agent_session_id || entry.session_id, 256);
    const transcriptGeneration = cleanText(agent?.transcript_generation || agent?.transcriptGeneration, 256);
    if (sessionId && indexedAgentSessionId && sessionId !== indexedAgentSessionId) return false;
    if (contextGeneration !== null && contextGeneration !== entry.context_generation) return false;
    if (transcriptGeneration && transcriptGeneration !== entry.transcript_generation) return false;
    return true;
  }

  observe(scopeKey, agent, payload = {}, { snapshot = false } = {}) {
    const agentId = cleanText(agent?.id || agent?.name, 256);
    if (!agentId || !payload || !Array.isArray(payload.messages)) return false;
    const scope = this.scope(scopeKey, true);
    const current = scope.agents[agentId] || null;
    const normalized = normalizeMessages(payload.messages);
    const primary = conversationSessionScope(agent);
    const sessionId = cleanText(payload.session_id
      || normalized.find(message => message.sessionId)?.sessionId || primary.sessionId, 256) || null;
    const contextGeneration = safeInteger(payload.context_generation
      ?? normalized.find(message => message.contextGeneration != null)?.contextGeneration
      ?? primary.contextGeneration);
    const transcriptGeneration = cleanText(payload.transcript_generation
      || agent?.transcript_generation || agent?.transcriptGeneration, 256) || null;
    // An empty/new primary must not inherit another Session's newer-looking
    // summary or its cursors, including foreground observations.
    const scopeChanged = Boolean(current && (
      (sessionId && current.session_id && sessionId !== current.session_id)
      || (contextGeneration !== null && current.context_generation !== null
        && contextGeneration !== current.context_generation)
      || (transcriptGeneration && current.transcript_generation
        && transcriptGeneration !== current.transcript_generation)
      || (current.history_generation != null && safeInteger(payload.history_generation, current.history_generation)
        !== current.history_generation)
    ));
    const reset = snapshot || scopeChanged;
    const historyGeneration = safeInteger(payload.history_generation, reset ? null : current?.history_generation ?? null);
    // A plain foreground tail must not erase a deeper preview of the same
    // history. A reset or a different history revision still discards it.
    const keepOlder = snapshot && !scopeChanged && historyGeneration !== null
      && current?.history_generation === historyGeneration
      && payload.cursor_reset !== true && payload.history_reset !== true
      && payload.preview_history_complete === undefined && payload.history_complete !== true;
    const messages = !reset || keepOlder ? [current?.candidate, ...normalized].filter(Boolean) : normalized;
    const summary = conversationSummary(messages);
    const candidate = candidateMessage(summary.message);
    const historyComplete = (reset && !keepOlder) || !current
      ? (payload.preview_history_complete ?? payload.history_complete) === true
      : current.history_complete === true;
    const receiptOnly = historyComplete && summary.receiptOnly;
    const next = {
      preview: summary.preview,
      history_complete: historyComplete,
      history_generation: historyGeneration,
      receipt_only: receiptOnly,
      receipt_sender: receiptOnly ? cleanText(summary.receiptSender, 128) || null : null,
      role: candidate?.role || null,
      timestamp: summary.timestamp,
      time: safeTime(summary.time),
      message_ref: candidate?.messageRef || null,
      agent_session_id: primary.sessionId || null,
      session_id: sessionId || candidate?.sessionId || null,
      context_generation: contextGeneration ?? candidate?.contextGeneration ?? null,
      transcript_generation: transcriptGeneration,
      offset: safeInteger(payload.offset, reset ? null : current?.offset ?? null),
      message_cursor: safeInteger(payload.message_cursor, reset ? null : current?.message_cursor ?? null),
      candidate,
    };
    if (sameValue(semanticEntry(current), semanticEntry(next))) return false;
    next.updated_at = this.now();
    scope.agents[agentId] = next;
    scope.touched_at = next.updated_at;
    const ids = Object.keys(scope.agents);
    if (ids.length > MAX_AGENTS) {
      ids.sort((left, right) => (scope.agents[left]?.updated_at || 0)
        - (scope.agents[right]?.updated_at || 0));
      delete scope.agents[ids[0]];
    }
    this.state.revision += 1;
    this.save();
    return true;
  }
}

export class ConversationPreviewCoordinator {
  constructor({
    store,
    readProjection,
    delay = (milliseconds) => new Promise(resolve => setTimeout(resolve, milliseconds)),
    now = () => Date.now(),
    onChange = null,
  } = {}) {
    this.store = store;
    this.readProjection = readProjection;
    this.delay = delay;
    this.now = now;
    this.onChange = typeof onChange === 'function' ? onChange : null;
    this.scopeKey = '';
    this.mode = 'power';
    this.queue = new Map();
    this.running = false;
    this.abortController = null;
    this.currentAgentId = '';
    this.currentAgent = null;
    this.checkedAt = new Map();
    this.retryAt = new Map();
    this.forced = new Set();
    this.idleWaiters = [];
  }

  status(scopeKey = this.scopeKey) {
    const current = scopeKey === this.scopeKey;
    return {
      refreshing: current && this.running,
      pending: current ? this.queue.size + (this.running ? 1 : 0) : 0,
    };
  }

  request({ scopeKey, agents = [], mode = 'normal' } = {}) {
    const nextMode = normalizeMode(mode);
    const scopeChanged = Boolean(this.scopeKey && this.scopeKey !== scopeKey);
    if (scopeChanged) this.cancel();
    this.scopeKey = cleanText(scopeKey, 1024);
    this.mode = nextMode;
    if (!this.scopeKey || nextMode === 'power') {
      this.cancel(this.scopeKey);
      this.scopeKey = cleanText(scopeKey, 1024);
      this.mode = nextMode;
      return this.status();
    }
    const now = this.now();
    // Reception discovery is independent of display/roster refresh budgets.
    const refreshAfter = 5_000;
    for (const agent of agents.filter(activeAgent)) {
      const agentId = cleanText(agent.id || agent.name, 256);
      if (!agentId) continue;
      const key = `${this.scopeKey}\u0000${agentId}`;
      if (!scopeChanged && this.currentAgentId === agentId) {
        const previous = conversationSessionScope(this.currentAgent);
        const primary = conversationSessionScope(agent);
        if (previous.sessionId === primary.sessionId
            && previous.contextGeneration === primary.contextGeneration
            && this.currentAgent?.transcript_generation === agent.transcript_generation) {
          if (this.forced.has(key)) {
            // The forced change landed while this Agent's read was in flight.
            // Enqueue exactly one follow-up in the existing Map; Map.set()
            // dedupes and the running drain serializes it after this read.
            this.forced.delete(key);
            this.queue.set(agentId, { ...agent, id: agentId });
          }
          continue;
        }
        // A request for a new primary fences the old in-flight read even when
        // the connection and Agent ID have not changed.
        this.abortController?.abort();
        this.checkedAt.delete(key);
        this.retryAt.delete(key);
      }
      if ((this.retryAt.get(key) || 0) > now) continue;
      const entry = this.store.internal(this.scopeKey, agentId);
      const checkedAt = Math.max(this.checkedAt.get(key) || 0, safeTime(entry?.updated_at) || 0);
      const forced = this.forced.has(key);
      if (!forced && this.store.matchesAgent(this.scopeKey, agent) && now - checkedAt < refreshAfter) continue;
      this.forced.delete(key);
      this.queue.set(agentId, { ...agent, id: agentId });
    }
    if (this.queue.size && !this.running) void this.drain();
    return this.status();
  }

  /** A HASHI session change makes the five-second freshness window obsolete. */
  invalidate(agentId = '') {
    if (!this.scopeKey) return;
    const id = cleanText(agentId, 256);
    if (id) {
      const key = `${this.scopeKey}\u0000${id}`;
      this.checkedAt.delete(key);
      this.retryAt.delete(key);
      this.forced.add(key);
      return;
    }
    this.checkedAt.clear();
    this.retryAt.clear();
    this.forced.clear();
  }

  cancel(scopeKey = '') {
    if (scopeKey && this.scopeKey && scopeKey !== this.scopeKey) return;
    this.queue.clear();
    this.forced.clear();
    this.abortController?.abort();
  }

  async drain() {
    if (this.running) return;
    this.running = true;
    const scopeKey = this.scopeKey;
    try {
      while (scopeKey === this.scopeKey && this.mode !== 'power' && this.queue.size) {
        const [agentId, agent] = this.queue.entries().next().value;
        this.queue.delete(agentId);
        this.currentAgentId = agentId;
        this.currentAgent = agent;
        const controller = new AbortController();
        this.abortController = controller;
        try {
          const current = this.store.internal(scopeKey, agentId);
          const result = await this.readProjection({
            scopeKey,
            agent,
            entry: current,
            signal: controller.signal,
          });
          if (scopeKey !== this.scopeKey || controller.signal.aborted) break;
          const changed = this.store.observe(scopeKey, agent, result?.payload || {}, { snapshot: result?.snapshot === true });
          const key = `${scopeKey}\u0000${agentId}`;
          this.checkedAt.set(key, this.now());
          this.retryAt.delete(key);
          if (changed) {
            try {
              this.onChange?.({
                scope_key: scopeKey,
                agent_id: agentId,
                revision: this.store.state.revision,
              });
            } catch { /* advisory invalidation only */ }
          }
        } catch (error) {
          if (error?.name !== 'AbortError' && error?.code !== 'ABORT_ERR') {
            // A later roster refresh may retry. One failed Agent never blocks
            // the remaining lightweight preview queue.
            this.retryAt.set(`${scopeKey}\u0000${agentId}`,
              this.now() + (this.mode === 'high' ? 30_000 : 60_000));
          }
        } finally {
          if (this.abortController === controller) this.abortController = null;
          if (this.currentAgentId === agentId) {
            this.currentAgentId = '';
            this.currentAgent = null;
          }
        }
        if (this.queue.size && scopeKey === this.scopeKey && this.mode !== 'power') {
          await this.delay(25);
        }
      }
    } finally {
      this.running = false;
      this.abortController = null;
      this.currentAgentId = '';
      this.currentAgent = null;
      if (this.queue.size && this.mode !== 'power') {
        void this.drain();
        return;
      }
      const waiters = this.idleWaiters.splice(0);
      for (const resolve of waiters) resolve();
    }
  }

  waitForIdle() {
    if (!this.running && !this.queue.size) return Promise.resolve();
    return new Promise(resolve => this.idleWaiters.push(resolve));
  }
}

export function normalizeConversationPreviewMode(value) {
  return normalizeMode(value);
}
