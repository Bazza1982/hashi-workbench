import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import sharp from 'sharp';

import { ArtefactStore } from './artefact_store.js';
import { PreviewAssetStore } from './preview_asset_store.js';
import { PreviewJobStore } from './preview_job_store.js';
import { PreviewService } from './preview_service.js';

async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-preview-service-'));
  const events = [];
  const now = () => new Date().toISOString();
  const artefactStore = new ArtefactStore({ stateDir: root, now });
  const assetStore = new PreviewAssetStore({ stateDir: root, now });
  const jobStore = new PreviewJobStore({ stateDir: root, now });
  const service = new PreviewService({
    artefactStore,
    assetStore,
    debugLog: {
      record(event, details, options) {
        events.push({ event, details, options });
      },
    },
    jobStore,
  });
  service.start();
  const image = await sharp({
    create: {
      width: 800,
      height: 600,
      channels: 4,
      background: { r: 210, g: 150, b: 80, alpha: 1 },
    },
  }).png().toBuffer();
  return {
    artefactStore,
    assetStore,
    close: () => fs.rmSync(root, { recursive: true, force: true }),
    events,
    image,
    jobStore,
    root,
    service,
  };
}

test('preview service advances a real image from pending to a served derivative', async () => {
  const value = await fixture();
  try {
    const created = value.artefactStore.create({
      artefact_id: 'artefact:image:service',
      type: 'hashi.image',
      title: 'Synthetic landscape',
    });
    const accepted = value.service.submitImage({
      artefactId: created.artefact_id,
      bytes: value.image,
      expectedArtefactRevision: created.revision,
      mediaType: 'image/png',
      correlationId: 'correlation-test',
    });
    assert.equal(accepted.record.revision, 1);
    assert.equal(accepted.record.preview.kind, 'image');
    assert.equal(accepted.record.preview.status, 'pending');
    assert.equal(await value.service.waitForIdle(), true);

    const ready = value.artefactStore.read(created.artefact_id);
    assert.equal(ready.revision, 2);
    assert.equal(ready.preview.status, 'ready');
    assert.match(ready.preview.thumbnail_ref, /^asset:[a-f0-9]{64}$/u);
    assert.ok(ready.preview.width <= 640);
    assert.ok(ready.preview.height <= 360);
    const asset = value.assetStore.read(ready.preview.thumbnail_ref);
    assert.equal(asset.manifest.media_type, 'image/webp');
    assert.equal(asset.manifest.source_artefact_id, created.artefact_id);

    const job = value.jobStore.read(accepted.job.job_id);
    assert.equal(job.status, 'completed');
    assert.equal(job.asset_ref, ready.preview.thumbnail_ref);
    assert.equal(fs.existsSync(value.jobStore.paths(job.job_id).source), false);
    assert.ok(value.events.some((event) => event.event === 'preview.job.queued'));
    assert.ok(value.events.some((event) => event.event === 'preview.job.started'));
    assert.ok(value.events.some((event) => event.event === 'preview.job.completed'));
    assert.doesNotMatch(JSON.stringify(value.events), /Synthetic landscape/u);
  } finally {
    await value.service.stop();
    value.close();
  }
});

test('preview service fails soft when declared image bytes cannot be decoded', async () => {
  const value = await fixture();
  try {
    const created = value.artefactStore.create({
      artefact_id: 'artefact:image:invalid',
      type: 'hashi.image',
      title: 'Invalid image',
    });
    const accepted = value.service.submitImage({
      artefactId: created.artefact_id,
      bytes: Buffer.from('synthetic-invalid-image'),
      expectedArtefactRevision: created.revision,
      mediaType: 'image/png',
    });
    assert.equal(await value.service.waitForIdle(), true);
    const failed = value.artefactStore.read(created.artefact_id);
    assert.equal(failed.revision, 2);
    assert.equal(failed.preview.status, 'failed');
    assert.equal(failed.preview.error_code, 'preview_image_invalid');
    assert.equal(value.jobStore.read(accepted.job.job_id).status, 'failed');
    assert.equal(fs.existsSync(value.jobStore.paths(accepted.job.job_id).source), false);
    assert.ok(value.events.some((event) => (
      event.event === 'preview.job.failed'
      && event.details.error_code === 'preview_image_invalid'
    )));
  } finally {
    await value.service.stop();
    value.close();
  }
});

test('preview service rejects a decoded image whose declared media type is false', async () => {
  const value = await fixture();
  try {
    const created = value.artefactStore.create({
      artefact_id: 'artefact:image:mismatch',
      type: 'hashi.image',
      title: 'Mismatched image',
    });
    value.service.submitImage({
      artefactId: created.artefact_id,
      bytes: value.image,
      expectedArtefactRevision: created.revision,
      mediaType: 'image/jpeg',
    });
    assert.equal(await value.service.waitForIdle(), true);
    const failed = value.artefactStore.read(created.artefact_id);
    assert.equal(failed.preview.status, 'failed');
    assert.equal(failed.preview.error_code, 'preview_image_media_type_mismatch');
  } finally {
    await value.service.stop();
    value.close();
  }
});

