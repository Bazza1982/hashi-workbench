import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_DRAFT_EXPIRY_DAYS,
  MAX_CHAT_DRAFT_ATTACHMENTS,
  MAX_CHAT_DRAFT_ATTACHMENT_BYTES,
  MAX_CHAT_DRAFT_ATTACHMENT_STORE_BYTES,
  MAX_CHAT_DRAFT_TOTAL_ATTACHMENT_BYTES,
  validateDraftAttachmentId,
  validateDraftAttachmentIds,
  validateDraftScopeToken,
} from '../shared/chat_draft_contract.js';
import { identityMatches } from './chat_path_attachments.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WORKBENCH_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');
const INDEX_SCHEMA_VERSION = 1;
const KEY_SCHEMA_VERSION = 1;
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const MAGIC = Buffer.from('WBDRAFT1', 'ascii');
const UNREFERENCED_EXPIRY_MS = 24 * 60 * 60 * 1000;
const MAX_ATTACHMENT_RECORDS = 32_768;

export class ChatDraftAttachmentStoreError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ChatDraftAttachmentStoreError';
    this.code = code;
    this.status = status;
  }
}

function fail(code, message, status = 400) {
  throw new ChatDraftAttachmentStoreError(code, message, status);
}

function atomicWrite(pathname, bytes, { mode = 0o600 } = {}) {
  fs.mkdirSync(path.dirname(pathname), { recursive: true, mode: 0o700 });
  try { fs.chmodSync(path.dirname(pathname), 0o700); } catch { /* best effort */ }
  const temporary = `${pathname}.tmp-${process.pid}-${crypto.randomUUID()}`;
  let handle;
  try {
    handle = fs.openSync(temporary, 'wx', mode);
    fs.writeFileSync(handle, bytes);
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(temporary, pathname);
    try { fs.chmodSync(pathname, mode); } catch { /* best effort */ }
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
    try { fs.rmSync(temporary, { force: true }); } catch { /* best effort */ }
  }
}

function emptyIndex() {
  return { schema_version: INDEX_SCHEMA_VERSION, attachments: {} };
}

function safeFilename(value) {
  const filename = String(value || 'attachment.bin').normalize('NFC');
  if (
    !filename ||
    filename.length > 255 ||
    filename === '.' ||
    filename === '..' ||
    /[\\/\u0000-\u001f\u007f]/u.test(filename)
  ) {
    fail('draft_attachment_name_invalid', 'Draft attachment filename is invalid.');
  }
  return filename;
}

function safeMediaType(value) {
  const mediaType = String(value || 'application/octet-stream').split(';', 1)[0].trim().toLowerCase();
  if (!mediaType || mediaType.length > 160 || !/^[^\s/]+\/[^\s/]+$/u.test(mediaType)) {
    return 'application/octet-stream';
  }
  return mediaType;
}

function scopeDigest(scopeToken) {
  return crypto.createHash('sha256').update(scopeToken, 'utf8').digest('hex');
}

function canonicalAad(record) {
  return Buffer.from(JSON.stringify({
    format: 'workbench-chat-draft-attachment',
    format_version: 1,
    attachment_id: record.attachment_id,
    scope_digest: record.scope_digest,
    name: record.name,
    media_type: record.media_type,
    size: record.size,
    // Fixed copies are streamed and hashed while they are encrypted, so the
    // digest is not known when the AEAD header is written. Their bytes are
    // still verified against the stored digest on every read.
    sha256: record.reference_mode === 'snapshot' ? '' : record.sha256,
  }), 'utf8');
}

function projection(record) {
  return {
    attachment_id: record.attachment_id,
    name: record.name,
    media_type: record.media_type,
    size: record.size,
    ...(record.reference_mode === 'snapshot' ? { reference_mode: 'snapshot' } : {}),
  };
}

