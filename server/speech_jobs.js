import { randomUUID, randomBytes } from 'node:crypto';
import { mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  prepareSpeechRequest, generateSpeech, speechConnectionKey,
  speechFailurePayload, validateSpeechIngress,
} from './speech_proxy.js';
import { speechPlaybackParts } from './speech_parts.js';
import { prepareLogicalSpeech } from './speech_preparation.js';
import { readingSource, performancePresentation, readingError } from './speech_reading_store.js';

const CHUNK_BYTES = 256 * 1024;
const JOB_ID = /^[0-9a-f-]{36}$/u;

// Native leases stay transient. Explicitly saved reading results use the
// installation-owned store; stopping delivery never deletes a saved recording.
export class SpeechJobs {
  constructor(dependencies, {
    now = Date.now, leaseMs = 60000, retentionMs = 120000, maximum = 8,
    temporaryRoot = tmpdir(), timer = true, readingStore = null,
  } = {}) {
    this.dependencies = dependencies;
    this.readingStore = readingStore;
    Object.assign(this, { now, leaseMs, retentionMs, maximum, temporaryRoot });
    this.jobs = new Map();
    // Short-lived, in-memory read capabilities let an existing player finish
    // its own saved recording after the selected connection changes.
    this.playbacks = new Map();
    this.timerEnabled = timer;
    this.timer = null;
  }

  startPruning() {
    if (!this.timerEnabled || this.timer || !this.jobs.size) return;
    this.timer = setInterval(() => this.prune(), Math.min(5000, this.leaseMs));
    this.timer.unref();
  }

  stopPruning() {
    if (!this.timer || this.jobs.size) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  discard(job) {
    if (job.disposed) return;
    job.disposed = true;
    job.controller.abort();
    job.wake?.();
    // Keep the slot until synthesis and cleanup settle, including on I/O failure.
    job.cleanup = Promise.resolve(job.task).catch(() => {}).then(() => this.remove(job));
  }

  async remove(job) {
    try {
      if (job.directory && !job.persistent) await rm(job.directory, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100,
      });
      this.jobs.delete(job.id);
      job.cleanupFailed = false;
      this.stopPruning();
    } catch (error) {
      job.cleanupFailed = true;
      job.cleanupAfter = this.now() + 30000;
      console.warn('[hashi.speech] Temporary audio cleanup failed', { error_type: error.name });
    }
  }

  prune() {
    for (const job of this.jobs.values()) {
      if (job.disposed) {
        if (job.cleanupFailed && this.now() >= job.cleanupAfter) {
          job.cleanupFailed = false;
          job.cleanup = this.remove(job);
        }
        continue;
      }
      const lifetime = job.state === 'running' ? this.leaseMs : this.retentionMs;
      if (this.now() - job.seen > lifetime) this.discard(job);
    }
  }

