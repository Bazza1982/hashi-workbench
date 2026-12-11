import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PREVIEW_JOB_SCHEMA_VERSION = 1;
export const PREVIEW_SOURCE_LIMITS = Object.freeze({
  imageBytes: 64 * 1024 * 1024,
});

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');
const JOB_ID = /^pvw_[a-f0-9]{32}$/u;
const ARTEFACT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/u;
const MEDIA_TYPE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,79}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,79}$/u;
const JOB_STATUS = new Set([
  'queued',
  'running',
  'completed',
  'failed',
  'superseded',
]);

export class PreviewJobStoreError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'PreviewJobStoreError';
    this.code = code;
    this.status = status;
  }
}

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function validateJobId(value) {
  const output = String(value || '');
  if (!JOB_ID.test(output)) {
    throw new PreviewJobStoreError('preview_job_invalid', 'Preview job identity is invalid.');
  }
  return output;
}

function validateArtefactId(value) {
  const output = String(value || '');
  if (!ARTEFACT_ID.test(output)) {
    throw new PreviewJobStoreError('preview_job_invalid', 'Preview job artefact identity is invalid.');
  }
  return output;
}

function privateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new PreviewJobStoreError(
      'preview_job_corrupt',
      'Preview job directory is invalid.',
      500,
    );
  }
  try {
    fs.chmodSync(directory, 0o700);
  } catch (_error) {
    // Windows ACL ownership is inherited from the private Workbench state root.
  }
}

function writeAtomic(filePath, value) {
  privateDirectory(path.dirname(filePath));
  const temporary = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  let handle;
  try {
    handle = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(handle, value);
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(temporary, filePath);
    try {
      fs.chmodSync(filePath, 0o600);
    } catch (_error) {
      // Windows ACL ownership is inherited from the private Workbench state root.
    }
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
    fs.rmSync(temporary, { force: true });
  }
}

function assertRegularFile(filePath, {
  missingCode = 'preview_job_unavailable',
  maximumBytes = PREVIEW_SOURCE_LIMITS.imageBytes,
} = {}) {
  let stat;
  try {
    const linkStat = fs.lstatSync(filePath);
    if (linkStat.isSymbolicLink()) throw new Error('symbolic link');
    stat = fs.statSync(filePath);
  } catch {
    throw new PreviewJobStoreError(missingCode, 'Preview job data is unavailable.', 404);
  }
  if (!stat.isFile() || stat.size < 1 || stat.size > maximumBytes) {
    throw new PreviewJobStoreError(
      'preview_job_corrupt',
      'Preview job data is invalid.',
      500,
    );
  }
  return stat;
}

function normalizeRecord(value) {
  const valid = value
    && typeof value === 'object'
    && !Array.isArray(value)
    && value.schema_version === PREVIEW_JOB_SCHEMA_VERSION
    && JOB_ID.test(String(value.job_id || ''))
    && ARTEFACT_ID.test(String(value.artefact_id || ''))
    && value.kind === 'image'
    && MEDIA_TYPE.test(String(value.media_type || ''))
    && JOB_STATUS.has(value.status)
    && /^[a-f0-9]{64}$/u.test(String(value.source_sha256 || ''))
    && Number.isSafeInteger(value.source_bytes)
    && value.source_bytes > 0
    && value.source_bytes <= PREVIEW_SOURCE_LIMITS.imageBytes
    && Number.isSafeInteger(value.target_revision)
    && value.target_revision >= 0
    && typeof value.created_at === 'string'
    && typeof value.updated_at === 'string';
  if (!valid) {
    throw new PreviewJobStoreError(
      'preview_job_corrupt',
      'Preview job record is invalid.',
      500,
    );
  }
  return {
    schema_version: PREVIEW_JOB_SCHEMA_VERSION,
    job_id: value.job_id,
    artefact_id: value.artefact_id,
    kind: value.kind,
    media_type: value.media_type,
    status: value.status,
    source_sha256: value.source_sha256,
    source_bytes: value.source_bytes,
    target_revision: value.target_revision,
    created_at: value.created_at,
    updated_at: value.updated_at,
    ...(typeof value.started_at === 'string' ? { started_at: value.started_at } : {}),
    ...(typeof value.completed_at === 'string' ? { completed_at: value.completed_at } : {}),
    ...(typeof value.asset_ref === 'string' ? { asset_ref: value.asset_ref } : {}),
    ...(typeof value.error_code === 'string' ? { error_code: value.error_code } : {}),
    ...(Number.isSafeInteger(value.result_revision)
      ? { result_revision: value.result_revision }
      : {}),
  };
}