function normalizeIndex(value) {
  if (value === null) return emptyIndex();
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value.schema_version !== INDEX_SCHEMA_VERSION ||
    !value.attachments ||
    typeof value.attachments !== 'object' ||
    Array.isArray(value.attachments)
  ) {
    fail('draft_attachment_state_corrupt', 'Draft attachment state is corrupt.', 500);
  }
  const entries = Object.entries(value.attachments);
  if (entries.length > MAX_ATTACHMENT_RECORDS) {
    fail('draft_attachment_state_corrupt', 'Draft attachment state is corrupt.', 500);
  }
  const normalized = emptyIndex();
  let totalBytes = 0;
  for (const [attachmentId, raw] of entries) {
    try { validateDraftAttachmentId(attachmentId); } catch { fail('draft_attachment_state_corrupt', 'Draft attachment state is corrupt.', 500); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      fail('draft_attachment_state_corrupt', 'Draft attachment state is corrupt.', 500);
    }
    const size = Number(raw.size);
    const expiresAt = Number(raw.expires_at);
    if (
      raw.attachment_id !== attachmentId ||
      !Number.isSafeInteger(size) || size < 0 || size > MAX_CHAT_DRAFT_ATTACHMENT_BYTES ||
      !Number.isSafeInteger(expiresAt) || expiresAt < 0 ||
      typeof raw.scope_digest !== 'string' || !/^[a-f0-9]{64}$/u.test(raw.scope_digest) ||
      typeof raw.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(raw.sha256) ||
      typeof raw.created_at !== 'string'
    ) {
      fail('draft_attachment_state_corrupt', 'Draft attachment state is corrupt.', 500);
    }
    const record = {
      attachment_id: attachmentId,
      scope_digest: raw.scope_digest,
      name: safeFilename(raw.name),
      media_type: safeMediaType(raw.media_type),
      size,
      sha256: raw.sha256,
      created_at: raw.created_at,
      expires_at: expiresAt,
    };
    if (raw.reference_mode !== undefined) {
      const sourcePath = String(raw.source_path || '');
      const selectionAttachmentId = String(raw.selection_attachment_id || '');
      if (
        raw.reference_mode !== 'snapshot'
        || !path.isAbsolute(sourcePath)
        || !/^[0-9a-f-]{16,64}$/iu.test(selectionAttachmentId)
      ) {
        fail('draft_attachment_state_corrupt', 'Draft attachment state is corrupt.', 500);
      }
      record.reference_mode = 'snapshot';
      record.source_path = sourcePath;
      record.selection_attachment_id = selectionAttachmentId;
    }
    normalized.attachments[attachmentId] = record;
    totalBytes += size;
    if (totalBytes > MAX_CHAT_DRAFT_ATTACHMENT_STORE_BYTES) {
      fail('draft_attachment_state_corrupt', 'Draft attachment state is corrupt.', 500);
    }
  }
  return normalized;
}

export class ChatDraftAttachmentStore {
  constructor({ env = process.env, stateDir, root, now } = {}) {
    const stateRoot = path.resolve(
      stateDir || env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_WORKBENCH_STATE_DIR,
    );
    this.root = path.resolve(root || path.join(stateRoot, 'chat-draft-attachments'));
    this.blobRoot = path.join(this.root, 'blobs');
    this.indexPath = path.join(this.root, 'index.json');
    this.keyPath = path.join(this.root, 'device-key.json');
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this._snapshotLock = Promise.resolve();
    this._snapshotReservations = new Map();
    this._inFlightSnapshots = new Map();
    this._reservedSnapshotBytes = 0;
    this._sweepSnapshotStagingTemps();
  }

  _sweepSnapshotStagingTemps() {
    // Staging copies are only renamed into place after a complete, verified
    // capture. Anything a previous process left behind is unreachable from the
    // index and can be removed safely.
    try {
      if (!fs.existsSync(this.blobRoot)) return;
      for (const name of fs.readdirSync(this.blobRoot)) {
        if (!/^draft-att-[0-9a-f-]+\.bin\.tmp-/u.test(name)) continue;
        try { fs.rmSync(path.join(this.blobRoot, name), { force: true }); } catch { /* best effort */ }
      }
    } catch { /* best effort */ }
  }