  async create(agent, body) {
    this.prune();
    if ([...this.jobs.values()].filter(job => job.state === 'running').length >= this.maximum) {
      throw Object.assign(new Error('speech_busy'), { code: 'speech_busy', status: 429 });
    }
    const connection = this.dependencies.registry.active();
    const prepared = prepareSpeechRequest(agent, body, connection);
    const wantsPersistent = body?.persist === true;
    // F39: a persistent request must still produce audio when the reading store is
    // unavailable. Fall back to temporary delivery and say so, instead of failing
    // every read that happens to prefer saved audio.
    const persistent = wantsPersistent && Boolean(this.readingStore);
    const storageDegraded = wantsPersistent && !persistent;
    const source = readingSource(body?.source);
    // Reserve before any await so simultaneous starts cannot overbook it.
    const job = {
      id: randomUUID(), agent, connectionKey: prepared.connectionKey, state: 'running',
      seen: this.now(), controller: new AbortController(), segments: 0, disposed: false,
      directory: null, progressive: body?.progressive === true || persistent,
      parts: [], played: 0, wake: null, prepared, connection, persistent, storageDegraded,
      source, created: new Date(this.now()).toISOString(), preview: prepared.speechBody.text.slice(0, 240),
      textCharacters: prepared.speechBody.text.length,
    };
    prepared.taskAttempts = new Map();
    this.jobs.set(job.id, job);
    this.startPruning();
    job.task = Promise.resolve().then(async () => {
      try {
        job.directory = persistent
          ? await this.readingStore.create(connection.id, agent, this.record(job))
          : await mkdtemp(path.join(this.temporaryRoot, 'hashi-speech-delivery-'));
        job.controller.signal.throwIfAborted();
        if (job.progressive) {
          await this.startProgressive(job);
          return;
        }
        const result = await generateSpeech(prepared, connection, {
          ...this.dependencies,
          signal: job.controller.signal,
          onProgress: count => { job.segments = count; },
        });
        job.controller.signal.throwIfAborted();
        const { content_b64: encoded, ...metadata } = result;
        if (!result.skipped) {
          await writeFile(path.join(job.directory, 'audio.ogg'), Buffer.from(encoded, 'base64'));
        }
        job.controller.signal.throwIfAborted();
        job.result = metadata;
        job.state = 'completed';
        job.seen = this.now();
      } catch (error) {
        job.error = speechFailurePayload(error);
        job.status = Number(error.status) || 502;
        job.state = 'failed';
        job.seen = this.now();
      } finally {
        // A failed part retains only its not-yet-delivered text for explicit retry.
        if (!job.progressive || job.state === 'completed' || job.disposed) prepared.speechBody.text = '';
        await this.persist(job);
      }
    }).catch(error => {
      job.error = speechFailurePayload(error); job.status = Number(error.status) || 507;
      job.state = 'failed'; job.seen = this.now();
    });
    return { ok: true, job_id: job.id, state: job.state,
      ...(job.progressive ? { protocol: 'speech-parts-v1' } : {}),
      ...(job.persistent ? { reading: this.record(job) } : {}),
      // F39: temporary delivery is negotiated up front, so the client can play it
      // through the ordinary job path instead of treating it as a broken reading.
      ...(job.storageDegraded ? { storage_degraded: 'speech_storage_unavailable' } : {}) };
  }

  async startProgressive(job) {
    if (!job.plan) {
      const skipped = await prepareLogicalSpeech(job.prepared, job.connection, {
        ...this.dependencies, signal: job.controller.signal, retryFailed: job.retryFailed, onPreparation: () => this.persist(job),
      });
      job.controller.signal.throwIfAborted();
      if (skipped) { job.result = skipped; job.state = 'completed'; return; }
      job.plan = [...speechPlaybackParts(job.prepared.speechBody.text)];
      await this.persist(job);
    }
    await this.producePreparedParts(job);
  }

  async producePreparedParts(job) {
    while (job.parts.length < job.plan.length) {
      job.controller.signal.throwIfAborted();
      // Current playback plus one prefetched part. Polling alone cannot permit
      // unbounded native work or decoded audio accumulation on a paused page.
      if (job.parts.length - job.played >= 2) {
        await new Promise(resolve => { job.wake = resolve; });
        job.wake = null;
        continue;
      }
      const part = job.plan[job.parts.length];
      const prepared = { ...job.prepared, speechBody: {
        ...job.prepared.speechBody, text: part.text,
        request_id: job.prepared.speechBody.request_id + '-playback-' + part.index,
      } };
      // Existing bounded TUI/provider requests remain qualified. A 500-unit
      // playback batch is internally composed from those safe requests.
      const result = await generateSpeech(prepared, job.connection, {
        ...this.dependencies, signal: job.controller.signal, retryFailed: job.retryFailed,
      });
      job.controller.signal.throwIfAborted();
      if (result.skipped) {
        job.result = result; job.state = 'completed'; return;
      }
      const { content_b64, ...metadata } = result;
      const staging=path.join(job.directory, String(part.index) + '.pending');
      await writeFile(staging, Buffer.from(content_b64, 'base64'));
      await rename(staging, path.join(job.directory, String(part.index) + '.ogg'));
      job.controller.signal.throwIfAborted();
      // Publish only after the complete, validated part is fully written to its
      // processing file. Never publish a half-written audio asset.
      const parts = [...job.parts, { ...metadata, index: part.index, logical_index: part.logicalIndex,
        text_start: part.start, text_end: part.end, speech_units: part.units }];
      await this.persist(job, { parts });
      job.parts = parts;
      // Persisted audio now owns these bytes; retain only preparation and failed/unknown tasks.
      for (const [key, entry] of job.prepared.taskAttempts) {
        if (entry.state === 'completed' && entry.result?.content_b64) job.prepared.taskAttempts.delete(key);
      }
      part.text = '';
      job.segments = job.parts.length;
    }
    job.state = 'completed';
    job.result = { ok: true, request_id: job.prepared.speechBody.request_id };
    job.prepared.speechBody.text = '';
    job.seen = this.now();
  }

