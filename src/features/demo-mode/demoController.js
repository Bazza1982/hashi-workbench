import { DemoError, MAX_MESSAGE_CHARS, TERMINAL, projectConfig, projectLease, projectResponse, validateBody } from '../../../shared/demo_protocol.js';
import { createBrowserUuid } from '../../browserId.js';
import { createDemoClient } from './demoClient.js';

const emptyView = () => ({ messages: [], draft: '', attachments: [], attachmentError: null,
  activity: null, cursor: '', before: null, hasMore: false, historical: false, error: null });
const initial = () => ({ phase: 'loading', config: null, lease: null, activeId: null, views: {}, initialDraft: '', initialAttachments: [],
  attachmentError: null, error: null, sending: false, creating: false, ending: false, retry: false });
const clampMessages = messages => messages.slice(-100);
function withLocalPreviews(previous, message) {
  const previews = new Map((previous?.attachments || []).map(item => [item.attachment_id, item.previewUrl]));
  return { ...message, attachments: (message.attachments || []).map(item => ({
    ...item, ...(previews.get(item.attachment_id) ? { previewUrl: previews.get(item.attachment_id) } : {}),
  })) };
}
function putMessage(messages, message) {
  const i = messages.findIndex(m => m.message_id === message.message_id);
  const projected = withLocalPreviews(i < 0 ? null : messages[i], message);
  return clampMessages(i < 0 ? [...messages, projected] : messages.map((m, index) => index === i ? projected : m));
}
function hex(buffer) { return [...new Uint8Array(buffer)].map(value => value.toString(16).padStart(2, '0')).join(''); }
function previewUrl(file) {
  if (!file?.type?.startsWith('image/') || typeof URL?.createObjectURL !== 'function') return null;
  return URL.createObjectURL(file);
}
function blockedMediaType(file) {
  const type = String(file?.type || '').split(';', 1)[0].trim().toLowerCase();
  return ['text/html', 'application/xhtml+xml', 'image/svg+xml', 'application/javascript', 'text/javascript'].includes(type)
    || type.includes('+xml');
}
function modality(mediaType) {
  const type = String(mediaType || '');
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('video/')) return 'video';
  return 'document';
}

