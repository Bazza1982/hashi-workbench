import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { OfficePackageError, OFFICE_IMPORT_LIMITS } from './office_package_inspector.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');
const STAGING_ID = /^stage_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const SOURCE_ID = /^source:sha256:([a-f0-9]{64})$/u;
const DIGEST = /^[a-f0-9]{64}$/u;

function writeAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporary = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  let handle;
  try {
    handle = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(handle, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(temporary, filePath);
    try { fs.chmodSync(filePath, 0o600); } catch {}
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
    try { fs.rmSync(temporary, { force: true }); } catch {}
  }
}

function writeBytesAtomic(filePath, bytes) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporary = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  let handle;
  try {
    handle = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(handle, bytes);
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(temporary, filePath);
    try { fs.chmodSync(filePath, 0o600); } catch {}
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
    try { fs.rmSync(temporary, { force: true }); } catch {}
  }
}

function digestBytes(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function displayName(value) {
  const normalized = path.basename(String(value || 'workbook.xlsx').replaceAll('\\', '/'))
    .replace(/[\u0000-\u001f\u007f]/gu, '')
    .trim()
    .slice(0, 240);
  return normalized || 'workbook.xlsx';
}

function readJson(filePath, code = 'office_import_stage_corrupt') {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    throw new OfficePackageError(code, 'Office import state could not be read.', 500);
  }
}

function validateStageId(value) {
  const id = String(value || '');
  if (!STAGING_ID.test(id)) throw new OfficePackageError('office_import_stage_invalid', 'Office import staging ID is invalid.', 400);
  return id;
}

function sourceDigest(value) {
  const match = SOURCE_ID.exec(String(value || ''));
  if (!match) throw new OfficePackageError('office_source_id_invalid', 'Office source ID is invalid.', 400);
  return match[1];
}

export class OfficeSourceStore {
  constructor({
    stateDir = process.env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR,
    now = () => Date.now(),
    stagingTtlMs = 24 * 60 * 60 * 1_000,
    diskBudgetBytes = 2 * 1024 * 1024 * 1024,
  } = {}) {
    this.root = path.resolve(stateDir, 'office-sources');
    this.stagingRoot = path.join(this.root, 'staging');
    this.blobRoot = path.join(this.root, 'blobs');
    this.indexPath = path.join(this.root, 'references.json');
    this.now = now;
    this.stagingTtlMs = stagingTtlMs;
    this.diskBudgetBytes = diskBudgetBytes;
  }

  stagePaths(stagingId) {
    const safeId = validateStageId(stagingId);
    const directory = path.join(this.stagingRoot, safeId);
    return {
      directory,
      source: path.join(directory, 'source.bin'),
      candidate: path.join(directory, 'candidate.json'),
      metadata: path.join(directory, 'metadata.json'),
    };
  }

  blobPath(digest) {
    if (!DIGEST.test(String(digest))) throw new OfficePackageError('office_source_id_invalid', 'Office source digest is invalid.', 400);
    return path.join(this.blobRoot, digest.slice(0, 2), `${digest}.bin`);
  }

  readIndex() {
    if (!fs.existsSync(this.indexPath)) return { schema_version: 1, sources: {} };
    const index = readJson(this.indexPath, 'office_source_index_corrupt');
    if (index?.schema_version !== 1 || !index.sources || typeof index.sources !== 'object' || Array.isArray(index.sources)) {
      throw new OfficePackageError('office_source_index_corrupt', 'Office source reference index is invalid.', 500);
    }
    return index;
  }

  writeIndex(index) {
    writeAtomic(this.indexPath, index);
  }

  usedBlobBytes() {
    if (!fs.existsSync(this.blobRoot)) return 0;
    let total = 0;
    for (const prefix of fs.readdirSync(this.blobRoot, { withFileTypes: true })) {
      if (!prefix.isDirectory() || !/^[a-f0-9]{2}$/u.test(prefix.name)) continue;
      for (const entry of fs.readdirSync(path.join(this.blobRoot, prefix.name), { withFileTypes: true })) {
        if (entry.isFile() && /^[a-f0-9]{64}\.bin$/u.test(entry.name)) total += fs.statSync(path.join(this.blobRoot, prefix.name, entry.name)).size;
      }
    }
    return total;
  }