  acknowledge(job, value) {
    const played = Number(value);
    if (!Number.isSafeInteger(played) || played < 0 || played > job.parts.length) {
      throw Object.assign(new Error('speech_range_invalid'), { code: 'speech_range_invalid', status: 416 });
    }
    job.played = Math.max(job.played, played);
    job.wake?.();
  }

  retry(job) {
    if (!job.progressive || job.state !== 'failed') {
      throw Object.assign(new Error('speech_not_ready'), { code: 'speech_not_ready', status: 409 });
    }
    if ([...this.jobs.values()].filter(value => value.state === 'running').length >= this.maximum) {
      throw readingError('speech_busy', 429);
    }
    job.state = 'running';
    job.error = null;
    job.retryFailed = true;
    job.seen = this.now();
    job.task = Promise.resolve().then(async () => {
      if (!job.directory) job.directory = job.persistent
        ? await this.readingStore.create(job.connection.id, job.agent, this.record(job))
        : await mkdtemp(path.join(this.temporaryRoot, 'hashi-speech-delivery-'));
      await this.startProgressive(job);
    }).catch(error => {
      job.error = speechFailurePayload(error);
      job.status = Number(error.status) || 502;
      job.state = 'failed';
      job.seen = this.now();
    }).finally(() => this.persist(job)).catch(error => {
      job.error = speechFailurePayload(error);
      job.status = Number(error.status) || 502;
      job.state = 'failed';
      job.seen = this.now();
    });
  }

  lookup(agent, id) {
    this.prune();
    const job = JOB_ID.test(String(id || '')) ? this.jobs.get(id) : null;
    if (!job || job.agent !== agent || job.disposed) {
      throw Object.assign(new Error('speech_job_not_found'), { code: 'speech_job_not_found', status: 404 });
    }
    if (job.connectionKey !== speechConnectionKey(this.dependencies.registry.active())) {
      this.discard(job);
      throw Object.assign(new Error('speech_connection_changed'), { code: 'speech_connection_changed', status: 409 });
    }
    job.seen = this.now();
    return job;
  }

