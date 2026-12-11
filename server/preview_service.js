import {
  ArtefactStoreError,
  artefactPreviewDescriptor,
} from './artefact_store.js';
import {
  PreviewAssetStoreError,
  isPreviewAssetReference,
} from './preview_asset_store.js';
import {
  PreviewImageGeneratorError,
  generateImagePreview,
  imageGeneratorCapabilities,
} from './preview_image_generator.js';
import {
  PREVIEW_SOURCE_LIMITS,
  PreviewJobStoreError,
} from './preview_job_store.js';

const IMAGE_MEDIA_TYPES = new Set(imageGeneratorCapabilities().source_media_types);

export class PreviewServiceError extends Error {
  constructor(code, message, status = 400, retryable = false) {
    super(message);
    this.name = 'PreviewServiceError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

function contentType(value) {
  return String(value || '').split(';', 1)[0].trim().toLowerCase();
}

function sameImageMediaType(declared, detected) {
  const heifFamily = new Set(['image/heic', 'image/heif']);
  if (heifFamily.has(declared) && heifFamily.has(detected)) return true;
  return declared === detected;
}

function expectedRevision(value) {
  const revision = Number(value);
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new PreviewServiceError(
      'artefact_revision_required',
      'A valid expected artefact revision is required.',
      428,
    );
  }
  return revision;
}

function pendingPreview(record, mediaType) {
  const current = artefactPreviewDescriptor(record);
  const {
    error_code: _errorCode,
    height: _height,
    poster_ref: _posterRef,
    revision: _revision,
    thumbnail_ref: _thumbnailRef,
    width: _width,
    ...base
  } = current || {};
  return {
    ...base,
    schema_version: 1,
    kind: 'image',
    status: 'pending',
    title: record.title,
    media_type: mediaType,
  };
}

function terminalPreview(record, job, {
  asset,
  errorCode,
}) {
  const current = artefactPreviewDescriptor(record);
  const {
    error_code: _priorErrorCode,
    height: _priorHeight,
    poster_ref: _priorPosterRef,
    revision: _revision,
    thumbnail_ref: _priorThumbnailRef,
    width: _priorWidth,
    ...base
  } = current || {};
  if (asset) {
    return {
      ...base,
      schema_version: 1,
      kind: job.kind,
      status: 'ready',
      title: record.title,
      media_type: job.media_type,
      thumbnail_ref: asset.reference,
      width: asset.manifest.width,
      height: asset.manifest.height,
    };
  }
  return {
    ...base,
    schema_version: 1,
    kind: job.kind,
    status: 'failed',
    title: record.title,
    media_type: job.media_type,
    error_code: errorCode,
  };
}

function serviceError(error) {
  if (error instanceof PreviewServiceError) return error;
  if (
    error instanceof PreviewJobStoreError
    || error instanceof PreviewAssetStoreError
  ) {
    return new PreviewServiceError(
      error.code,
      error.message,
      error.status,
      false,
    );
  }
  if (error instanceof PreviewImageGeneratorError) {
    return new PreviewServiceError(
      error.code,
      error.message,
      error.code === 'preview_generation_timeout'
        ? 504
        : error.code === 'preview_image_processor_unavailable'
          ? 503
          : 422,
      error.retryable,
    );
  }
  return new PreviewServiceError(
    'preview_generation_failed',
    'Preview generation failed.',
    500,
    false,
  );
}

/**
 * Workbench-owned asynchronous preview application service.
 *
 * The service is the only owner that moves a generated preview through
 * queued -> running -> ready/failed. It keeps generation content-free in logs,
 * prevents stale jobs from publishing, and never exposes staged source bytes.
 */
export class PreviewService {
  constructor({
    artefactStore,
    assetStore,
    debugLog,
    generateImage = generateImagePreview,
    jobStore,
  }) {
    if (!artefactStore || !assetStore || !jobStore || typeof generateImage !== 'function') {
      throw new Error('preview_service_configuration_invalid');
    }
    this.artefactStore = artefactStore;
    this.assetStore = assetStore;
    this.debugLog = debugLog;
    this.generateImage = generateImage;
    this.jobStore = jobStore;
    this.accepting = true;
    this.active = 0;
    this.queue = [];
    this.queued = new Set();
    this.idleWaiters = new Set();
    this.terminalJobsSincePrune = 0;
  }

