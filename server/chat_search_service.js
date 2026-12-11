import { randomUUID, createHash } from 'node:crypto';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { literalPattern, searchSnippet, compareSearchResults, SEARCH_QUERY_LIMIT, SEARCH_PAGE_SIZE } from '../shared/chat_search.js';
import { commandConnectionKey } from './command_ui_proxy.js';
import { readSearchJson, normalizeSearchMessage, searchResultId, visibleSession, searchError } from './chat_search_source.js';

const TOKEN = /^[a-zA-Z0-9_-]{1,128}$/;
const FIELDS = new Set(['connection_id', 'query', 'agent_id', 'sender', 'from_ms', 'to_ms', 'current_only']);
const MAX_JOBS = 8, JOB_TTL_MS = 5 * 60_000, MAX_RESULTS = 5000;
const MAX_JOB_BYTES = 6 * 1024 * 1024, MAX_SOURCE_PAGES = 2000;

function validateQuery(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !FIELDS.has(key))) {
    throw searchError('search_request_invalid');
  }
  if (typeof input.query !== 'string' || !input.query.trim() || input.query.length > SEARCH_QUERY_LIMIT
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(input.query)) throw searchError('search_query_invalid');
  if (typeof input.connection_id !== 'string' || !input.connection_id || input.connection_id.length > 256) throw searchError('search_connection_required', 503);
  if (input.agent_id != null && (typeof input.agent_id !== 'string' || !input.agent_id || input.agent_id.length > 256)) throw searchError('search_request_invalid');
  if (input.current_only != null && typeof input.current_only !== 'boolean') throw searchError('search_request_invalid');
  if (input.current_only && !input.agent_id) throw searchError('search_request_invalid');
  const sender = input.sender || 'all';
  if (!['all', 'user', 'assistant'].includes(sender)) throw searchError('search_request_invalid');
  for (const key of ['from_ms', 'to_ms']) {
    if (input[key] != null && (!Number.isSafeInteger(input[key]) || Math.abs(input[key]) > 8.64e15)) throw searchError('search_date_invalid');
  }
  if (input.from_ms != null && input.to_ms != null && input.from_ms >= input.to_ms) throw searchError('search_date_invalid');
  return { connection_id: input.connection_id, query: input.query.trim(), agent_id: input.agent_id || null,
    sender, from_ms: input.from_ms ?? null, to_ms: input.to_ms ?? null, current_only: input.current_only === true };
}

/** On-demand, read-only searches. Only excerpts/locators are cached for five
 * minutes. Page readers remain replaceable; HASHI is the sole history owner.
 * The iterator pauses between bounded upstream pages, never a background job.
 */
export class ChatSearchService {
  constructor({ registry, gateway, readProjection, fetchImpl, debugLog = null, now = Date.now,
    pageBudget = 6, resultLimit = MAX_RESULTS, ttlMs = JOB_TTL_MS } = {}) {
    if (!registry || !gateway || !readProjection) throw new TypeError('ChatSearchService requires authenticated history readers');
    Object.assign(this, { registry, gateway, readProjection, fetchImpl, debugLog, now, pageBudget, resultLimit, ttlMs });
    this.jobs = new Map(); this.running = 0;
  }

  log(event, details, warning = false) {
    try { this.debugLog?.record(`chat.search.${event}`, details, { severity: warning ? 'warning' : 'info' }); }
    catch { /* Search must not depend on diagnostics availability. */ }
  }

