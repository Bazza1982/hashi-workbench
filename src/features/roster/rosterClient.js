import { validateRosterLayout, rosterWriteBody, rosterContentEqual, RosterError } from '../../../shared/roster_layout_contract.js';
export const rosterContextKey = context => JSON.stringify([context?.connectionId || '', context?.endpointFingerprint || '']);
/** Fired after the operator changes where groups come from, so every roster view reloads. */
export const ROSTER_SOURCE_CHANGED_EVENT = 'workbench:roster-source-changed';
/**
 * Headers every roster request carries. The server refuses a request whose
 * connection does not match the page, so the connection has to travel with the
 * call instead of being re-read from global state.
 */
export function rosterConnectionHeaders(context, source = '') {
  return {
    'X-Workbench-Connection-Id': context?.connectionId || '',
    'X-Workbench-Connection-Scope': context?.endpointFingerprint || '',
    ...(source ? { 'X-Workbench-Group-Source': source } : {}),
  };
}
/** The server answered from its offline cache; the groups are read-only until it reconnects. */
function staleOf(response) {
  try {
    return String(response?.headers?.get?.('X-Workbench-Group-Stale') || '').trim() === '1';
  } catch { return false; }
}
function sourceOf(response) {
  try {
    return String(response?.headers?.get?.('X-Workbench-Group-Source') || '').trim();
  } catch {
    return '';
  }
}