  capabilities() {
    return {
      schema_version: 1,
      service: 'HASHI_WORKBENCH_PREVIEW_ASSETS_V1',
      local_only: true,
      original_assets_served: false,
      image: {
        status: 'available',
        ...imageGeneratorCapabilities(),
      },
      video: {
        status: 'unavailable',
        error_code: 'preview_video_generator_unavailable',
      },
      audio: {
        status: 'unavailable',
        error_code: 'preview_audio_generator_unavailable',
      },
    };
  }

  start() {
    this.accepting = true;
    const cleanup = this.pruneState();
    let recovered = [];
    try {
      recovered = this.jobStore.recoverable({
        onCorrupt: (details) => this.debugLog?.record(
          'preview.job.recovery_rejected',
          details,
          { severity: 'error' },
        ),
      });
    } catch (error) {
      this.debugLog?.record('preview.service.recovery_failed', {
        error_code: String(error?.code || 'preview_service_recovery_failed').slice(0, 80),
        exception_type: String(error?.name || 'Error').slice(0, 80),
      }, { severity: 'error' });
    }
    for (const job of recovered) this.enqueue(job.job_id);
    this.debugLog?.record('preview.service.ready', {
      recovered_job_count: recovered.length,
      concurrency: 1,
      supported_kinds: ['image'],
      cleanup,
    });
    return { recovered: recovered.length, cleanup };
  }

  submitImage({
    artefactId,
    bytes,
    expectedArtefactRevision,
    mediaType,
    correlationId,
  }) {
    if (!this.accepting) {
      throw new PreviewServiceError(
        'preview_service_stopping',
        'Preview service is stopping.',
        503,
        true,
      );
    }
    const safeMediaType = contentType(mediaType);
    if (!IMAGE_MEDIA_TYPES.has(safeMediaType)) {
      throw new PreviewServiceError(
        'preview_image_media_type_unsupported',
        'The image media type is not supported.',
        415,
      );
    }
    if (
      !Buffer.isBuffer(bytes)
      || bytes.length < 1
      || bytes.length > PREVIEW_SOURCE_LIMITS.imageBytes
    ) {
      throw new PreviewServiceError(
        'preview_source_limit_exceeded',
        'Preview source is outside the supported size.',
        413,
      );
    }
    const revision = expectedRevision(expectedArtefactRevision);
    const current = this.artefactStore.read(artefactId);
    if (current.revision !== revision) {
      throw new PreviewServiceError(
        'artefact_revision_conflict',
        'Artefact revision has changed.',
        409,
      );
    }

    let job;
    try {
      job = this.jobStore.create({
        artefactId: current.artefact_id,
        bytes,
        kind: 'image',
        mediaType: safeMediaType,
        targetRevision: current.revision + 1,
      });
      const record = this.artefactStore.update(current.artefact_id, {
        expected_revision: current.revision,
        preview: pendingPreview(current, safeMediaType),
        actor: 'workbench-preview-service',
      });
      this.debugLog?.record('preview.job.queued', {
        job_id: job.job_id,
        artefact_id: job.artefact_id,
        artefact_revision: record.revision,
        kind: job.kind,
        media_type: job.media_type,
        source_bytes: job.source_bytes,
      }, { correlationId });
      this.enqueue(job.job_id);
      return {
        job: {
          job_id: job.job_id,
          status: 'queued',
          kind: job.kind,
        },
        record,
      };
    } catch (error) {
      if (job) {
        try {
          this.jobStore.discard(job.job_id);
        } catch (cleanupError) {
          this.debugLog?.record('preview.job.accept_cleanup_failed', {
            job_id: job.job_id,
            artefact_id: job.artefact_id,
            error_code: String(
              cleanupError?.code || 'preview_job_accept_cleanup_failed',
            ).slice(0, 80),
            exception_type: String(cleanupError?.name || 'Error').slice(0, 80),
          }, { severity: 'error', correlationId });
        }
      }
      if (error instanceof ArtefactStoreError) {
        throw new PreviewServiceError(error.code, error.message, error.status);
      }
      throw serviceError(error);
    }
  }

  enqueue(jobId) {
    if (this.queued.has(jobId)) return;
    this.queued.add(jobId);
    this.queue.push(jobId);
    void this.drain();
  }

