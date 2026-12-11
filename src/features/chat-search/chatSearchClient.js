import { searchDateBounds } from '../../../shared/chat_search.js';

const empty = { results: [], agents: [], search_id: null, coverage: null, found_count: 0, done: true, next_offset: null };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/** One cancellable client for every layout. Query and history requests have
 * independent epochs: selecting B can never be overwritten by a late A. */
export class ChatSearchClient {
  constructor({ connectionId, fetchImpl = (...args) => globalThis.fetch(...args), debounceMs = 250, report = () => {} }) {
    Object.assign(this, { connectionId, fetchImpl, debounceMs, report });
    this.listeners = new Set(); this.epoch = 0; this.historyEpoch = 0;
    this.state = { ...empty, open: false, query: '', agent_id: null, sender: 'all', from: '', to: '', current_only: false,
      stage: 'results', status: 'idle', error: null, history: null, selected_id: null, focusRequest: 0, loadingMore: false };
  }
  getSnapshot = () => this.state;
  subscribe = listener => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  update(patch) { this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener(); }
  log(event, details = {}) { try { this.report(event, { connection_id: this.connectionId, ...details }); } catch {} }
  async request(path, body, signal) {
    const timeout = AbortSignal.timeout?.(15000);
    const combined = timeout && AbortSignal.any ? AbortSignal.any([...(signal ? [signal] : []), timeout]) : signal;
    const response = await this.fetchImpl(`/api/chat/search/${path}`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-Hashi-Chat-Search': '1' },
      body: JSON.stringify({ connection_id: this.connectionId, ...body }), signal: combined,
    });
    let payload;
    try { payload = await response.json(); } catch { throw Object.assign(new Error('search_unavailable'), { code: 'search_unavailable' }); }
    if (!response.ok || payload?.ok !== true) throw Object.assign(new Error('search_failed'), {
      code: typeof payload?.error_code === 'string' ? payload.error_code : 'search_unavailable', status: response.status,
    });
    return payload;
  }
  accept(payload, append = false) {
    if (payload.connection_id !== this.connectionId || typeof payload.search_id !== 'string'
        || !Array.isArray(payload.results) || payload.results.length > 40 || typeof payload.done !== 'boolean'
        || !payload.coverage || payload.results.some(row => !row || typeof row.result_id !== 'string'
          || typeof row.snippet !== 'string' || typeof row.agent_id !== 'string')) {
      throw Object.assign(new Error('search_response_invalid'), { code: 'search_response_invalid' });
    }
    this.latest = payload;
    if (this.state.stage !== 'results') return; // Never reorder a result selection being read.
    const merged = append ? [...this.state.results, ...payload.results] : payload.results;
    this.update({ ...payload, results: [...new Map(merged.map(row => [row.result_id, row])).values()],
      status: payload.coverage.unavailable ? 'unavailable' : payload.done ? 'ready' : 'scanning', error: null });
  }
  open(agentId = null) {
    const changed = this.state.agent_id !== agentId;
    this.update({ open: true, stage: 'results', agent_id: agentId, current_only: changed ? false : this.state.current_only,
      focusRequest: this.state.focusRequest + 1 });
    this.log('opened', { agent_id: agentId });
    if (changed || !this.state.search_id) this.schedule();
    else this.drive(this.epoch);
  }
  setQuery(query) { this.update({ query }); this.schedule(); }
  setFilters(patch) { this.update(patch); this.schedule(); }
  setComposing(value) { this.composing = value; if (value) { clearTimeout(this.timer); } else this.schedule(); }
  schedule() {
    clearTimeout(this.timer); this.queryController?.abort(); this.contextController?.abort();
    const previousId = this.state.search_id;
    if (previousId) void this.request('cancel', { search_id: previousId }).catch(() => {});
    const epoch = ++this.epoch; this.historyEpoch += 1; this.latest = null;
    this.update({ ...empty, history: null, selected_id: null, stage: 'results', loadingMore: false,
      status: this.state.query.trim() ? 'waiting' : 'idle', error: null });
    if (!this.state.open || !this.state.query.trim() || this.composing) return;
    this.timer = setTimeout(() => void this.run(epoch), this.debounceMs);
  }
  async run(epoch) {
    if (epoch !== this.epoch || !this.state.open || this.composing) return;
    const bounds = searchDateBounds(this.state.from, this.state.to);
    if (Object.values(bounds).some(Number.isNaN) || (bounds.from_ms != null && bounds.to_ms != null && bounds.from_ms >= bounds.to_ms)) {
      this.update({ status: 'error', error: 'search_date_invalid' }); return;
    }
    if (!this.connectionId) { this.update({ status: 'error', error: 'search_connection_required' }); return; }
    const controller = new AbortController(); this.queryController = controller;
    this.update({ status: 'searching' });
    const started = Date.now();
    try {
      const payload = await this.request('query', { query: this.state.query, agent_id: this.state.agent_id,
        sender: this.state.sender, current_only: this.state.current_only, ...bounds }, controller.signal);
      if (epoch !== this.epoch || controller.signal.aborted) {
        if (payload.search_id) void this.request('cancel', { search_id: payload.search_id }).catch(() => {});
        return;
      }
      this.accept(payload);
      this.log('first_results', { search_id: payload.search_id, result_count: payload.found_count, duration_ms: Date.now() - started });
      void this.drive(epoch);
    } catch (error) { if (epoch === this.epoch && !controller.signal.aborted) this.fail(error); }
  }
  fail(error) {
    this.update({ status: 'error', error: error?.code || 'search_unavailable', loadingMore: false });
    this.log('failed', { error_code: error?.code || 'search_unavailable' });
  }
  async drive(epoch) {
    if (this.driving === epoch) return;
    this.driving = epoch;
    try {
      while (epoch === this.epoch && this.state.open && this.state.stage === 'results' && this.latest && !this.latest.done) {
        await delay(120);
        if (epoch !== this.epoch || !this.state.open || this.state.stage !== 'results') break;
        try {
          const payload = await this.request('continue', { search_id: this.latest.search_id }, this.queryController?.signal);
          if (epoch !== this.epoch) break;
          this.accept(payload);
        } catch (error) {
          if (epoch !== this.epoch || this.queryController?.signal.aborted) break;
          if (error.status === 429) { await delay(1000); continue; }
          this.fail(error); break;
        }
      }
    } finally { if (this.driving === epoch) this.driving = null; }
  }
  async loadMore() {
    if (this.state.loadingMore || !this.state.done || this.state.next_offset == null) return;
    const epoch = this.epoch;
    this.update({ loadingMore: true });
    try {
      const payload = await this.request('page', { search_id: this.state.search_id, offset: this.state.next_offset }, this.queryController?.signal);
      if (epoch === this.epoch) this.accept(payload, true);
    } catch (error) { if (epoch === this.epoch && !this.queryController?.signal.aborted) this.fail(error); }
    finally { if (epoch === this.epoch) this.update({ loadingMore: false }); }
  }
  async select(hit) {
    if (!hit || !this.state.results.some(row => row.result_id === hit.result_id)) return;
    this.contextController?.abort(); const controller = new AbortController(); this.contextController = controller;
    const epoch = this.epoch, historyEpoch = ++this.historyEpoch;
    this.update({ stage: 'history', selected_id: hit.result_id, history: { hit, status: 'loading', data: null, error: null } });
    this.log('result_selected', { result_id: hit.result_id, agent_id: hit.agent_id });
    try {
      const data = await this.request('context', { search_id: this.state.search_id, result_id: hit.result_id }, controller.signal);
      if (epoch !== this.epoch || historyEpoch !== this.historyEpoch || controller.signal.aborted) return;
      if (data.connection_id !== this.connectionId || data.result_id !== hit.result_id || data.agent_id !== hit.agent_id
          || data.session_id !== hit.session_id || data.context_generation !== hit.context_generation
          || data.read_only !== true || !Array.isArray(data.messages) || data.messages.length > 41
          || data.messages.some(row => !row || typeof row.text !== 'string' || typeof row.message_ref !== 'string')
          || !data.messages.some(row => row.message_ref === data.target_ref)) throw Object.assign(new Error('search_result_unavailable'), { code: 'search_result_unavailable' });
      this.update({ history: { hit, status: 'ready', data, error: null } });
    } catch (error) {
      if (epoch === this.epoch && historyEpoch === this.historyEpoch && !controller.signal.aborted) {
        this.update({ history: { hit, status: 'error', data: null, error: error?.code || 'search_unavailable' } });
        this.log('context_failed', { result_id: hit.result_id, error_code: error?.code || 'search_unavailable' });
      }
    }
  }
  backToResults() {
    this.update({ open: true, stage: 'results', focusRequest: this.state.focusRequest + 1 });
    // Preserve loaded result pages and scroll position when the scan was already
    // complete. An in-flight scan may have advanced while the reader was open.
    if (this.latest && !this.state.done) this.accept(this.latest);
    void this.drive(this.epoch);
  }
  close() { clearTimeout(this.timer); this.update({ open: false }); this.log('closed'); }
  returnCurrent() {
    clearTimeout(this.timer);
    const agentId = this.state.history?.hit.agent_id;
    this.contextController?.abort(); this.historyEpoch += 1;
    this.update({ open: false, history: null, stage: 'results' });
    return agentId;
  }
  suspend() {
    clearTimeout(this.timer); this.epoch += 1; this.historyEpoch += 1;
    this.queryController?.abort(); this.contextController?.abort();
    this.update({ ...empty, open: false, query: '', stage: 'results', status: 'idle', error: null,
      focusRequest: this.state.focusRequest + 1, loadingMore: false });
  }
  retry() { this.schedule(); }
  destroy() {
    clearTimeout(this.timer); this.epoch += 1; this.historyEpoch += 1;
    this.queryController?.abort(); this.contextController?.abort();
    if (this.state.search_id) void this.request('cancel', { search_id: this.state.search_id }).catch(() => {});
  }
}