/**
 * Private durable queue state for Workbench preview generation.
 *
 * Original bytes are staged only long enough to generate the derivative. The
 * latest pointer prevents a late result from replacing a newer upload, and
 * queued/running jobs can be recovered after an ordinary Workbench restart.
 */
export class PreviewJobStore {
  constructor({
    stateDir = process.env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR,
    now,
  } = {}) {
    this.root = path.resolve(stateDir, 'preview_jobs');
    this.latestRoot = path.join(this.root, 'latest');
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
  }

  paths(jobId) {
    const safeId = validateJobId(jobId);
    const directory = path.join(this.root, `job~${safeId}`);
    return {
      directory,
      record: path.join(directory, 'job.json'),
      source: path.join(directory, 'source.bin'),
    };
  }

  latestPath(artefactId) {
    const safeId = validateArtefactId(artefactId);
    return path.join(this.latestRoot, `artefact~${digest(safeId)}.json`);
  }

  create({
    artefactId,
    bytes,
    kind,
    mediaType,
    targetRevision,
  }) {
    const safeArtefactId = validateArtefactId(artefactId);
    if (kind !== 'image' || !MEDIA_TYPE.test(String(mediaType || ''))) {
      throw new PreviewJobStoreError('preview_job_invalid', 'Preview job media is invalid.');
    }
    if (
      !Buffer.isBuffer(bytes)
      || bytes.length < 1
      || bytes.length > PREVIEW_SOURCE_LIMITS.imageBytes
    ) {
      throw new PreviewJobStoreError(
        'preview_source_limit_exceeded',
        'Preview source is outside the supported size.',
        413,
      );
    }
    const revision = Number(targetRevision);
    if (!Number.isSafeInteger(revision) || revision < 0) {
      throw new PreviewJobStoreError('preview_job_invalid', 'Preview job revision is invalid.');
    }

    const jobId = `pvw_${crypto.randomUUID().replaceAll('-', '')}`;
    const paths = this.paths(jobId);
    privateDirectory(paths.directory);
    const timestamp = this.now();
    const record = normalizeRecord({
      schema_version: PREVIEW_JOB_SCHEMA_VERSION,
      job_id: jobId,
      artefact_id: safeArtefactId,
      kind,
      media_type: String(mediaType),
      status: 'queued',
      source_sha256: digest(bytes),
      source_bytes: bytes.length,
      target_revision: revision,
      created_at: timestamp,
      updated_at: timestamp,
    });
    try {
      writeAtomic(paths.source, bytes);
      writeAtomic(paths.record, `${JSON.stringify(record, null, 2)}\n`);
      writeAtomic(
        this.latestPath(safeArtefactId),
        `${JSON.stringify({
          schema_version: PREVIEW_JOB_SCHEMA_VERSION,
          artefact_id: safeArtefactId,
          job_id: jobId,
          updated_at: timestamp,
        }, null, 2)}\n`,
      );
    } catch (error) {
      fs.rmSync(paths.directory, { recursive: true, force: true });
      throw error;
    }
    return record;
  }

  read(jobId) {
    const paths = this.paths(jobId);
    assertRegularFile(paths.record, { maximumBytes: 16 * 1024 });
    try {
      return normalizeRecord(JSON.parse(fs.readFileSync(paths.record, 'utf8')));
    } catch (error) {
      if (error instanceof PreviewJobStoreError) throw error;
      throw new PreviewJobStoreError(
        'preview_job_corrupt',
        'Preview job record is invalid.',
        500,
      );
    }
  }

  source(jobId) {
    const job = this.read(jobId);
    const paths = this.paths(jobId);
    const stat = assertRegularFile(paths.source);
    if (stat.size !== job.source_bytes) {
      throw new PreviewJobStoreError(
        'preview_job_corrupt',
        'Preview job source is invalid.',
        500,
      );
    }
    const bytes = fs.readFileSync(paths.source);
    if (digest(bytes) !== job.source_sha256) {
      throw new PreviewJobStoreError(
        'preview_job_corrupt',
        'Preview job source integrity check failed.',
        500,
      );
    }
    return { bytes, filePath: paths.source };
  }