  record(job, override = {}) {
    const parts = override.parts || job.parts;
    return { version: 1, id: job.id, connection_id: job.connection.id, agent: job.agent,
      source: job.source, reason: job.prepared.reason, created_at: job.created,
      sort_key: job.created + ':' + job.id, preview: job.preview, text_characters: job.textCharacters,
      state: job.state, partial: job.state !== 'completed', parts,
      total: job.plan?.length ?? null, result: job.result,
      performance: performancePresentation(job.prepared, parts),
      storage_degraded: job.storageDegraded ? 'speech_storage_unavailable' : undefined,
      failure: job.state === 'failed' ? job.error : undefined };
  }
  async persist(job, override) {
    if (!job.persistent || !job.directory) return;
    const record = this.record(job, override);
    job.saved = (job.saved || Promise.resolve()).catch(() => {}).then(() => this.readingStore.save(job.directory, record));
    try { await job.saved; } catch { throw readingError('speech_storage_failed', 507); }
  }
  recovered(record) {
    if (record.state !== 'running') return record;
    // A server restart cannot silently resume native work or claim it completed.
    const complete = record.total > 0 && record.parts.length === record.total;
    return { ...record, state: complete ? 'completed' : 'failed', partial: !complete,
      failure: complete ? undefined : { ok: false, error_code: 'speech_reading_interrupted',
        error_message: 'Generation was interrupted. Saved audio remains available.' } };
  }
  playbackToken(agent, id, source, previous = '') {
    const now = this.now();
    for (const [key, item] of this.playbacks) if (item.expires <= now) this.playbacks.delete(key);
    if (this.checkPlayback(previous, agent, id, source)) return previous;
    while (this.playbacks.size >= 256) this.playbacks.delete(this.playbacks.keys().next().value);
    const token = randomBytes(32).toString('hex');
    this.playbacks.set(token, { agent, id, source, expires: now + 3600000 });
    return token;
  }
  checkPlayback(token, agent, id, source) {
    const item = this.playbacks.get(String(token || ''));
    if (!item || item.expires <= this.now() || item.agent !== agent || item.id !== id || item.source !== source) return false;
    item.expires = this.now() + 3600000;
    return true;
  }
  async savedReading(agent, id, sourceId = '') {
    const connection = this.dependencies.registry.active();
    const source = sourceId || connection?.id;
    if (!source || !this.readingStore) throw readingError('speech_job_not_found', 404);
    const active = this.jobs.get(id);
    if (active && active.persistent && !active.disposed && active.agent === agent
        && active.connection.id === source) {
      if (active.state === 'running' && connection?.id === source && active.connectionKey !== speechConnectionKey(connection)) {
        this.discard(active);
        throw readingError('speech_connection_changed', 409);
      }
      if (active.state === 'running' && connection?.id !== source) {
        // F37: stop new synthesis on the old source, but let the persistence chain
        // settle before reading, so the parts already published are not lost when
        // the connection changed mid-read. The persisted record is the only recovery
        // path; a second in-memory copy would vanish with the discarded job.
        this.discard(active);
        await active.cleanup;
        await active.saved;
      } else {
        active.seen = this.now();
        return { ...active, reading: this.record(active), original: active };
      }
    }
    // F37: rely on the persisted record. The persistence chain above already keeps
    // every published part on disk before the job is discarded.
    const saved = await this.readingStore.get(source, agent, id);
    const record = this.recovered(saved.record);
    return { ...record, directory: saved.directory, progressive: true,
      reading: record, plan: record.total == null ? null : { length: record.total } };
  }
  // The store path is scoped by (connection, agent), so reading it is the ownership
  // check for a saved reading that is not on the currently selected connection.
  async ownsSavedReading(source, agent, id) {
    if (!source || !this.readingStore) return false;
    try { await this.readingStore.get(source, agent, id); return true; } catch { return false; }
  }
  async listReadings(agent, options) {
    const connection = this.dependencies.registry.active();
    if (!connection?.id || !this.readingStore) throw readingError('speech_storage_unavailable', 503);
    const page = await this.readingStore.list(connection.id, agent, options);
    page.records = page.records.map(record => {
      const active = this.jobs.get(record.id);
      return active && !active.disposed ? this.record(active) : this.recovered(record);
    });
    return page;
  }
  async close() {
    clearInterval(this.timer ?? undefined);
    this.timer = null;
    this.playbacks.clear();
    const jobs = [...this.jobs.values()];
    for (const job of jobs) this.discard(job);
    await Promise.all(jobs.map(job => job.cleanup));
  }
}