/** One client per App, not per group/agent. The editor owns its own unsaved draft. */
export class RosterLayoutClient {
  constructor({ fetchImpl = globalThis.fetch, onEvent = () => {}, timeoutMs = 12000 } = {}) {
    this.fetchImpl = fetchImpl; this.onEvent = onEvent; this.timeoutMs = timeoutMs;
    this.listeners = new Set(); this.generation = 0; this.requestSequence = 0; this.pending = new Set();
    this.context = null; this.state = { key: '', status: 'idle', layout: null, error: null, saving: false, source: '' };
  }
  emit(event, details = {}) { try { this.onEvent(`roster.${event}`, details); } catch {} }
  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  publish(patch) { this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener(this.state); }
  setContext(context) {
    const key = rosterContextKey(context);
    if (key === this.state.key) return;
    this.generation += 1;
    for (const controller of this.pending) controller.abort(); this.pending.clear();
    this.context = context;
    this.publish({ key, layout: null, saving: false, status: context?.connectionId && context?.endpointFingerprint ? 'idle' : 'unsupported', error: null });
    this.emit('scope_changed');
  }
  dispose() { this.generation += 1; for (const controller of this.pending) controller.abort(); this.pending.clear(); this.listeners.clear(); }
  async request(method, body, context, source = '') {
    const controller = new AbortController(); this.pending.add(controller);
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      // A write to the instance's shared groups is judged by the server on the
      // signed-in identity this page carries (Access assertion, or the LAN
      // operator session cookie); the client adds nothing to claim it.
      const response = await this.fetchImpl('/api/roster/v1/layout', {
        method, cache: 'no-store', signal: controller.signal,
        headers: { ...rosterConnectionHeaders(context, source),
          ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const payload = await response.json();
      if (!response.ok) throw new RosterError(payload?.error_code || 'roster_request_failed', 'Roster request failed.', response.status);
      return { layout: validateRosterLayout(payload), source: sourceOf(response), stale: staleOf(response) };
    } finally { clearTimeout(timer); this.pending.delete(controller); }
  }
  /**
   * A layout is only comparable with the one on screen when it comes from the
   * same authority. The two sources keep independent revisions, so a HASHI
   * revision 5 is not "older" than a Workbench revision 8 — treating it that
   * way is what kept the old groups on screen after the source changed.
   */
  accept(layout, generation, source = '', stale = false) {
    if (generation !== this.generation) { this.emit('stale_response_ignored'); return false; }
    const previous = this.state.layout;
    const sameSource = !this.state.source || !source ? true : this.state.source === source;
    if (previous && sameSource && (layout.scope_id !== previous.scope_id || layout.revision < previous.revision)) {
      this.emit('stale_response_ignored', { revision: layout.revision }); return false;
    }
    if (source && this.state.source && source !== this.state.source) this.emit('source_changed', { source });
    this.publish({ layout, source: source || this.state.source, error: null, status: stale ? 'stale' : 'ready' }); return true;
  }
  async load() {
    if (!this.context?.connectionId || !this.context.endpointFingerprint || this.state.saving) return null;
    const generation = this.generation; const sequence = ++this.requestSequence; const context = { ...this.context };
    if (!this.state.layout) this.publish({ status: 'loading', error: null });
    this.emit('load_started');
    try {
      const { layout, source, stale } = await this.request('GET', undefined, context);
      if (!this.accept(layout, generation, source, stale)) return null;
      this.emit('load_completed', { revision: layout.revision, group_count: layout.groups.length, source: this.state.source });
      return layout;
    } catch (error) {
      if (generation !== this.generation || sequence !== this.requestSequence || this.state.saving) return null;
      this.publish({ status: this.state.layout ? 'stale' : 'error', error: error.code || 'roster_load_failed' });
      this.emit('load_failed', { error_code: this.state.error }); return null;
    }
  }
  /**
   * Save a draft.
   *
   * `draftSource` is the authority the draft was *created* against, captured by
   * the editor when it opened. Using the source that is live at save time would
   * let a draft opened under this Workbench be written into the instance (or the
   * reverse) whenever the two copies happened to share a revision.
   */
  async save(draft, expectedRevision, draftSource = '') {
    if (this.state.status !== 'ready' || this.state.saving || !this.state.layout
        || draft.scope_id !== this.state.layout.scope_id) return { ok: false, code: 'roster_not_ready' };
    const source = String(draftSource || this.state.source || '');
    if (draftSource && this.state.source && draftSource !== this.state.source) {
      // The source moved while this draft was open: it belongs to the previous
      // authority, so it cannot be written anywhere. Keep it, ask for a reload.
      this.publish({ error: 'roster_source_changed', status: 'stale' });
      this.emit('save_failed', { error_code: 'roster_source_changed' });
      return { ok: false, code: 'roster_source_changed' };
    }
    const generation = this.generation; const context = { ...this.context };
    const body = rosterWriteBody(draft, expectedRevision);
    this.requestSequence += 1; // A pre-save GET failure must not demote a successful commit.
    this.publish({ saving: true, error: null }); this.emit('save_started', { expected_revision: expectedRevision });
    try {
      const { layout, source: answered } = await this.request('PUT', body, context, source);
      if (generation !== this.generation) return { ok: false, code: 'roster_connection_changed' };
      if (layout.scope_id !== draft.scope_id) throw new RosterError('roster_scope_mismatch', 'Source mismatch.', 409);
      this.accept(layout, generation, answered);
      this.emit('save_completed', { revision: layout.revision }); return { ok: true, layout };
    } catch (error) {
      if (generation !== this.generation) return { ok: false, code: 'roster_connection_changed' };
      if (!(error instanceof RosterError)) {
        // Response loss is ambiguous. Read once; NEVER automatically resend a write.
        try {
          const observed = await this.request('GET', undefined, context);
          if (generation !== this.generation) return { ok: false, code: 'roster_connection_changed' };
          this.accept(observed.layout, generation, observed.source);
          if (rosterContentEqual(observed.layout, draft)) return { ok: true, layout: observed.layout, reconciled: true };
        } catch { /* Keep draft; explicit reload/reapply is required. */ }
      }
      if (generation !== this.generation) return { ok: false, code: 'roster_connection_changed' };
      const code = error.code || 'roster_save_uncertain';
      // The source moved under this draft: the draft belongs to the other
      // authority, so it is kept but the view must reload before it can be saved.
      this.publish({ error: code, status: code === 'roster_source_changed' ? 'stale' : (this.state.layout ? 'ready' : 'error') });
      this.emit(code === 'roster_revision_conflict' ? 'revision_conflict' : 'save_failed', { error_code: code });
      return { ok: false, code };
    } finally { if (generation === this.generation) this.publish({ saving: false }); }
  }
}