  update(jobId, patch = {}) {
    const current = this.read(jobId);
    const next = normalizeRecord({
      ...current,
      ...patch,
      schema_version: PREVIEW_JOB_SCHEMA_VERSION,
      job_id: current.job_id,
      artefact_id: current.artefact_id,
      kind: current.kind,
      media_type: current.media_type,
      source_sha256: current.source_sha256,
      source_bytes: current.source_bytes,
      target_revision: current.target_revision,
      created_at: current.created_at,
      updated_at: this.now(),
    });
    writeAtomic(
      this.paths(jobId).record,
      `${JSON.stringify(next, null, 2)}\n`,
    );
    return next;
  }

  latestJobId(artefactId) {
    const pointerPath = this.latestPath(artefactId);
    if (!fs.existsSync(pointerPath)) return null;
    try {
      assertRegularFile(pointerPath, { maximumBytes: 8 * 1024 });
      const pointer = JSON.parse(fs.readFileSync(pointerPath, 'utf8'));
      if (
        pointer?.schema_version !== PREVIEW_JOB_SCHEMA_VERSION
        || pointer.artefact_id !== artefactId
        || !JOB_ID.test(String(pointer.job_id || ''))
      ) {
        throw new Error('invalid pointer');
      }
      return pointer.job_id;
    } catch (error) {
      if (error instanceof PreviewJobStoreError) throw error;
      throw new PreviewJobStoreError(
        'preview_job_corrupt',
        'Preview job latest pointer is invalid.',
        500,
      );
    }
  }

  isLatest(job) {
    return this.latestJobId(job.artefact_id) === job.job_id;
  }

  recoverable({ onCorrupt } = {}) {
    if (!fs.existsSync(this.root)) return [];
    const jobs = [];
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('job~')) continue;
      try {
        const job = this.read(entry.name.slice(4));
        // Recover every non-terminal job, including work superseded immediately
        // before a crash. PreviewService rechecks latest-job ownership before
        // decoding, marks stale work superseded, and removes its staged source.
        if (['queued', 'running'].includes(job.status)) jobs.push(job);
      } catch (error) {
        onCorrupt?.({
          job_directory: entry.name.slice(0, 80),
          error_code: String(error?.code || 'preview_job_corrupt').slice(0, 80),
          exception_type: String(error?.name || 'Error').slice(0, 80),
        });
      }
    }
    return jobs.sort((left, right) => left.created_at.localeCompare(right.created_at));
  }

  prune({
    maximumTerminalJobs = 512,
    onError,
    retentionMs = 7 * 24 * 60 * 60 * 1000,
  } = {}) {
    if (!fs.existsSync(this.root)) return { removed: 0, retained: 0 };
    privateDirectory(this.root);
    const now = Date.now();
    const terminal = [];
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('job~')) continue;
      try {
        const job = this.read(entry.name.slice(4));
        if (!['completed', 'failed', 'superseded'].includes(job.status)) continue;
        // A crash can land after the terminal record is durable but before the
        // staged source unlink. Startup pruning closes that privacy boundary.
        this.removeSource(job.job_id);
        terminal.push({
          job,
          updatedAt: Date.parse(job.completed_at || job.updated_at),
        });
      } catch (error) {
        onError?.({
          job_directory: entry.name.slice(0, 80),
          error_code: String(error?.code || 'preview_job_corrupt').slice(0, 80),
          exception_type: String(error?.name || 'Error').slice(0, 80),
        });
      }
    }
    terminal.sort((left, right) => left.updatedAt - right.updatedAt);
    let retained = terminal.length;
    let removed = 0;
    for (const item of terminal) {
      const expired = Number.isFinite(item.updatedAt)
        && now - item.updatedAt >= retentionMs;
      if (!expired && retained <= maximumTerminalJobs) continue;
      try {
        this.discard(item.job.job_id);
        retained -= 1;
        removed += 1;
      } catch (error) {
        onError?.({
          job_id: item.job.job_id,
          error_code: String(error?.code || 'preview_job_cleanup_failed').slice(0, 80),
          exception_type: String(error?.name || 'Error').slice(0, 80),
        });
      }
    }
    return { removed, retained };
  }

  removeSource(jobId) {
    fs.rmSync(this.paths(jobId).source, { force: true });
  }

  discard(jobId) {
    let job;
    try {
      job = this.read(jobId);
    } catch {
      fs.rmSync(this.paths(jobId).directory, { recursive: true, force: true });
      return;
    }
    if (this.isLatest(job)) fs.rmSync(this.latestPath(job.artefact_id), { force: true });
    fs.rmSync(this.paths(jobId).directory, { recursive: true, force: true });
  }
}