  binding(connection = this.registry.active()) {
    if (!connection?.enabled) throw searchError('search_connection_required', 503);
    // URL/client fence plus credential *digest*, never a stored credential.
    const secretDigest = createHash('sha256').update(String(this.registry.sharedToken?.() || '')).digest('hex');
    return `${commandConnectionKey(connection, this.gateway.fromInstance)}:${secretDigest}`;
  }
  check(job) {
    job.controller.signal.throwIfAborted();
    const active = this.registry.active();
    if (active?.id !== job.query.connection_id || this.binding(active) !== job.binding) throw searchError('search_connection_changed', 409);
  }
  prune() {
    for (const [id, job] of this.jobs) if (this.now() - job.touched > this.ttlMs) this.dispose(id, 'expired');
  }
  dispose(id, reason = 'cancelled') {
    const job = this.jobs.get(id);
    if (!job) return;
    this.jobs.delete(id); clearTimeout(job.expiryTimer); job.controller.abort();
    void job.iterator?.return?.().catch(() => {});
    this.log(reason, { search_id: id, result_count: job.matches.size, source_pages: job.pages });
  }
  get(connectionId, id) {
    this.prune();
    if (typeof id !== 'string' || !TOKEN.test(id)) throw searchError('search_request_invalid');
    const job = this.jobs.get(id);
    if (!job) throw searchError('search_expired', 410);
    if (connectionId !== job.query.connection_id) throw searchError('search_connection_changed', 409);
    this.check(job); job.touched = this.now();
    clearTimeout(job.expiryTimer);
    job.expiryTimer = setTimeout(() => this.dispose(id, 'expired'), this.ttlMs);
    job.expiryTimer.unref?.();
    return job;
  }
  async start(input, signal) {
    const query = validateQuery(input);
    const active = this.registry.active();
    if (active?.id !== query.connection_id) throw searchError('search_connection_changed', 409);
    this.prune();
    if (this.running >= 2) throw searchError('search_busy', 429);
    while (this.jobs.size >= MAX_JOBS) {
      let evictId = null;
      for (const [candidateId, candidate] of this.jobs) {
        if (candidate.done && !candidate.busy) { evictId = candidateId; break; }
      }
      if (!evictId) {
        for (const [candidateId, candidate] of this.jobs) {
          if (!candidate.busy) { evictId = candidateId; break; }
        }
      }
      if (!evictId) throw searchError('search_busy', 429);
      this.dispose(evictId, 'evicted');
    }
    const job = { id: randomUUID(), query, binding: this.binding(active), touched: this.now(), created: this.now(),
      controller: new AbortController(), matches: new Map(), issues: new Set(), done: false, busy: false,
      pages: 0, scanned: 0, sessions: 0, sources: 0, bytes: 0, mode: 'pending', agents: [],
      pattern: literalPattern(query.query), highWaters: new Map() };
    job.iterator = this.scan(job);
    this.jobs.set(job.id, job);
    this.log('started', { search_id: job.id, connection_id: query.connection_id, agent_id: query.agent_id,
      query_length: query.query.length, sender: query.sender, current_only: query.current_only });
    try { return await this.advance(query.connection_id, job.id, signal); }
    catch (error) { this.dispose(job.id, 'failed'); throw error; }
  }
  async advance(connectionId, id, signal) {
    const job = this.get(connectionId, id);
    if (job.busy || this.running >= 2) throw searchError('search_busy', 429);
    if (job.done) return this.page(connectionId, id);
    job.busy = true; this.running += 1;
    job.stepSignal = signal ? AbortSignal.any([signal, job.controller.signal]) : job.controller.signal;
    const started = this.now();
    try {
      for (let count = 0; count < this.pageBudget; count += 1) {
        this.check(job); job.stepSignal.throwIfAborted();
        const step = await job.iterator.next();
        if (step.done) { job.done = true; break; }
        const hadMatches = job.matches.size > 0;
        for (const message of step.value || []) this.collect(job, message);
        if (job.matches.size >= this.resultLimit || job.bytes >= MAX_JOB_BYTES || job.pages >= MAX_SOURCE_PAGES) {
          job.issues.add('search_limit_reached'); job.done = true;
          await job.iterator.return(); break;
        }
        await yieldToLoop();
        if ((!hadMatches && job.matches.size > 0) || this.now() - started > 1500) break;
      }
      this.check(job);
      this.log(job.done ? 'completed' : 'progress', { search_id: job.id, result_count: job.matches.size,
        source_pages: job.pages, scanned_messages: job.scanned, scanned_sessions: job.sessions,
        duration_ms: this.now() - started, elapsed_ms: this.now() - job.created,
        coverage_mode: job.mode, coverage_complete: job.done && !job.issues.size });
      return this.page(connectionId, id);
    } catch (error) {
      this.dispose(id, 'failed');
      throw error;
    } finally { job.busy = false; this.running -= 1; }
  }
  collect(job, message) {
    job.scanned += 1;
    if (!message || (job.query.sender !== 'all' && message.role !== job.query.sender)) return;
    const timestamp = Date.parse(message.timestamp);
    if (job.query.from_ms != null && (!Number.isFinite(timestamp) || timestamp < job.query.from_ms)) return;
    if (job.query.to_ms != null && (!Number.isFinite(timestamp) || timestamp >= job.query.to_ms)) return;
    if (!job.pattern.test(message.text)) return;
    const id = searchResultId(message);
    if (job.matches.has(id)) return;
    // Stable source refs can bridge canonical and legacy projections, but text
    // alone never removes a repeated, independently identified message.
    if (message.source_ref && [...job.matches.values()].some(row => row.agent_id === message.agent_id
        && row.session_id === message.session_id && row.context_generation === message.context_generation
        && row.source_ref === message.source_ref)) return;
    if (job.matches.size >= this.resultLimit) return;
    const { text, ...metadata } = message;
    const result = { ...metadata, result_id: id, snippet: searchSnippet(text, job.query.query) };
    job.bytes += Buffer.byteLength(JSON.stringify(result));
    job.matches.set(id, result);
  }
  page(connectionId, id, offset = 0) {
    const job = this.get(connectionId, id);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > job.matches.size) throw searchError('search_cursor_invalid');
    const rows = [...job.matches.values()].sort(compareSearchResults);
    return { ok: true, schema_version: 1, search_id: job.id, connection_id: connectionId,
      agents: job.agents, results: rows.slice(offset, offset + SEARCH_PAGE_SIZE),
      next_offset: offset + SEARCH_PAGE_SIZE < rows.length ? offset + SEARCH_PAGE_SIZE : null,
      found_count: rows.length, done: job.done,
      coverage: { mode: job.mode, complete: job.done && !job.issues.size,
        reasons: [...job.issues], scanned_messages: job.scanned, scanned_sessions: job.sessions,
        unavailable: job.done && job.sources === 0 && job.targetCount !== 0 },
    };
  }

  async read(job, path, signal = job.stepSignal, options = {}) {
    this.check(job);
    const started = this.now();
    const combined = AbortSignal.any([signal || job.controller.signal, AbortSignal.timeout(8000)]);
    const response = await this.gateway.request(path, { ...options, headers: { ...options.headers, Accept: 'application/json' }, signal: combined },
      job.query.connection_id, this.fetchImpl);
    this.check(job); job.pages += 1;
    this.log('source_read', { search_id: job.id, status: response.status, duration_ms: this.now() - started });
    if (!response.ok) {
      void response.body?.cancel?.().catch(() => {});
      throw searchError(response.status === 401 || response.status === 403 ? 'search_forbidden'
        : response.status === 404 || response.status === 501 ? 'search_source_unsupported' : 'search_source_unavailable', response.status);
    }
    const payload = await readSearchJson(response);
    this.check(job); combined.throwIfAborted();
    if (payload.ok === false) throw searchError('search_source_unavailable', 502);
    return payload;
  }
  recoverable(job, error, reason) {
    if (job.controller.signal.aborted || job.stepSignal?.aborted || error?.status === 401 || error?.status === 403
        || error?.code === 'search_connection_changed') {
      if (error?.status === 401 || error?.status === 403) throw searchError('search_forbidden', error.status);
      throw error;
    }
    job.issues.add(reason);
    this.log('source_unavailable', { search_id: job.id, error_code: error?.code || 'search_source_unavailable', reason }, true);
  }
  async projection(job, agent, params, signal = job.stepSignal) {
    this.check(job);
    const response = await this.readProjection({ agent, ...params, signal: AbortSignal.any([
      signal || job.controller.signal, AbortSignal.timeout(8000),
    ]) });
    this.check(job); job.pages += 1;
    if (!response.ok) {
      void response.body?.cancel?.().catch(() => {});
      throw searchError(response.status === 401 || response.status === 403 ? 'search_forbidden' : 'search_source_unavailable', response.status);
    }
    const payload = await readSearchJson(response);
    this.check(job);
    if (!Array.isArray(payload.messages) || !payload.session_id || !Number.isSafeInteger(payload.context_generation)) throw searchError('search_source_invalid', 502);
    return payload;
  }

  async *agentHistory(job, agent) {
    let cursor = null;
    const sessions = new Set();
    for (;;) {
      const suffix = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
      const payload = job.nativeSearch
        ? await this.read(job, `/api/v1/agents/${encodeURIComponent(agent.id)}/history/search`,
          job.stepSignal, {method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({query:job.query.query,limit:200,...(cursor?{cursor}:{})})})
        : await this.read(job, `/api/v1/agents/${encodeURIComponent(agent.id)}/history?limit=200${suffix}`);
      if (!Array.isArray(payload.messages) || payload.messages.length > 200
          || typeof payload.history_complete !== 'boolean'
          || !Object.prototype.hasOwnProperty.call(payload, 'next_cursor')) {
        throw searchError('search_source_invalid', 502);
      }
      const next = payload.next_cursor;
      if ((next !== null && (typeof next !== 'string' || !/^[A-Za-z0-9._-]{1,2048}$/.test(next)))
          || (payload.history_complete && next !== null)
          || (!payload.history_complete && next === null)
          || (next !== null && next === cursor)) {
        throw searchError('search_source_invalid', 502);
      }
      const rows = payload.messages.map(row => {
        const session = {
          session_id: row?.session_id,
          context_generation: row?.context_generation,
        };
        const normalized = normalizeSearchMessage(row, {
          agentId: agent.id,
          session,
          source: 'history',
        });
        if (normalized) sessions.add(normalized.session_id);
        return normalized;
      }).filter(Boolean);
      if (job.nativeSearch) {
        if (payload.candidate_filter_version !== 1 || !Number.isSafeInteger(payload.scanned_messages)
            || payload.scanned_messages < rows.length || payload.scanned_messages > 4000) throw searchError('search_source_invalid', 502);
        job.scanned += payload.scanned_messages - rows.length;
      }
      job.sources += 1;
      yield rows;
      if (payload.history_complete) break;
      cursor = next;
    }
    job.sessions += sessions.size;
  }

  async *scan(job) {
    const listing = await this.read(job, '/api/agents?include_inactive=1');
    if (!Array.isArray(listing.agents)) throw searchError('search_source_invalid', 502);
    const allAgents = listing.agents.filter(row => typeof (row.id || row.name) === 'string').map(row => ({
      id: row.id || row.name, display_name: String(row.display_name || row.displayName || row.name || row.id).slice(0, 240),
      inactive: row.is_active === false || row.isActive === false,
    }));
    const unique = [...new Map(allAgents.map(agent => [agent.id, agent])).values()];
    job.agents = unique.filter(agent => job.pattern.test(agent.id) || job.pattern.test(agent.display_name)).slice(0, 100);
    let targets = unique.filter(agent => !job.query.agent_id || agent.id === job.query.agent_id);
    if (job.query.agent_id && !targets.length) throw searchError('search_agent_unavailable', 404);
    job.targetCount = targets.length;
    if (targets.length > 256) { targets = targets.slice(0, 256); job.issues.add('search_agent_limit'); }
    yield [];
    let persistent = false, historyApi = false;
    try {
      const capabilities = await this.read(job, '/api/v1/capabilities');
      persistent = capabilities.session_api_version === '1.0';
      historyApi = persistent && (capabilities.agent_history_api_version === '1.0'
        || capabilities.limits?.agent_history?.version === '1.0');
      job.nativeSearch = historyApi && capabilities.agent_history_search?.version === '1.0'
        && capabilities.agent_history_search?.candidate_filter === 'literal_superset_v1'
        && capabilities.agent_history_search?.method === 'POST';
    } catch (error) {
      if (![404, 501].includes(error.status)) throw error;
    }
    job.mode = historyApi && !job.query.current_only ? 'history' : persistent ? 'sessions' : 'primary';
    if (!persistent && !job.query.current_only) job.issues.add('search_primary_only');
    yield [];
    for (const agent of targets) {
      let primary = null;
      const deferPrimary = historyApi && !job.query.current_only;
      if (!deferPrimary) {
        try { primary = await this.projection(job, agent, { limit: 1 }); }
        catch (error) { this.recoverable(job, error, 'search_primary_unavailable'); }
        yield [];
      }
      let usedAgentHistory = false;
      if (historyApi && !job.query.current_only) {
        try {
          for await (const rows of this.agentHistory(job, agent)) yield rows;
          usedAgentHistory = true;
        } catch (error) {
          this.recoverable(job, error, 'search_history_unavailable');
          job.mode = persistent ? 'sessions' : 'primary';
        }
      }
      if (persistent && !usedAgentHistory) {
        try {
          const listing = await this.read(job, `/api/v1/sessions?agent_id=${encodeURIComponent(agent.id)}&include_archived=true&limit=100`);
          if (!Array.isArray(listing.sessions)) throw searchError('search_source_invalid', 502);
          // HASHI Session v1 currently emits next_cursor:null even at its limit.
          // Never claim full historical coverage when enumeration may be cut off.
          if (listing.sessions.length >= 100 || listing.next_cursor) job.issues.add('search_session_limit');
          const sessions = listing.sessions.filter(row => visibleSession(row, agent.id)
            && (!job.query.current_only || row.session_id === primary?.session_id));
          yield [];
          for (const session of sessions) {
            let after = 0;
            const highWater = Number.isSafeInteger(session.next_message_ordinal) ? session.next_message_ordinal : null;
            job.highWaters.set(session.session_id, highWater);
            try {
              for (;;) {
                const payload = await this.read(job, `/api/v1/sessions/${encodeURIComponent(session.session_id)}/messages?after_ordinal=${after}&limit=200`);
                if (!Array.isArray(payload.messages) || payload.messages.length > 200) throw searchError('search_source_invalid', 502);
                const rows = payload.messages;
                if (rows.some(row => row.session_id !== session.session_id || !Number.isSafeInteger(row.ordinal) || row.ordinal <= after)) throw searchError('search_source_invalid', 502);
                const next = rows.at(-1)?.ordinal ?? after;
                if (rows.some((row, index) => index && row.ordinal <= rows[index - 1].ordinal)) throw searchError('search_source_invalid', 502);
                job.sources += 1;
                yield rows.filter(row => highWater == null || row.ordinal < highWater)
                  .filter(row => !job.query.current_only || row.context_generation === primary?.context_generation)
                  .map(row => normalizeSearchMessage(row, { agentId: agent.id, session }));
                if (rows.length < 200 || (highWater != null && next >= highWater - 1)) break;
                after = next;
              }
              job.sessions += 1;
            } catch (error) { this.recoverable(job, error, 'search_session_unavailable'); }
          }
        } catch (error) { this.recoverable(job, error, 'search_sessions_unavailable'); }
      }
      if (deferPrimary) {
        try { primary = await this.projection(job, agent, { limit: 1 }); }
        catch (error) { this.recoverable(job, error, 'search_primary_unavailable'); }
        yield [];
      }
      // Supplement canonical Session messages with persisted transcript-only
      // command receipts; older deployments use this reader for primary history.
      if (primary) {
        try {
          let offset = 0, messageCursor = 0;
          const refs = new Set();
          for (;;) {
            const payload = await this.projection(job, agent, { offset, messageCursor });
            if (payload.session_id !== primary.session_id || payload.context_generation !== primary.context_generation
                || payload.history_reset || (offset && payload.cursor_reset)) throw searchError('search_history_changed', 409);
            job.sources += 1;
            const rows = payload.messages.map(row => normalizeSearchMessage(row, { agentId: agent.id, session: primary, source: 'primary' }))
              .filter(row => {
                if (!row || refs.has(row.message_ref)) return false;
                const highWater = job.highWaters.get(row.session_id);
                if (row.ordinal != null && highWater != null && row.ordinal >= highWater) return false;
                refs.add(row.message_ref); return true;
              });
            yield rows;
            if (payload.history_complete !== false) break;
            const nextOffset = payload.offset, nextCursor = payload.message_cursor ?? messageCursor;
            if (!Number.isSafeInteger(nextOffset) || nextOffset < offset || !Number.isSafeInteger(nextCursor)
                || nextCursor < messageCursor || (nextOffset === offset && nextCursor === messageCursor)) {
              job.issues.add('search_primary_incomplete'); break;
            }
            offset = nextOffset; messageCursor = nextCursor;
          }
          if (!persistent) job.sessions += 1;
        } catch (error) { this.recoverable(job, error, 'search_primary_incomplete'); }
      }
    }
  }

  async context(connectionId, searchId, resultId, signal) {
    const job = this.get(connectionId, searchId);
    const hit = job.matches.get(resultId);
    if (!hit) throw searchError('search_result_unavailable', 404);
    const started = this.now();
    const combined = signal ? AbortSignal.any([signal, job.controller.signal]) : job.controller.signal;
    let messages;
    if (hit.source === 'session' || hit.source === 'history') {
      const payload = await this.read(job, `/api/v1/sessions/${encodeURIComponent(hit.session_id)}`, combined);
      const session = payload.session;
      if (!visibleSession(session, hit.agent_id)) throw searchError('search_result_unavailable', 404);
      const rows = await this.read(job, `/api/v1/sessions/${encodeURIComponent(hit.session_id)}/messages?after_ordinal=${Math.max(0, hit.ordinal - 21)}&limit=200`, combined);
      if (!Array.isArray(rows.messages)) throw searchError('search_source_invalid', 502);
      messages = rows.messages.map(row => normalizeSearchMessage(row, { agentId: hit.agent_id, session }))
        .filter(row => row && row.context_generation === hit.context_generation);
    } else {
      messages = [];
      let offset = 0, messageCursor = 0;
      for (let page = 0; page < 20; page++) {
        const payload = await this.projection(job, { id: hit.agent_id }, { offset, messageCursor }, combined);
        if (payload.session_id !== hit.session_id || payload.context_generation !== hit.context_generation
            || payload.history_reset || (offset && payload.cursor_reset)) throw searchError('search_history_changed', 409);
        const incoming = payload.messages.map(row => normalizeSearchMessage(row, { agentId: hit.agent_id, session: payload, source: 'primary' })).filter(Boolean);
        messages = [...new Map([...messages, ...incoming].map(row => [row.message_ref, row])).values()];
        if (messages.some(row => row.message_ref === hit.message_ref) || payload.history_complete !== false) break;
        // Keep only a small context tail while looking through bounded pages.
        messages = messages.slice(-20);
        const nextOffset = payload.offset, nextCursor = payload.message_cursor ?? messageCursor;
        if (!Number.isSafeInteger(nextOffset) || !Number.isSafeInteger(nextCursor) || nextOffset < offset || nextCursor < messageCursor
            || (nextOffset === offset && nextCursor === messageCursor)) throw searchError('search_result_unavailable', 404);
        offset = nextOffset; messageCursor = nextCursor;
      }
    }
    this.check(job); combined.throwIfAborted();
    const at = messages.findIndex(row => row.message_ref === hit.message_ref);
    if (at < 0) throw searchError('search_result_unavailable', 404);
    const window = messages.slice(Math.max(0, at - 20), at + 21).map(row => ({
      message_ref: row.message_ref, role: row.role, text: row.text, content_format: row.content_format, timestamp: row.timestamp,
    }));
    this.log('context_loaded', { search_id: searchId, result_id: resultId, agent_id: hit.agent_id,
      message_count: window.length, duration_ms: this.now() - started });
    return { ok: true, connection_id: connectionId, result_id: resultId, agent_id: hit.agent_id,
      session_id: hit.session_id, context_generation: hit.context_generation,
      target_ref: hit.message_ref, read_only: true, messages: window };
  }
}