  loadKey() {
    if (fs.existsSync(this.keyPath)) {
      try {
        const value = JSON.parse(fs.readFileSync(this.keyPath, 'utf8'));
        const key = Buffer.from(String(value.key_b64 || ''), 'base64');
        if (value.schema_version !== KEY_SCHEMA_VERSION || key.length !== KEY_BYTES) throw new Error('invalid key');
        return key;
      } catch {
        fail('draft_attachment_key_corrupt', 'Draft attachment encryption key is unreadable.', 500);
      }
    }
    const value = {
      schema_version: KEY_SCHEMA_VERSION,
      key_b64: crypto.randomBytes(KEY_BYTES).toString('base64'),
      created_at: this.now(),
    };
    atomicWrite(this.keyPath, `${JSON.stringify(value, null, 2)}\n`);
    return Buffer.from(value.key_b64, 'base64');
  }

  loadIndex(nowMs = Date.parse(this.now())) {
    if (!Number.isFinite(nowMs)) fail('draft_attachment_clock_invalid', 'Workbench draft clock is invalid.', 500);
    let raw = null;
    try {
      raw = fs.existsSync(this.indexPath) ? JSON.parse(fs.readFileSync(this.indexPath, 'utf8')) : null;
    } catch {
      fail('draft_attachment_state_unreadable', 'Draft attachment state is unreadable.', 500);
    }
    const index = normalizeIndex(raw);
    const expiredAttachmentIds = [];
    for (const [attachmentId, record] of Object.entries(index.attachments)) {
      if (record.expires_at <= nowMs) {
        delete index.attachments[attachmentId];
        expiredAttachmentIds.push(attachmentId);
      }
    }
    if (expiredAttachmentIds.length) {
      // Commit the authoritative index first. A failed index write must not
      // leave live records pointing at blobs that were already deleted.
      this.writeIndex(index);
      for (const attachmentId of expiredAttachmentIds) {
        try { fs.rmSync(this.blobPath(attachmentId), { force: true }); } catch { /* best effort */ }
      }
    }
    return index;
  }

  writeIndex(index) {
    atomicWrite(this.indexPath, `${JSON.stringify(index, null, 2)}\n`);
  }

  blobPath(attachmentId) {
    return path.join(this.blobRoot, `${validateDraftAttachmentId(attachmentId)}.bin`);
  }

  stageMany(scopeTokenValue, files) {
    const scopeToken = validateDraftScopeToken(scopeTokenValue);
    const ownerDigest = scopeDigest(scopeToken);
    if (!Array.isArray(files) || files.length < 1 || files.length > MAX_CHAT_DRAFT_ATTACHMENTS) {
      fail('draft_attachments_invalid', 'Draft attachment selection is invalid.');
    }
    const prepared = files.map((file) => {
      const buffer = Buffer.isBuffer(file?.buffer) ? file.buffer : Buffer.from(file?.buffer || []);
      const size = Number(file?.size ?? buffer.length);
      if (file?.buffer == null || size !== buffer.length) {
        fail('draft_attachment_bytes_invalid', 'Draft attachment bytes are missing or changed before upload.');
      }
      if (size > MAX_CHAT_DRAFT_ATTACHMENT_BYTES) {
        fail('draft_attachment_too_large', 'A draft attachment exceeds the Workbench limit.', 413);
      }
      return {
        name: safeFilename(file?.originalname || file?.name),
        media_type: safeMediaType(file?.mimetype || file?.type),
        size,
        buffer,
        sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
      };
    });
    const incomingBytes = prepared.reduce((total, item) => total + item.size, 0);
    if (incomingBytes > MAX_CHAT_DRAFT_TOTAL_ATTACHMENT_BYTES) {
      fail('draft_attachments_too_large', 'Draft attachments exceed the combined Workbench limit.', 413);
    }

    const nowIso = this.now();
    const nowMs = Date.parse(nowIso);
    const index = this.loadIndex(nowMs);
    // Uploads and fixed copies share one budget. Records still being copied by
    // an in-flight capture batch are reserved but not yet in the index, so they
    // must be counted here; otherwise both paths can commit and push the shared
    // index past its limits, which then reads back as corrupt.
    const committedRecords = Object.keys(index.attachments).length;
    if (committedRecords + this._reservedSnapshotRecordSlots() + prepared.length > MAX_ATTACHMENT_RECORDS) {
      fail('draft_attachment_store_full', 'Workbench temporary draft attachment storage is full.', 507);
    }
    const currentBytes = Object.values(index.attachments).reduce((total, item) => total + item.size, 0);
    if (currentBytes + this._reservedSnapshotBytes + incomingBytes > MAX_CHAT_DRAFT_ATTACHMENT_STORE_BYTES) {
      fail('draft_attachment_store_full', 'Workbench temporary draft attachment storage is full.', 507);
    }
    const key = this.loadKey();
    const created = [];
    try {
      for (const item of prepared) {
        const attachmentId = `draft-att-${crypto.randomUUID()}`;
        const record = {
          attachment_id: attachmentId,
          scope_digest: ownerDigest,
          name: item.name,
          media_type: item.media_type,
          size: item.size,
          sha256: item.sha256,
          created_at: nowIso,
          expires_at: nowMs + UNREFERENCED_EXPIRY_MS,
        };
        const nonce = crypto.randomBytes(NONCE_BYTES);
        const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
        cipher.setAAD(canonicalAad(record));
        const ciphertext = Buffer.concat([cipher.update(item.buffer), cipher.final()]);
        const encrypted = Buffer.concat([MAGIC, nonce, cipher.getAuthTag(), ciphertext]);
        atomicWrite(this.blobPath(attachmentId), encrypted);
        index.attachments[attachmentId] = record;
        created.push(record);
      }
      this.writeIndex(index);
      return created.map(projection);
    } catch (error) {
      for (const record of created) {
        delete index.attachments[record.attachment_id];
        try { fs.rmSync(this.blobPath(record.attachment_id), { force: true }); } catch { /* best effort */ }
      }
      throw error;
    }
  }