export async function handleSpeechJob(req, res, jobs, action) {
  const reply = (status, body) => res.status(status).set('Cache-Control', 'no-store').json(body);
  try {
    validateSpeechIngress(req);
    if (action === 'saved-cancel') {
      const active = jobs.jobs.get(req.params.jobId);
      if (active && active.agent === req.params.agentId && active.persistent
          && active.connection.id === String(req.query.connection_id || jobs.dependencies.registry.active()?.id || '')) {
        jobs.discard(active); await active.cleanup;
      }
      return res.status(204).set('Cache-Control', 'no-store').end();
    }
    const selected = jobs.dependencies.registry.active()?.id || '';
    const source = String(req.query.connection_id || selected);
    const token = String(req.headers?.['x-workbench-playback'] || '');
    const continuedPlayback = ['saved-status', 'saved-audio'].includes(action)
      && jobs.checkPlayback(token, req.params.agentId, req.params.jobId, source);
    // F38: a saved reading may be played or deleted through the connection that owns
    // it while another connection is selected. Ownership comes from the existing
    // per-connection record scope, so no new authorization path is introduced.
    const crossConnection = ['saved-status', 'saved-audio', 'saved-delete'].includes(action);
    const ownedElsewhere = source !== selected && !continuedPlayback && crossConnection
      && await jobs.ownsSavedReading(source, req.params.agentId, req.params.jobId);
    if (source !== selected && !continuedPlayback && !ownedElsewhere) {
      throw readingError('speech_connection_changed', 409);
    }
    if (action === 'create') return reply(202, await jobs.create(req.params.agentId, req.body));
    if (action === 'saved-list') return reply(200, { ok: true, ...await jobs.listReadings(req.params.agentId, {
      sessionId: String(req.query.session_id || ''), before: String(req.query.before || ''),
    }) });
    if (action === 'saved-delete') {
      // F38: delete through the owning connection; the store delete re-checks that
      // this connection and Agent own the record.
      const active = jobs.jobs.get(req.params.jobId);
      if (active && active.agent === req.params.agentId && active.connection.id === source) {
        jobs.discard(active); await active.cleanup;
      }
      await jobs.readingStore.delete(source, req.params.agentId, req.params.jobId);
      return res.status(204).set('Cache-Control', 'no-store').end();
    }
    const saved = action.startsWith('saved-');
    const job = saved ? await jobs.savedReading(req.params.agentId, req.params.jobId, source)
      : jobs.lookup(req.params.agentId, req.params.jobId);
    if (saved) action = action.slice(6);
    if (action === 'delete') {
      jobs.discard(job);
      return res.status(204).set('Cache-Control', 'no-store').end();
    }
    if (job.progressive) {
      if (req.query.played != null && (!saved || job.original)) jobs.acknowledge(job.original || job, req.query.played);
      if (action === 'retry') {
        if (saved && !job.original) throw readingError('speech_reading_interrupted', 409);
        jobs.retry(job.original || job);
        return reply(202, { ok: true, job_id: job.id, state: (job.original || job).state });
      }
      if (action === 'status') {
        const from = Number(req.query.from ?? 0);
        if (!Number.isSafeInteger(from) || from < 0 || from > job.parts.length) {
          return reply(416, { ok: false, error_code: 'speech_range_invalid' });
        }
        return reply(200, { ok: true, job_id: job.id, protocol: 'speech-parts-v1',
          state: job.state, available: job.parts.length, total: job.plan?.length ?? null,
          ...(saved ? { playback_token: jobs.playbackToken(req.params.agentId, req.params.jobId, source, token) } : {}),
          parts: job.parts.slice(from, from + 2), result: job.result,
          ...(job.persistent || saved ? { reading: job.reading || jobs.record(job), can_retry: Boolean((job.original || (!saved && !job.disposed)) && job.state === 'failed') } : {}),
          ...(job.state === 'failed' ? { failure: job.error || job.failure, failed_part: job.parts.length } : {}) });
      }
    }
    if (!job.progressive && job.state === 'failed') return reply(job.status, job.error);
    if (action === 'status') return reply(200, {
      ok: true, job_id: job.id, state: job.state, segments: job.segments,
      ...(job.state === 'completed' ? { result: job.result } : {}),
    });
    const partText = String(req.query.part ?? '');
    const partIndex = Number(partText);
    const part = job.progressive && /^(0|[1-9][0-9]*)$/u.test(partText)
      && Number.isSafeInteger(partIndex) ? job.parts[partIndex] : null;
    const result = job.progressive ? part : job.result;
    if (action !== 'audio' || !result || result.skipped
        || (!job.progressive && job.state !== 'completed')) {
      return reply(409, { ok: false, error_code: 'speech_not_ready' });
    }
    const offsetText = String(req.query.offset ?? '0');
    const offset = Number(offsetText);
    if (!/^(0|[1-9][0-9]*)$/u.test(offsetText) || !Number.isSafeInteger(offset)
        || offset < 0 || offset >= result.size_bytes) {
      return reply(416, { ok: false, error_code: 'speech_range_invalid' });
    }
    const file = await open(path.join(job.directory, job.progressive ? String(part.index) + '.ogg' : 'audio.ogg'), 'r');
    let bytesRead;
    const content = Buffer.alloc(Math.min(CHUNK_BYTES, result.size_bytes - offset));
    try {
      ({ bytesRead } = await file.read(content, 0, content.length, offset));
    } finally { await file.close(); }
    if (bytesRead !== content.length) throw Object.assign(new Error('speech_response_invalid'), {
      code: 'speech_response_invalid', status: 502,
    });
    return res.status(200).set('Cache-Control', 'no-store')
      .set('Content-Type', 'application/octet-stream')
      .set('X-Hashi-Audio-Offset', String(offset))
      .set('X-Hashi-Audio-Size', String(result.size_bytes))
      .send(content);
  } catch (error) {
    if (!res.destroyed) return reply(Number(error.status) || 502, speechFailurePayload(error));
  }
}