  stage({ bytes: input, filename, mediaType, candidate, inspection }) {
    const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
    if (bytes.length < 1 || bytes.length > OFFICE_IMPORT_LIMITS.uploadBytes) throw new OfficePackageError('office_import_size_invalid', 'Office source size is outside the supported limit.', 413);
    const digest = digestBytes(bytes);
    if (digest !== inspection?.sha256) throw new OfficePackageError('office_import_digest_mismatch', 'Office source digest changed during preview.', 500);
    const stagingId = `stage_${crypto.randomUUID().toLowerCase()}`;
    const paths = this.stagePaths(stagingId);
    fs.mkdirSync(this.stagingRoot, { recursive: true, mode: 0o700 });
    fs.mkdirSync(paths.directory, { recursive: false, mode: 0o700 });
    try {
      fs.chmodSync(paths.directory, 0o700);
      writeBytesAtomic(paths.source, bytes);
      writeAtomic(paths.candidate, candidate);
      const createdAtMs = this.now();
      writeAtomic(paths.metadata, {
        schema_version: 1,
        staging_id: stagingId,
        sha256: digest,
        media_type: String(mediaType || inspection.mediaType).slice(0, 160),
        size_bytes: bytes.length,
        display_name: displayName(filename),
        created_at: new Date(createdAtMs).toISOString(),
        expires_at: new Date(createdAtMs + this.stagingTtlMs).toISOString(),
      });
      return this.readStage(stagingId);
    } catch (error) {
      try { fs.rmSync(paths.directory, { recursive: true, force: true }); } catch {}
      throw error;
    }
  }

  readStage(stagingId, { allowExpired = false } = {}) {
    const paths = this.stagePaths(stagingId);
    if (!fs.existsSync(paths.metadata) || !fs.existsSync(paths.source) || !fs.existsSync(paths.candidate)) {
      throw new OfficePackageError('office_import_stage_not_found', 'Office import preview was not found.', 404);
    }
    const metadata = readJson(paths.metadata);
    if (metadata.staging_id !== stagingId || !DIGEST.test(metadata.sha256) || !Number.isSafeInteger(metadata.size_bytes)) {
      throw new OfficePackageError('office_import_stage_corrupt', 'Office import preview metadata is invalid.', 500);
    }
    if (!allowExpired && Date.parse(metadata.expires_at) <= this.now()) {
      this.cancel(stagingId);
      throw new OfficePackageError('office_import_stage_expired', 'Office import preview has expired.', 410);
    }
    const bytes = fs.readFileSync(paths.source);
    if (bytes.length !== metadata.size_bytes || digestBytes(bytes) !== metadata.sha256) {
      throw new OfficePackageError('office_import_stage_tampered', 'Office import staged bytes failed integrity verification.', 409);
    }
    const candidate = readJson(paths.candidate);
    return { ...metadata, bytes, candidate };
  }

  cancel(stagingId) {
    const paths = this.stagePaths(stagingId);
    const existed = fs.existsSync(paths.directory);
    if (existed) fs.rmSync(paths.directory, { recursive: true, force: true });
    return { staging_id: stagingId, removed: existed };
  }

  promote(stagingId) {
    const stage = this.readStage(stagingId);
    const blobPath = this.blobPath(stage.sha256);
    let created = false;
    if (fs.existsSync(blobPath)) {
      const existing = fs.readFileSync(blobPath);
      if (existing.length !== stage.size_bytes || digestBytes(existing) !== stage.sha256) throw new OfficePackageError('office_source_tampered', 'Stored Office source failed integrity verification.', 409);
    } else {
      if (this.usedBlobBytes() + stage.size_bytes > this.diskBudgetBytes) throw new OfficePackageError('office_source_disk_budget_exceeded', 'Office source storage budget is full.', 507);
      writeBytesAtomic(blobPath, stage.bytes);
      created = true;
    }
    return {
      created,
      stage,
      source: {
        source_id: `source:sha256:${stage.sha256}`,
        sha256: `sha256:${stage.sha256}`,
        media_type: stage.media_type,
        size_bytes: stage.size_bytes,
        display_name: stage.display_name,
        created_at: stage.created_at,
        role: 'original',
      },
    };
  }