test('a newer preview upload supersedes an in-flight result without publishing stale bytes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-preview-service-stale-'));
  const artefactStore = new ArtefactStore({ stateDir: root });
  const assetStore = new PreviewAssetStore({ stateDir: root });
  const jobStore = new PreviewJobStore({ stateDir: root });
  const pendingGenerators = [];
  const service = new PreviewService({
    artefactStore,
    assetStore,
    debugLog: { record() {} },
    generateImage: () => new Promise((resolve) => pendingGenerators.push(resolve)),
    jobStore,
  });
  service.start();
  try {
    const created = artefactStore.create({
      artefact_id: 'artefact:image:superseded',
      type: 'hashi.image',
      title: 'Replaceable image',
    });
    const first = service.submitImage({
      artefactId: created.artefact_id,
      bytes: Buffer.from('synthetic-first-source'),
      expectedArtefactRevision: 0,
      mediaType: 'image/png',
    });
    assert.equal(pendingGenerators.length, 1);
    const second = service.submitImage({
      artefactId: created.artefact_id,
      bytes: Buffer.from('synthetic-second-source'),
      expectedArtefactRevision: 1,
      mediaType: 'image/png',
    });
    pendingGenerators[0]({
      bytes: Buffer.from('synthetic-stale-output'),
      width: 100,
      height: 80,
      mediaType: 'image/webp',
      sourceMediaType: 'image/png',
    });
    while (pendingGenerators.length < 2) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    pendingGenerators[1]({
      bytes: Buffer.from('synthetic-current-output'),
      width: 200,
      height: 120,
      mediaType: 'image/webp',
      sourceMediaType: 'image/png',
    });
    assert.equal(await service.waitForIdle(), true);

    assert.equal(jobStore.read(first.job.job_id).status, 'superseded');
    assert.equal(jobStore.read(second.job.job_id).status, 'completed');
    const ready = artefactStore.read(created.artefact_id);
    assert.equal(ready.revision, 3);
    assert.equal(ready.preview.status, 'ready');
    assert.equal(ready.preview.width, 200);
    assert.equal(ready.preview.height, 120);
    assert.deepEqual(
      assetStore.read(ready.preview.thumbnail_ref).bytes,
      Buffer.from('synthetic-current-output'),
    );
  } finally {
    await service.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('preview service resumes the latest queued job after an ordinary restart', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-preview-service-recover-'));
  const artefactStore = new ArtefactStore({ stateDir: root });
  const assetStore = new PreviewAssetStore({ stateDir: root });
  const jobStore = new PreviewJobStore({ stateDir: root });
  const created = artefactStore.create({
    artefact_id: 'artefact:image:recover',
    type: 'hashi.image',
    title: 'Recovered image',
  });
  const job = jobStore.create({
    artefactId: created.artefact_id,
    bytes: Buffer.from('synthetic-recovered-source'),
    kind: 'image',
    mediaType: 'image/png',
    targetRevision: 1,
  });
  artefactStore.update(created.artefact_id, {
    expected_revision: 0,
    actor: 'test-crashed-preview-service',
    preview: {
      schema_version: 1,
      kind: 'image',
      status: 'pending',
      title: created.title,
      media_type: 'image/png',
    },
  });
  const service = new PreviewService({
    artefactStore,
    assetStore,
    debugLog: { record() {} },
    generateImage: async () => ({
      bytes: Buffer.from('synthetic-recovered-output'),
      width: 320,
      height: 180,
      mediaType: 'image/webp',
      sourceMediaType: 'image/png',
    }),
    jobStore,
  });
  try {
    assert.equal(service.start().recovered, 1);
    assert.equal(await service.waitForIdle(), true);
    const ready = artefactStore.read(created.artefact_id);
    assert.equal(ready.preview.status, 'ready');
    assert.equal(ready.preview.width, 320);
    assert.equal(jobStore.read(job.job_id).status, 'completed');
  } finally {
    await service.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('preview service cleans a superseded staged source after restart', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-preview-service-stale-recover-'));
  const artefactStore = new ArtefactStore({ stateDir: root });
  const assetStore = new PreviewAssetStore({ stateDir: root });
  const jobStore = new PreviewJobStore({ stateDir: root });
  const created = artefactStore.create({
    artefact_id: 'artefact:image:stale-recover',
    type: 'hashi.image',
    title: 'Recovered replacement image',
  });
  artefactStore.update(created.artefact_id, {
    expected_revision: created.revision,
    actor: 'test-crashed-preview-service',
    preview: {
      schema_version: 1,
      kind: 'image',
      status: 'pending',
      title: created.title,
      media_type: 'image/png',
    },
  });
  const first = jobStore.create({
    artefactId: created.artefact_id,
    bytes: Buffer.from('synthetic-old-staged-source'),
    kind: 'image',
    mediaType: 'image/png',
    targetRevision: 1,
  });
  const latest = jobStore.create({
    artefactId: created.artefact_id,
    bytes: Buffer.from('synthetic-current-staged-source'),
    kind: 'image',
    mediaType: 'image/png',
    targetRevision: 1,
  });
  const service = new PreviewService({
    artefactStore,
    assetStore,
    debugLog: { record() {} },
    generateImage: async () => ({
      bytes: Buffer.from('synthetic-current-preview'),
      width: 320,
      height: 180,
      mediaType: 'image/webp',
      sourceMediaType: 'image/png',
    }),
    jobStore,
  });
  try {
    assert.equal(service.start().recovered, 2);
    assert.equal(await service.waitForIdle(), true);
    assert.equal(jobStore.read(first.job_id).status, 'superseded');
    assert.equal(fs.existsSync(jobStore.paths(first.job_id).source), false);
    assert.equal(jobStore.read(latest.job_id).status, 'completed');
    assert.equal(fs.existsSync(jobStore.paths(latest.job_id).source), false);
    assert.equal(artefactStore.read(created.artefact_id).preview.status, 'ready');
  } finally {
    await service.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