  async drain() {
    if (this.active > 0) return;
    while (this.queue.length) {
      const jobId = this.queue.shift();
      this.queued.delete(jobId);
      this.active += 1;
      try {
        await this.process(jobId);
      } catch (error) {
        const failure = serviceError(error);
        this.debugLog?.record('preview.job.supervisor_failed', {
          job_id: String(jobId || '').slice(0, 80),
          error_code: failure.code,
          exception_type: String(error?.name || 'Error').slice(0, 80),
        }, { severity: 'error' });
      } finally {
        this.active -= 1;
      }
    }
    this.notifyIdle();
  }

  async process(jobId) {
    let job = this.jobStore.read(jobId);
    if (!this.jobStore.isLatest(job)) {
      this.finishSuperseded(job);
      return;
    }
    job = this.jobStore.update(jobId, {
      status: 'running',
      started_at: new Date().toISOString(),
    });
    this.debugLog?.record('preview.job.started', {
      job_id: job.job_id,
      artefact_id: job.artefact_id,
      kind: job.kind,
      media_type: job.media_type,
      source_bytes: job.source_bytes,
    });

    try {
      const source = this.jobStore.source(job.job_id);
      const generated = await this.generateImage(source.filePath);
      if (!sameImageMediaType(job.media_type, generated.sourceMediaType)) {
        throw new PreviewServiceError(
          'preview_image_media_type_mismatch',
          'The declared media type does not match the image.',
          422,
        );
      }
      if (!this.jobStore.isLatest(job)) {
        this.finishSuperseded(job);
        return;
      }
      const asset = this.assetStore.write({
        bytes: generated.bytes,
        height: generated.height,
        sourceArtefactId: job.artefact_id,
        sourceRevision: job.target_revision,
        width: generated.width,
      });
      const current = this.artefactStore.read(job.artefact_id);
      if (
        !this.jobStore.isLatest(job)
        || current.preview?.kind !== job.kind
        || current.preview?.status !== 'pending'
      ) {
        this.finishSuperseded(job);
        return;
      }
      const record = this.artefactStore.update(job.artefact_id, {
        expected_revision: current.revision,
        preview: terminalPreview(current, job, { asset }),
        actor: 'workbench-preview-service',
      });
      this.jobStore.update(job.job_id, {
        status: 'completed',
        completed_at: new Date().toISOString(),
        asset_ref: asset.reference,
        result_revision: record.revision,
      });
      this.removeSource(job);
      this.debugLog?.record('preview.job.completed', {
        job_id: job.job_id,
        artefact_id: job.artefact_id,
        artefact_revision: record.revision,
        asset_ref: asset.reference,
        output_bytes: asset.manifest.bytes,
        width: asset.manifest.width,
        height: asset.manifest.height,
      });
      this.maybePrune();
    } catch (error) {
      const failure = serviceError(error);
      await this.fail(job, failure, error);
    }
  }

  async fail(job, failure, originalError) {
    let resultRevision;
    try {
      const current = this.artefactStore.read(job.artefact_id);
      if (
        this.jobStore.isLatest(job)
        && current.preview?.kind === job.kind
        && current.preview?.status === 'pending'
      ) {
        const record = this.artefactStore.update(job.artefact_id, {
          expected_revision: current.revision,
          preview: terminalPreview(current, job, { errorCode: failure.code }),
          actor: 'workbench-preview-service',
        });
        resultRevision = record.revision;
      }
    } catch (error) {
      this.debugLog?.record('preview.job.failure_projection_failed', {
        job_id: job.job_id,
        artefact_id: job.artefact_id,
        error_code: String(error?.code || 'preview_failure_projection_failed').slice(0, 80),
        exception_type: String(error?.name || 'Error').slice(0, 80),
      }, { severity: 'error' });
    }
    try {
      this.jobStore.update(job.job_id, {
        status: this.jobStore.isLatest(job) ? 'failed' : 'superseded',
        completed_at: new Date().toISOString(),
        error_code: failure.code,
        ...(resultRevision === undefined ? {} : { result_revision: resultRevision }),
      });
    } catch (error) {
      this.debugLog?.record('preview.job.terminal_write_failed', {
        job_id: job.job_id,
        artefact_id: job.artefact_id,
        error_code: String(error?.code || 'preview_job_terminal_write_failed').slice(0, 80),
        exception_type: String(error?.name || 'Error').slice(0, 80),
      }, { severity: 'error' });
    }
    this.removeSource(job);
    this.debugLog?.record('preview.job.failed', {
      job_id: job.job_id,
      artefact_id: job.artefact_id,
      result_revision: resultRevision,
      error_code: failure.code,
      retryable: failure.retryable,
      exception_type: String(originalError?.name || 'Error').slice(0, 80),
    }, {
      severity: failure.status >= 500 ? 'error' : 'warning',
    });
    this.maybePrune();
  }