  // Capture immutable copies of locally selected files into the same private
  // store as ordinary uploads. Index reservations and commits use a short
  // per-store critical section; byte copying happens outside it. Each copy
  // opens the source once, verifies the identity of the opened handle against
  // the selection record, and streams from that verified handle so a path
  // replacement between validation and reading cannot substitute bytes.
  async stagePathSnapshots(scopeTokenValue, entries) {
    const scopeToken = validateDraftScopeToken(scopeTokenValue);
    const ownerDigest = scopeDigest(scopeToken);
    if (!Array.isArray(entries) || !entries.length || entries.length > MAX_CHAT_DRAFT_ATTACHMENTS) {
      fail('draft_attachments_invalid', 'Draft attachment selection is invalid.');
    }
    const prepared = entries.map((entry) => {
      const sourcePath = String(entry?.source_path || '');
      const size = Number(entry?.size);
      const expectedIdentity = entry?.expected_identity;
      const selectionAttachmentId = String(entry?.selection_attachment_id || '');
      if (!sourcePath || !path.isAbsolute(sourcePath) || !Number.isSafeInteger(size) || size < 0) {
        fail('draft_attachment_bytes_invalid', 'Draft attachment source is invalid.');
      }
      if (!expectedIdentity
          || typeof expectedIdentity.device !== 'string' || !/^\d{1,40}$/u.test(expectedIdentity.device)
          || typeof expectedIdentity.inode !== 'string' || !/^\d{1,40}$/u.test(expectedIdentity.inode)) {
        fail('draft_attachment_identity_unavailable', 'The selected source identity cannot be verified.', 503);
      }
      if (!/^[0-9a-f-]{16,64}$/iu.test(selectionAttachmentId)) {
        fail('draft_attachment_selection_invalid', 'The selected source grant is invalid.');
      }
      if (size > MAX_CHAT_DRAFT_ATTACHMENT_BYTES) {
        fail('draft_attachment_too_large', 'A draft attachment exceeds the Workbench limit.', 413);
      }
      return {
        sourcePath,
        size,
        expectedIdentity,
        selectionAttachmentId,
        name: safeFilename(entry?.name),
        media_type: safeMediaType(entry?.media_type),
      };
    });
    const incomingBytes = prepared.reduce((total, item) => total + item.size, 0);
    if (!Number.isSafeInteger(incomingBytes) || incomingBytes > MAX_CHAT_DRAFT_TOTAL_ATTACHMENT_BYTES) {
      fail('draft_attachments_too_large', 'Draft attachments exceed the combined Workbench limit.', 413);
    }
    const nowIso = this.now();
    const nowMs = Date.parse(nowIso);
    const key = this.loadKey();
    const reservationId = crypto.randomUUID();

    // Reserve index slots and capacity in one short critical section. The
    // same selection captured twice resolves to the same committed record
    // instead of copying the file again.
    const plan = await this._withSnapshotLock(async () => {
      const index = this.loadIndex(nowMs);
      const existing = new Map();
      for (const record of Object.values(index.attachments)) {
        if (record.reference_mode === 'snapshot' && record.selection_attachment_id
            && record.scope_digest === ownerDigest) {
          existing.set(record.selection_attachment_id, record);
        }
      }
      // Work out the whole batch first. Publishing in-flight promises or
      // capacity reservations entry by entry would strand the entries already
      // registered as soon as a later one is rejected, and a retry of the same
      // selection would then wait forever on a promise nobody settles.
      const planned = prepared.map((entry) => {
        const committed = existing.get(entry.selectionAttachmentId) || null;
        if (committed) return { kind: 'committed', entry, committed };
        const dedupeKey = `${ownerDigest}:${entry.selectionAttachmentId}`;
        const inflight = this._inFlightSnapshots.get(dedupeKey);
        if (inflight) return { kind: 'wait', entry, dedupeKey, inflight };
        return { kind: 'new', entry, dedupeKey };
      });
      const fresh = planned.filter((job) => job.kind === 'new');
      // Slots reserved by captures that are still copying are not in the index
      // yet, so they are counted explicitly; the same rule applies to uploads.
      const committedRecords = Object.keys(index.attachments).length;
      if (committedRecords + this._reservedSnapshotRecordSlots() + fresh.length > MAX_ATTACHMENT_RECORDS) {
        fail('draft_attachment_record_limit', 'Workbench draft attachment file count is full.', 507);
      }
      const currentBytes = Object.values(index.attachments)
        .reduce((total, record) => total + record.size, 0);
      const plannedBytes = fresh.reduce((total, job) => total + job.entry.size, 0);
      const requiredBytes = currentBytes + this._reservedSnapshotBytes + plannedBytes;
      if (!Number.isSafeInteger(requiredBytes)
          || requiredBytes > MAX_CHAT_DRAFT_ATTACHMENT_STORE_BYTES) {
        fail('draft_attachment_store_full', 'Workbench temporary draft attachment storage is full.', 507);
      }
      // Validation passed for every entry, so the batch may now be published.
      for (const job of fresh) {
        let resolveDedupe;
        let rejectDedupe;
        const inflightPromise = new Promise((resolve, reject) => {
          resolveDedupe = resolve;
          rejectDedupe = reject;
        });
        inflightPromise.catch(() => { /* surfaced to waiting requests */ });
        job.inflightPromise = inflightPromise;
        job.resolveDedupe = resolveDedupe;
        job.rejectDedupe = rejectDedupe;
        this._inFlightSnapshots.set(job.dedupeKey, inflightPromise);
        this._reservedSnapshotBytes += job.entry.size;
      }
      if (fresh.length) this._snapshotReservations.set(reservationId, fresh);
      return planned;
    });

    const created = [];
    // Settle an entry this call owns: waiting requests must learn about the
    // failure instead of hanging on, and the dedupe slot must be freed so the
    // same selection can be attempted again.
    const settleUnfinishedJob = (job, error) => {
      if (job.settled) return;
      job.settled = true;
      if (job.dedupeKey && this._inFlightSnapshots.get(job.dedupeKey) === job.inflightPromise) {
        this._inFlightSnapshots.delete(job.dedupeKey);
      }
      try { job.rejectDedupe?.(error); } catch { /* the waiter sees the same failure */ }
    };
    const settleCopiedJob = (job, record) => {
      job.settled = true;
      if (job.dedupeKey && this._inFlightSnapshots.get(job.dedupeKey) === job.inflightPromise) {
        this._inFlightSnapshots.delete(job.dedupeKey);
      }
      try { job.resolveDedupe?.(record); } catch { /* the waiter already gave up */ }
    };
    const copied = [];
    try {
      for (const job of plan) {
        if (job.kind === 'committed') {
          created.push({ record: job.committed, fresh: false });
          continue;
        }
        if (job.kind === 'wait') {
          const record = await job.inflight;
          created.push({ record, fresh: false });
          continue;
        }
        const record = await this._copySnapshotBlob({ ownerDigest, entry: job.entry, nowIso, nowMs, key });
        copied.push({ job, record });
        created.push({ record, fresh: true });
      }
      // Publish only after every copy in this batch succeeded. A record that
      // another request has already been handed (and may be reading) must never
      // be removed again, so nothing becomes visible before the batch is whole.
      if (copied.length) {
        await this._withSnapshotLock(async () => {
          const index = this.loadIndex(Date.parse(this.now()));
          const committedRecords = Object.keys(index.attachments).length;
          const currentBytes = Object.values(index.attachments)
            .reduce((total, record) => total + record.size, 0);
          const batchBytes = copied.reduce((total, item) => total + item.record.size, 0);
          // Uploads may have committed while this batch was copying, so the
          // shared budget is checked again immediately before publishing.
          if (committedRecords + copied.length > MAX_ATTACHMENT_RECORDS) {
            fail('draft_attachment_record_limit', 'Workbench draft attachment file count is full.', 507);
          }
          if (currentBytes + batchBytes > MAX_CHAT_DRAFT_ATTACHMENT_STORE_BYTES) {
            fail('draft_attachment_store_full', 'Workbench temporary draft attachment storage is full.', 507);
          }
          for (const { record } of copied) index.attachments[record.attachment_id] = record;
          this.writeIndex(index);
          for (const { job } of copied) this._releaseSnapshotReservation(reservationId, job.entry);
        });
        for (const { job, record } of copied) settleCopiedJob(job, record);
      }
    } catch (error) {
      for (const job of plan) {
        if (job.kind === 'new') settleUnfinishedJob(job, error);
      }
      // Free every reservation and drop copies that never became visible, so a
      // failed batch cannot strand capacity or leave orphaned blobs behind.
      await this._withSnapshotLock(async () => {
        const pending = this._snapshotReservations.get(reservationId) || [];
        for (const job of pending) this._reservedSnapshotBytes -= job.entry.size;
        this._snapshotReservations.delete(reservationId);
        for (const { record } of copied) {
          try { fs.rmSync(this.blobPath(record.attachment_id), { force: true }); } catch { /* best effort */ }
        }
      });
      throw error;
    }
    return created.map(({ record }) => ({
      ...projection(record),
      sha256: record.sha256,
      source_path: record.source_path,
    }));
  }

