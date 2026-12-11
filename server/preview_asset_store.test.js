import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  PreviewAssetStore,
  PreviewAssetStoreError,
  isPreviewAssetReference,
} from './preview_asset_store.js';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-preview-assets-'));
  const store = new PreviewAssetStore({
    stateDir: root,
    now: () => '2026-07-25T00:00:00.000Z',
  });
  return { root, store };
}

test('preview asset store writes and integrity-checks content-addressed WebP derivatives', () => {
  const { root, store } = fixture();
  try {
    const bytes = Buffer.from('synthetic-webp-derivative');
    const first = store.write({
      bytes,
      height: 90,
      sourceArtefactId: 'artefact:image:test',
      sourceRevision: 2,
      width: 160,
    });
    const second = store.write({
      bytes,
      height: 90,
      sourceArtefactId: 'artefact:image:test',
      sourceRevision: 2,
      width: 160,
    });
    assert.equal(first.reference, second.reference);
    assert.ok(isPreviewAssetReference(first.reference));
    assert.deepEqual(first.bytes, bytes);
    assert.equal(first.manifest.media_type, 'image/webp');
    assert.equal(first.manifest.source_artefact_id, 'artefact:image:test');
    assert.equal(first.manifest.source_revision, 2);
    assert.equal(first.manifest.width, 160);
    assert.equal(first.manifest.height, 90);
    assert.doesNotMatch(first.filePath, /artefact:image:test/u);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('preview asset store rejects unsafe references and detects modified bytes', () => {
  const { root, store } = fixture();
  try {
    assert.throws(
      () => store.read('../../private.png'),
      (error) => error instanceof PreviewAssetStoreError
        && error.code === 'preview_asset_ref_invalid',
    );
    const created = store.write({
      bytes: Buffer.from('synthetic-preview'),
      height: 1,
      sourceArtefactId: 'artefact-safe',
      sourceRevision: 1,
      width: 1,
    });
    fs.writeFileSync(created.filePath, 'tampered', 'utf8');
    assert.throws(
      () => store.read(created.reference),
      (error) => error instanceof PreviewAssetStoreError
        && error.code === 'preview_asset_corrupt',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('preview asset cleanup keeps referenced derivatives and removes unreferenced expired assets', () => {
  const { root, store } = fixture();
  try {
    const retained = store.write({
      bytes: Buffer.from('synthetic-retained-preview'),
      height: 10,
      sourceArtefactId: 'artefact-retained',
      sourceRevision: 1,
      width: 10,
    });
    const disposable = store.write({
      bytes: Buffer.from('synthetic-disposable-preview'),
      height: 10,
      sourceArtefactId: 'artefact-disposable',
      sourceRevision: 1,
      width: 10,
    });
    const result = store.prune({
      referenced: new Set([retained.reference]),
      retentionMs: 0,
    });
    assert.equal(result.removed, 1);
    assert.deepEqual(store.read(retained.reference).bytes, retained.bytes);
    assert.throws(
      () => store.read(disposable.reference),
      (error) => error instanceof PreviewAssetStoreError
        && error.code === 'preview_asset_unavailable',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