  finishSuperseded(job) {
    try {
      this.jobStore.update(job.job_id, {
        status: 'superseded',
        completed_at: new Date().toISOString(),
        error_code: 'preview_job_superseded',
      });
    } finally {
      this.removeSource(job);
    }
    this.debugLog?.record('preview.job.superseded', {
      job_id: job.job_id,
      artefact_id: job.artefact_id,
    }, { severity: 'warning' });
    this.maybePrune();
  }

  removeSource(job) {
    try {
      this.jobStore.removeSource(job.job_id);
    } catch (error) {
      this.debugLog?.record('preview.job.source_cleanup_failed', {
        job_id: job.job_id,
        artefact_id: job.artefact_id,
        error_code: String(error?.code || 'preview_source_cleanup_failed').slice(0, 80),
        exception_type: String(error?.name || 'Error').slice(0, 80),
      }, { severity: 'warning' });
    }
  }

  maybePrune() {
    this.terminalJobsSincePrune += 1;
    if (this.terminalJobsSincePrune < 32) return;
    this.terminalJobsSincePrune = 0;
    this.pruneState();
  }

  pruneState() {
    try {
      const referenced = new Set();
      for (const artefact of this.artefactStore.list()) {
        for (const reference of [
          artefact.preview?.thumbnail_ref,
          artefact.preview?.poster_ref,
        ]) {
          if (isPreviewAssetReference(reference)) referenced.add(reference);
        }
      }
      const onAssetError = (details) => this.debugLog?.record(
        'preview.asset.cleanup_rejected',
        details,
        { severity: 'error' },
      );
      const onJobError = (details) => this.debugLog?.record(
        'preview.job.cleanup_rejected',
        details,
        { severity: 'error' },
      );
      const assets = this.assetStore.prune({
        referenced,
        onError: onAssetError,
      });
      const jobs = this.jobStore.prune({ onError: onJobError });
      this.debugLog?.record('preview.state.pruned', {
        referenced_asset_count: referenced.size,
        removed_asset_count: assets.removed,
        retained_asset_count: assets.retained,
        retained_asset_bytes: assets.retained_bytes,
        removed_job_count: jobs.removed,
        retained_job_count: jobs.retained,
      });
      return { assets, jobs };
    } catch (error) {
      this.debugLog?.record('preview.state.prune_failed', {
        error_code: String(error?.code || 'preview_state_prune_failed').slice(0, 80),
        exception_type: String(error?.name || 'Error').slice(0, 80),
      }, { severity: 'error' });
      return {
        assets: { removed: 0, retained: null },
        jobs: { removed: 0, retained: null },
      };
    }
  }

  notifyIdle() {
    if (this.active || this.queue.length) return;
    for (const resolve of this.idleWaiters) resolve(true);
    this.idleWaiters.clear();
  }

  waitForIdle(timeoutMs = 20_000) {
    if (!this.active && !this.queue.length) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.idleWaiters.delete(onIdle);
        resolve(value);
      };
      const onIdle = () => finish(true);
      const timer = setTimeout(() => finish(false), Math.max(1, Number(timeoutMs) || 20_000));
      timer.unref?.();
      this.idleWaiters.add(onIdle);
    });
  }

  async stop({ timeoutMs = 4_000 } = {}) {
    this.accepting = false;
    const idle = await this.waitForIdle(timeoutMs);
    this.debugLog?.record('preview.service.stopped', {
      idle,
      active_job_count: this.active,
      queued_job_count: this.queue.length,
    }, { severity: idle ? 'info' : 'warning' });
    return idle;
  }
}