  // Serialize only the index/reservation state transitions. Byte copying and
  // file I/O never hold this critical section.
  _withSnapshotLock(fn) {
    const run = this._snapshotLock.then(fn, fn);
    this._snapshotLock = run.then(() => {}, () => {});
    return run;
  }

  // Record slots held by capture batches that are still copying. They are not
  // in the index yet, but they are already promised, so uploads must not spend
  // them a second time.
  _reservedSnapshotRecordSlots() {
    let slots = 0;
    for (const jobs of this._snapshotReservations.values()) slots += jobs.length;
    return slots;
  }

  _releaseSnapshotReservation(reservationId, entry) {
    const pending = this._snapshotReservations.get(reservationId);
    if (!pending) return;
    const next = pending.filter((job) => job.entry !== entry);
    if (next.length) this._snapshotReservations.set(reservationId, next);
    else this._snapshotReservations.delete(reservationId);
    this._reservedSnapshotBytes = Math.max(0, this._reservedSnapshotBytes - entry.size);
  }

  async _copySnapshotBlob({ ownerDigest, entry, nowIso, nowMs, key }) {
    const attachmentId = `draft-att-${crypto.randomUUID()}`;
    const record = {
      attachment_id: attachmentId,
      scope_digest: ownerDigest,
      name: entry.name,
      media_type: entry.media_type,
      size: entry.size,
      sha256: '',
      created_at: nowIso,
      expires_at: nowMs + UNREFERENCED_EXPIRY_MS,
      source_path: entry.sourcePath,
      reference_mode: 'snapshot',
      selection_attachment_id: entry.selectionAttachmentId,
    };
    const nonce = crypto.randomBytes(NONCE_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(canonicalAad(record));
    const hash = crypto.createHash('sha256');
    const blobPath = this.blobPath(attachmentId);
    fs.mkdirSync(path.dirname(blobPath), { recursive: true, mode: 0o700 });
    const temporary = `${blobPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
    let handle;
    let source;
    try {
      handle = await fs.promises.open(temporary, 'wx', 0o600);
      source = await fs.promises.open(entry.sourcePath, 'r');
      // Verify the opened handle itself, never the path, before any byte is
      // read. The selection's device/inode pair is bound at capture time.
      const sourceStat = await source.stat({ bigint: true });
      const device = typeof sourceStat.dev === 'bigint' ? sourceStat.dev.toString() : '';
      const inode = typeof sourceStat.ino === 'bigint' ? sourceStat.ino.toString() : '';
      // Compare the whole identity tuple, never device/inode alone: a
      // replacement recycles the freed inode number on ext4-class filesystems,
      // so the weaker pair can match a file that is not the selected object.
      const handleIdentity = {
        device,
        inode,
        size: typeof sourceStat.size === 'bigint' ? sourceStat.size.toString() : '',
        mtime_ns: typeof sourceStat.mtimeNs === 'bigint' ? sourceStat.mtimeNs.toString() : '',
        ctime_ns: typeof sourceStat.ctimeNs === 'bigint' ? sourceStat.ctimeNs.toString() : '',
      };
      const expected = entry.expectedIdentity;
      if (!identityMatches(handleIdentity, expected)) {
        throw new ChatDraftAttachmentStoreError('draft_attachment_source_replaced', 'The selected source file was replaced before capture.', 409);
      }
      if (Number(sourceStat.size) !== entry.size) {
        throw new ChatDraftAttachmentStoreError('draft_attachment_bytes_changed', 'The selected source changed during capture.', 409);
      }
      const contentOffset = MAGIC.length + NONCE_BYTES + TAG_BYTES;
      await handle.write(MAGIC);
      await handle.write(nonce);
      await handle.write(Buffer.alloc(TAG_BYTES), 0, TAG_BYTES, MAGIC.length + NONCE_BYTES);
      let bytesRead = 0;
      await new Promise((resolve, reject) => {
        const stream = source.createReadStream({ start: 0, autoClose: false, highWaterMark: 1024 * 1024 });
        let failed = false;
        let writeChain = Promise.resolve();
        stream.on('data', (chunk) => {
          if (failed) return;
          bytesRead += chunk.length;
          if (bytesRead > entry.size) {
            failed = true;
            stream.destroy();
            reject(new ChatDraftAttachmentStoreError('draft_attachment_bytes_changed', 'The selected source changed during capture.', 409));
            return;
          }
          hash.update(chunk);
          const ciphertext = cipher.update(chunk);
          const position = contentOffset + bytesRead - chunk.length;
          writeChain = writeChain.then(() => handle.write(ciphertext, 0, ciphertext.length, position));
        });
        stream.on('error', (error) => {
          if (!failed) { failed = true; reject(error); }
        });
        stream.on('end', () => {
          if (!failed) writeChain.then(() => resolve(), reject);
        });
      });
      if (bytesRead !== entry.size) {
        throw new ChatDraftAttachmentStoreError('draft_attachment_bytes_changed', 'The selected source changed during capture.', 409);
      }
      const tail = cipher.final();
      await handle.write(tail, 0, tail.length, contentOffset + bytesRead);
      const tag = cipher.getAuthTag();
      await handle.write(tag, 0, tag.length, MAGIC.length + NONCE_BYTES);
      record.sha256 = hash.digest('hex');
      await handle.sync();
      await handle.close();
      handle = undefined;
      fs.renameSync(temporary, blobPath);
      try { fs.chmodSync(blobPath, 0o600); } catch { /* best effort */ }
      return record;
    } finally {
      if (source !== undefined) await source.close().catch(() => {});
      if (handle !== undefined) await handle.close().catch(() => {});
      try { fs.rmSync(temporary, { force: true }); } catch { /* best effort */ }
    }
  }

  describe(scopeTokenValue, attachmentIdsValue, { touch = false } = {}) {
    const scopeToken = validateDraftScopeToken(scopeTokenValue);
    const ownerDigest = scopeDigest(scopeToken);
    const attachmentIds = validateDraftAttachmentIds(attachmentIdsValue);
    if (!attachmentIds.length) return [];
    const nowIso = this.now();
    const nowMs = Date.parse(nowIso);
    const index = this.loadIndex(nowMs);
    const records = attachmentIds.map((attachmentId) => {
      const record = index.attachments[attachmentId];
      if (!record || record.scope_digest !== ownerDigest || !fs.existsSync(this.blobPath(attachmentId))) {
        fail('draft_attachment_unavailable', 'A synchronized draft attachment is no longer available.', 409);
      }
      return record;
    });
    const totalBytes = records.reduce((total, record) => total + record.size, 0);
    if (totalBytes > MAX_CHAT_DRAFT_TOTAL_ATTACHMENT_BYTES) {
      fail('draft_attachments_too_large', 'Draft attachments exceed the combined Workbench limit.', 413);
    }
    if (touch) {
      const expiresAt = nowMs + DEFAULT_DRAFT_EXPIRY_DAYS * 24 * 60 * 60 * 1000;
      for (const record of records) record.expires_at = expiresAt;
      this.writeIndex(index);
    }
    return records.map(projection);
  }

  release(scopeTokenValue, attachmentIdsValue) {
    const scopeToken = validateDraftScopeToken(scopeTokenValue);
    const ownerDigest = scopeDigest(scopeToken);
    const attachmentIds = validateDraftAttachmentIds(attachmentIdsValue);
    if (!attachmentIds.length) return;
    const nowMs = Date.parse(this.now());
    const index = this.loadIndex(nowMs);
    const expiresAt = nowMs + UNREFERENCED_EXPIRY_MS;
    let changed = false;
    for (const attachmentId of attachmentIds) {
      const record = index.attachments[attachmentId];
      if (!record || record.scope_digest !== ownerDigest) continue;
      record.expires_at = Math.min(record.expires_at, expiresAt);
      changed = true;
    }
    if (changed) this.writeIndex(index);
  }

  read(scopeTokenValue, attachmentIdValue) {
    const scopeToken = validateDraftScopeToken(scopeTokenValue);
    const ownerDigest = scopeDigest(scopeToken);
    const attachmentId = validateDraftAttachmentId(attachmentIdValue);
    const index = this.loadIndex();
    const record = index.attachments[attachmentId];
    if (!record || record.scope_digest !== ownerDigest) {
      fail('draft_attachment_unavailable', 'A synchronized draft attachment is no longer available.', 404);
    }
    let encrypted;
    try { encrypted = fs.readFileSync(this.blobPath(attachmentId)); } catch { fail('draft_attachment_unavailable', 'A synchronized draft attachment is no longer available.', 404); }
    if (encrypted.length < MAGIC.length + NONCE_BYTES + TAG_BYTES || !encrypted.subarray(0, MAGIC.length).equals(MAGIC)) {
      fail('draft_attachment_corrupt', 'A synchronized draft attachment is corrupt.', 500);
    }
    const nonceStart = MAGIC.length;
    const tagStart = nonceStart + NONCE_BYTES;
    const ciphertextStart = tagStart + TAG_BYTES;
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.loadKey(), encrypted.subarray(nonceStart, tagStart));
    decipher.setAAD(canonicalAad(record));
    decipher.setAuthTag(encrypted.subarray(tagStart, ciphertextStart));
    let buffer;
    try {
      buffer = Buffer.concat([decipher.update(encrypted.subarray(ciphertextStart)), decipher.final()]);
    } catch {
      fail('draft_attachment_corrupt', 'A synchronized draft attachment is corrupt.', 500);
    }
    const digest = crypto.createHash('sha256').update(buffer).digest('hex');
    if (buffer.length !== record.size || digest !== record.sha256) {
      fail('draft_attachment_corrupt', 'A synchronized draft attachment is corrupt.', 500);
    }
    return { attachment: projection(record), buffer };
  }

  resolveFiles(scopeToken, attachmentIds) {
    validateDraftAttachmentIds(attachmentIds);
    return attachmentIds.map((attachmentId) => {
      const { attachment, buffer } = this.read(scopeToken, attachmentId);
      return {
        originalname: attachment.name,
        mimetype: attachment.media_type,
        size: attachment.size,
        buffer,
      };
    });
  }
}