/** Disposable browser projection. HASHI remains the lease/session/run authority. */
export class DemoController {
  constructor({ api = createDemoClient(), uuid = createBrowserUuid, now = () => Date.now(), timers = globalThis } = {}) {
    this.api = api; this.uuid = uuid; this.now = now; this.timers = timers;
    this.state = initial(); this.listeners = new Set(); this.requests = new Set(); this.generation = 0;
    this.pollVersion = 0; this.stopped = false; this.pending = null; this.bootstrap = null; this.seen = new Set();
  }
  subscribe = listener => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  getSnapshot = () => this.state;
  set(patch) { this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener(); }
  view(sid, patch) { const old = this.state.views[sid] || emptyView(); this.set({ views: { ...this.state.views, [sid]: { ...old, ...patch } } }); }
  current(generation) { return !this.stopped && generation === this.generation; }
  async request(path, options = {}, controller = new AbortController()) {
    this.requests.add(controller);
    try { return await this.api(path, { csrf: this.state.lease?.csrf_token, ...options, signal: controller.signal }); }
    finally { this.requests.delete(controller); }
  }
  clearTimers() { this.timers.clearTimeout(this.expiryTimer); this.timers.clearTimeout(this.pollTimer); }
  stopPoll() { this.pollVersion++; this.pollAbort?.abort(); this.timers.clearTimeout(this.pollTimer); }
  revoke(items = []) { for (const item of items) if (item.previewUrl) URL?.revokeObjectURL?.(item.previewUrl); }
  revokeAll() {
    this.revoke(this.state.initialAttachments);
    for (const view of Object.values(this.state.views)) {
      this.revoke(view.attachments);
      for (const message of view.messages || []) this.revoke(message.attachments);
    }
  }
  invalidate() { this.generation++; this.stopPoll(); this.clearTimers(); for (const c of this.requests) c.abort(); this.requests.clear(); this.revokeAll(); this.pending = null; this.bootstrap = null; this.sessionIntent = null; this.seen.clear(); }
  dispose() { this.stopped = true; this.invalidate(); this.state = initial(); }
  expire(code = null) {
    this.invalidate(); this.set({ ...initial(), config: this.state.config, phase: 'expired', error: code });
  }
  armExpiry() {
    this.timers.clearTimeout(this.expiryTimer);
    const lease = this.state.lease;
    if (!lease) return;
    const end = Math.min(Date.parse(lease.expires_at), lease.idle_expires_at ? Date.parse(lease.idle_expires_at) : Infinity);
    const remaining = end - this.now();
    if (remaining <= 0) { this.expire(); return; }
    this.expiryTimer = this.timers.setTimeout(() => this.expire(), Math.min(remaining, 86400000));
  }
  fail(error, generation, sid = null) {
    if (!this.current(generation)) return;
    const code = error instanceof DemoError ? error.code : 'demo_unavailable';
    if (['demo_expired', 'demo_identity_required'].includes(code)) { this.expire(code); return; }
    if (sid) this.view(sid, { error: code }); else this.set({ error: code });
  }
  async start() {
    this.stopped = false; this.invalidate(); const g = this.generation;
    this.set({ ...initial(), initialDraft: this.state.initialDraft });
    try {
      const config = projectConfig(await this.request('/config'));
      if (!this.current(g)) return;
      this.set({ config });
      try {
        const lease = projectLease(await this.request('/me'));
        if (!this.current(g)) return;
        await this.adoptLease(lease);
      } catch (error) {
        if (!this.current(g)) return;
        if (error.code === 'demo_identity_required') this.set({ phase: 'initial' });
        else if (error.code === 'demo_expired') this.expire();
        else throw error;
      }
    } catch (error) { if (this.current(g)) this.set({ phase: 'unavailable', error: error.code || 'demo_unavailable' }); }
  }
  async adoptLease(lease) {
    this.set({ lease, phase: 'ready', error: null }); this.armExpiry();
    if (this.state.phase !== 'ready') return;
    if (lease.sessions.length) await this.select(lease.sessions[0].id);
  }
  async refreshLease(g) {
    const lease = projectLease(await this.request('/me'));
    if (!this.current(g)) return;
    if (lease.lease_epoch !== this.state.lease?.lease_epoch) { this.expire(); return; }
    this.set({ lease }); this.armExpiry();
  }
  draft(value) {
    if (this.state.sending || this.state.retry || !['initial', 'ready'].includes(this.state.phase)) return;
    if (this.state.activeId) this.view(this.state.activeId, { draft: value }); else this.set({ initialDraft: value });
  }
  selectedAttachments() {
    return this.state.activeId ? this.state.views[this.state.activeId]?.attachments || [] : this.state.initialAttachments;
  }
  addFiles(files) {
    if (this.state.sending || this.state.retry || !this.state.config?.capabilities.uploads || !['initial', 'ready'].includes(this.state.phase)) return;
    const limits = this.state.config.limits, existing = this.selectedAttachments(), accepted = [];
    let total = existing.reduce((sum, item) => sum + item.file.size, 0), error = null;
    for (const file of Array.from(files || [])) {
      if (!file || file.size <= 0) { error = 'attachmentEmpty'; continue; }
      if (blockedMediaType(file)) { error = 'attachmentUnsupported'; continue; }
      if (file.size > limits.max_attachment_bytes) { error = 'attachmentTooLarge'; continue; }
      if (existing.length + accepted.length >= limits.max_attachments_per_message) { error = 'attachmentLimit'; continue; }
      if (total + file.size > limits.max_total_attachment_bytes_per_message) { error = 'attachmentTotalTooLarge'; continue; }
      total += file.size;
      accepted.push({ localId: this.uuid(), uploadKey: this.uuid(), file, previewUrl: previewUrl(file), remote: null, phase: 'selected' });
    }
    if (this.state.activeId) this.view(this.state.activeId, { attachments: [...existing, ...accepted], attachmentError: error });
    else this.set({ initialAttachments: [...existing, ...accepted], attachmentError: error });
  }
  removeAttachment(localId) {
    if (this.state.sending || this.state.retry) return;
    const existing = this.selectedAttachments(), removed = existing.find(item => item.localId === localId);
    this.revoke(removed ? [removed] : []);
    const attachments = existing.filter(item => item.localId !== localId);
    if (this.state.activeId) this.view(this.state.activeId, { attachments, attachmentError: null });
    else this.set({ initialAttachments: attachments, attachmentError: null });
  }
  again() { if (this.state.phase === 'expired' && !this.state.lease) this.set({ ...initial(), config: this.state.config, phase: this.state.config ? 'initial' : 'unavailable' }); }
  async ensureLease(locale, generation) {
    if (this.state.lease) return;
    if (!this.bootstrap) {
      this.set({ phase: 'bootstrapping' });
      this.bootstrap = (async () => {
        // A previous Set-Cookie may have arrived even when its JSON reply was lost.
        try { return projectLease(await this.request('/me')); }
        catch (error) { if (error.code !== 'demo_identity_required') throw error; }
        try { return projectLease(await this.request('/bootstrap', { method: 'POST', body: { locale } })); }
        catch (error) {
          // Another tab may have received the cookie between /me and bootstrap.
          if (error.code === 'demo_csrf_denied') return projectLease(await this.request('/me'));
          throw error;
        }
      })();
    }
    let lease;
    try { lease = await this.bootstrap; } finally { if (this.current(generation)) this.bootstrap = null; }
    if (!this.current(generation)) return;
    await this.adoptLease(lease);
  }
  async newSession(title) {
    if (this.state.phase !== 'ready' || this.state.creating || this.state.sending) return;
    if (this.state.lease.sessions.length >= this.state.config.limits.max_sessions) { this.set({ error: 'sessionLimit' }); return; }
    const g = this.generation; this.set({ creating: true, error: null });
    // Keep the same intent key until a successful reply, including an ambiguous network failure.
    if (!this.sessionIntent) this.sessionIntent = { idempotency_key: this.uuid(), ...(title ? { title } : {}) };
    try {
      const data = projectResponse('createSession', await this.request('/sessions', { method: 'POST', body: this.sessionIntent }));
      if (!this.current(g)) return;
      if (data.lease_epoch !== this.state.lease.lease_epoch) { this.expire(); return; }
      this.sessionIntent = null;
      const sessions = this.state.lease.sessions.filter(s => s.id !== data.session.id).concat(data.session);
      this.set({ lease: { ...this.state.lease, sessions } });
      await this.refreshLease(g); if (this.current(g)) await this.select(data.session.id);
    } catch (error) { this.fail(error, g); }
    finally { if (this.current(g)) this.set({ creating: false }); }
  }
  async select(sid, { recovering = false } = {}) {
    if (!recovering) this.cursorRecoveries = 0;
    if (!this.state.lease?.sessions.some(s => s.id === sid)) return;
    this.stopPoll(); this.seen.clear(); const p = this.pollVersion, g = this.generation;
    this.set({ activeId: sid });
    try {
      const data = projectResponse('snapshot', await this.request(`/sessions/${sid}/snapshot`));
      if (!this.current(g) || p !== this.pollVersion) return;
      if (data.lease_epoch !== this.state.lease.lease_epoch || data.session_id !== sid) { this.expire('demo_protocol_mismatch'); return; }
      const previous = this.state.views[sid]?.messages || [];
      this.view(sid, { messages: data.messages.map(message => withLocalPreviews(
        previous.find(item => item.message_id === message.message_id), message,
      )), activity: data.activity, cursor: data.cursor,
        before: data.before || null, hasMore: data.has_more, historical: false, error: null });
      this.poll(sid, g, p);
    } catch (error) { if (p === this.pollVersion) this.fail(error, g, sid); }
  }
  async uploadAttachment(sid, item) {
    if (!item.sha256) item.sha256 = hex(await crypto.subtle.digest('SHA-256', await item.file.arrayBuffer()));
    if (!item.remote) {
      const staged = projectResponse('stageAttachment', await this.request(`/sessions/${sid}/attachments`, { method: 'POST', body: {
        filename: item.file.name, media_type: item.file.type || 'application/octet-stream', size_bytes: item.file.size, sha256: item.sha256,
      } }));
      if (staged.session_id !== sid) throw new DemoError('demo_protocol_mismatch');
      item.remote = staged.attachment; item.phase = 'staged';
    }
    if (item.phase === 'staged') {
      const uploaded = projectResponse('uploadAttachment', await this.request(
        `/sessions/${sid}/attachments/${item.remote.attachment_id}/content`,
        { method: 'PUT', rawBody: item.file },
      ));
      if (uploaded.session_id !== sid) throw new DemoError('demo_protocol_mismatch');
      item.remote = uploaded.attachment; item.phase = 'uploaded';
    }
    if (item.phase === 'uploaded') {
      const committed = projectResponse('commitAttachment', await this.request(
        `/sessions/${sid}/attachments/${item.remote.attachment_id}/commit`,
        { method: 'POST', body: {} },
      ));
      if (committed.session_id !== sid || committed.attachment.state !== 'committed') throw new DemoError('demo_protocol_mismatch');
      item.remote = committed.attachment; item.phase = 'committed';
    }
    return item.remote;
  }
  async send(locale = 'en') {
    if (this.state.sending || !['initial', 'ready'].includes(this.state.phase)) return;
    const g = this.generation, originalSid = this.state.activeId;
    const text = this.pending?.text ?? (originalSid ? this.state.views[originalSid]?.draft : this.state.initialDraft) ?? '';
    const selected = this.pending?.attachments ?? this.selectedAttachments();
    try {
      validateBody('run', { idempotency_key: this.pending?.key || 'validation-placeholder', text,
        attachments: selected.map(item => ({ attachment_id: item.remote?.attachment_id || item.localId })) });
      if ([...text].length > this.state.config.limits.max_input_chars) throw new DemoError('demo_message_too_large');
      if (selected.length > this.state.config.limits.max_attachments_per_message ||
          selected.some(item => item.file.size > this.state.config.limits.max_attachment_bytes) ||
          selected.reduce((sum, item) => sum + item.file.size, 0) > this.state.config.limits.max_total_attachment_bytes_per_message)
        throw new DemoError('demo_message_too_large');
      if (new TextEncoder().encode(JSON.stringify({ idempotency_key: 'x'.repeat(128), text,
        attachments: selected.map(item => ({ attachment_id: item.remote?.attachment_id || item.localId })) })).length > this.state.config.limits.max_request_bytes)
        throw new DemoError('demo_message_too_large');
    } catch (error) { this.fail(error, g, originalSid); return; }
    this.set({ sending: true, error: null });
    try {
      await this.ensureLease(locale, g);
      if (!this.current(g)) return;
      const sid = this.pending?.sid || this.state.activeId;
      if (this.state.views[sid]?.historical) await this.select(sid);
      if (!this.current(g)) return;
      if (!sid) throw new DemoError('demo_protocol_mismatch');
      if (!this.pending) this.pending = { sid, key: this.uuid(), text, attachments: [...selected] };
      if (!originalSid) this.view(sid, { draft: text, attachments: [...selected] });
      const uploaded = [];
      for (const item of this.pending.attachments) uploaded.push(await this.uploadAttachment(sid, item));
      const refs = uploaded.map(item => ({ attachment_id: item.attachment_id }));
      const data = projectResponse('run', await this.request(`/sessions/${sid}/runs`, { method: 'POST',
        body: { idempotency_key: this.pending.key, text: this.pending.text, attachments: refs } }));
      if (!this.current(g)) return;
      if (data.session_id !== sid) throw new DemoError('demo_protocol_mismatch');
      const view = this.state.views[sid] || emptyView();
      // Admission can arrive after later progress on the independent event connection.
      const observed = view.activity;
      const progress = ['queued', 'starting', 'generating', 'stopping', 'completed', 'failed', 'stopped'];
      const activity = observed?.run_id === data.run_id && progress.indexOf(observed.state) >= progress.indexOf(data.state)
        ? observed : { run_id: data.run_id, state: data.state };
      const messageAttachments = uploaded.map((item, index) => ({ attachment_id: item.attachment_id, filename: item.filename,
        media_type: item.media_type, size_bytes: item.size_bytes, modality: modality(item.media_type),
        ...(this.pending.attachments[index]?.previewUrl ? { previewUrl: this.pending.attachments[index].previewUrl } : {}) }));
      this.view(sid, { messages: putMessage(view.messages, { message_id: data.message_id, role: 'user', text,
        attachments: messageAttachments, run_id: data.run_id }), draft: view.draft === text ? '' : view.draft,
        attachments: [], attachmentError: null, activity, error: null });
      this.pending = null; this.set({ initialDraft: '', initialAttachments: [], attachmentError: null, retry: false });
      await this.refreshLease(g);
    } catch (error) {
      if (this.current(g)) {
        const failedSid = this.pending?.sid || originalSid;
        // These responses prove that no Run was admitted, so the visitor must be
        // able to edit/remove the rejected input instead of being trapped in Retry.
        if (['demo_invalid_request', 'demo_message_too_large', 'demo_idempotency_conflict',
          'demo_budget_exhausted', 'demo_csrf_denied', 'demo_object_not_found'].includes(error.code)) this.pending = null;
        this.set({ retry: Boolean(this.pending), phase: this.state.lease ? 'ready' : 'initial' });
        this.fail(error, g, failedSid);
      }
    } finally { if (this.current(g)) this.set({ sending: false }); }
  }
  async cancel() {
    const sid = this.state.activeId, run = this.state.views[sid]?.activity;
    if (!run || TERMINAL.has(run.state)) return;
    const g = this.generation;
    try {
      const result = projectResponse('cancel', await this.request(`/sessions/${sid}/runs/${run.run_id}/cancel`, { method: 'POST', body: {} }));
      if (this.current(g)) this.view(sid, { activity: { run_id: result.run_id, state: result.state }, error: null });
    } catch (error) { this.fail(error, g, sid); }
  }
  async older() {
    const sid = this.state.activeId, view = this.state.views[sid], g = this.generation, p = this.pollVersion;
    if (!view?.before || !view.hasMore) return;
    try {
      const data = projectResponse('snapshot', await this.request(`/sessions/${sid}/snapshot?before=${encodeURIComponent(view.before)}`));
      if (!this.current(g) || p !== this.pollVersion) return;
      if (data.session_id !== sid || data.lease_epoch !== this.state.lease.lease_epoch) throw new DemoError('demo_protocol_mismatch');
      // Bounded historical window; returning to this conversation reloads its current snapshot.
      this.stopPoll(); this.view(sid, { messages: data.messages, before: data.before || null, hasMore: data.has_more, historical: true });
    } catch (error) { this.fail(error, g, sid); }
  }
  async poll(sid, g, p, failures = 0) {
    if (!this.current(g) || p !== this.pollVersion) return;
    this.pollAbort = new AbortController();
    const view = this.state.views[sid];
    try {
      const data = projectResponse('events', await this.request(`/sessions/${sid}/events?cursor=${encodeURIComponent(view.cursor)}&wait_seconds=20`, {}, this.pollAbort), { textDeltas: this.state.config.capabilities.text_deltas });
      if (!this.current(g) || p !== this.pollVersion) return;
      if (data.session_id !== sid || data.lease_epoch !== this.state.lease.lease_epoch) throw new DemoError('demo_protocol_mismatch');
      let next = { ...this.state.views[sid], cursor: data.cursor };
      for (const event of data.events) {
        if (this.seen.has(event.event_id)) continue;
        this.seen.add(event.event_id); if (this.seen.size > 256) this.seen.delete(this.seen.values().next().value);
        if (event.kind === 'session.expired') { this.expire(); return; }
        if (event.message) next.messages = putMessage(next.messages, event.message);
        if (event.kind === 'run.status') next.activity = { run_id: event.run_id, state: event.state };
        if (event.kind === 'run.error') { next.activity = { run_id: event.run_id, state: 'failed' }; next.error = event.code; }
        if (event.kind === 'message.delta') {
          const existing = next.messages.find(m => m.message_id === event.message_id);
          const text = (existing?.text || '') + event.delta;
          if ([...text].length > MAX_MESSAGE_CHARS) throw new DemoError('demo_protocol_mismatch');
          next.messages = putMessage(next.messages, { message_id: event.message_id, role: 'assistant', text, run_id: event.run_id });
        }
      }
      this.view(sid, next);
      this.pollTimer = this.timers.setTimeout(() => this.poll(sid, g, p), data.events.length ? 0 : 250);
    } catch (error) {
      if (!this.current(g) || p !== this.pollVersion || this.pollAbort.signal.aborted) return;
      this.fail(error, g, sid);
      if (!this.current(g) || ['demo_budget_exhausted', 'demo_protocol_mismatch', 'demo_object_not_found', 'demo_csrf_denied'].includes(error.code)) return;
      if (error.code === 'demo_invalid_request') {
        if ((this.cursorRecoveries || 0) < 1) { this.cursorRecoveries = 1; await this.select(sid, { recovering: true }); }
        return;
      }
      if (failures < 4) {
        const delay = Math.max((error.retryAfter || 0) * 1000, Math.min(16000, 1000 * 2 ** failures)) + Math.floor(Math.random() * 250);
        this.pollTimer = this.timers.setTimeout(() => this.poll(sid, g, p, failures + 1), delay);
      }
    }
  }
  async end() {
    if (!this.state.lease || this.state.ending) return;
    const lease = this.state.lease; this.invalidate(); const g = this.generation;
    this.set({ ...initial(), config: this.state.config, lease: { ...lease, sessions: [] }, phase: 'expired', ending: true });
    try {
      await this.request('/me', { method: 'DELETE', body: {}, csrf: lease.csrf_token });
      if (this.current(g)) { this.set({ lease: null, ending: false }); this.onEnded?.(lease.lease_epoch); }
    } catch (error) {
      if (this.current(g)) {
        if (['demo_expired', 'demo_identity_required'].includes(error.code)) this.set({ lease: null, ending: false });
        else this.set({ error: 'endFailed', ending: false });
      }
    }
  }
}