  addReference(source, artefactId) {
    const digest = sourceDigest(source.source_id);
    if (source.sha256 !== `sha256:${digest}` || !Number.isSafeInteger(source.size_bytes) || source.size_bytes < 1) {
      throw new OfficePackageError('office_source_metadata_invalid', 'Office source metadata is inconsistent.', 409);
    }
    const blobPath = this.blobPath(digest);
    if (!fs.existsSync(blobPath)) throw new OfficePackageError('office_source_not_found', 'Office source blob does not exist.', 409);
    const bytes = fs.readFileSync(blobPath);
    if (bytes.length !== source.size_bytes || digestBytes(bytes) !== digest) {
      throw new OfficePackageError('office_source_tampered', 'Stored Office source failed integrity verification.', 409);
    }
    const index = this.readIndex();
    const current = index.sources[digest] || { metadata: source, artefact_ids: [] };
    const artefactIds = new Set(Array.isArray(current.artefact_ids) ? current.artefact_ids : []);
    artefactIds.add(String(artefactId));
    index.sources[digest] = { metadata: source, artefact_ids: [...artefactIds].sort() };
    this.writeIndex(index);
  }

  removeReference(sourceId, artefactId, { purge = false } = {}) {
    const digest = sourceDigest(sourceId);
    const index = this.readIndex();
    const current = index.sources[digest];
    if (!current) return { removed: false, purged: false };
    const artefactIds = new Set(Array.isArray(current.artefact_ids) ? current.artefact_ids : []);
    artefactIds.delete(String(artefactId));
    if (artefactIds.size > 0 || !purge) index.sources[digest] = { ...current, artefact_ids: [...artefactIds].sort() };
    else delete index.sources[digest];
    this.writeIndex(index);
    if (artefactIds.size === 0 && purge) {
      fs.rmSync(this.blobPath(digest), { force: true });
      return { removed: true, purged: true };
    }
    return { removed: true, purged: false };
  }

  purgeUnreferenced(sourceId) {
    const digest = sourceDigest(sourceId);
    const index = this.readIndex();
    const current = index.sources[digest];
    const artefactIds = Array.isArray(current?.artefact_ids) ? current.artefact_ids : [];
    if (artefactIds.length > 0) {
      throw new OfficePackageError('office_source_still_referenced', 'Referenced Office source cannot be permanently purged.', 409, {
        reference_count: artefactIds.length,
      });
    }
    if (current) {
      delete index.sources[digest];
      this.writeIndex(index);
    }
    const filePath = this.blobPath(digest);
    const existed = fs.existsSync(filePath);
    if (existed) fs.rmSync(filePath, { force: true });
    return { source_id: sourceId, purged: existed };
  }

  read(sourceId) {
    const digest = sourceDigest(sourceId);
    const filePath = this.blobPath(digest);
    if (!fs.existsSync(filePath)) throw new OfficePackageError('office_source_not_found', 'Office source was not found.', 404);
    const bytes = fs.readFileSync(filePath);
    if (digestBytes(bytes) !== digest) throw new OfficePackageError('office_source_tampered', 'Stored Office source failed integrity verification.', 409);
    const metadata = this.readIndex().sources[digest]?.metadata;
    if (!metadata) throw new OfficePackageError('office_source_reference_missing', 'Office source reference metadata is missing.', 409);
    return { metadata, bytes };
  }

  rollbackPromotion(sourceId) {
    const digest = sourceDigest(sourceId);
    const index = this.readIndex();
    const references = index.sources[digest]?.artefact_ids || [];
    if (references.length === 0) fs.rmSync(this.blobPath(digest), { force: true });
  }

  cleanupStaging() {
    if (!fs.existsSync(this.stagingRoot)) return { removed: 0 };
    let removed = 0;
    for (const entry of fs.readdirSync(this.stagingRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !STAGING_ID.test(entry.name)) continue;
      try {
        const stage = this.readStage(entry.name, { allowExpired: true });
        if (Date.parse(stage.expires_at) <= this.now()) {
          this.cancel(entry.name);
          removed += 1;
        }
      } catch {
        this.cancel(entry.name);
        removed += 1;
      }
    }
    return { removed };
  }
}
