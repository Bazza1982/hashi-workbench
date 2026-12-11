import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PREVIEW_ASSET_SCHEMA_VERSION = 1;
export const PREVIEW_ASSET_LIMITS = Object.freeze({
  bytes: 2 * 1024 * 1024,
  dimensionPixels: 32_768,
});

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');
const ASSET_REF = /^asset:([a-f0-9]{64})$/u;
const ARTEFACT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/u;
const ASSET_FILE = 'preview.webp';
const MANIFEST_FILE = 'asset.json';

export class PreviewAssetStoreError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'PreviewAssetStoreError';
    this.code = code;
    this.status = status;
  }
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function assetHash(value) {
  const match = String(value || '').match(ASSET_REF);
  if (!match) {
    throw new PreviewAssetStoreError(
      'preview_asset_ref_invalid',
      'Preview asset reference is invalid.',
    );
  }
  return match[1];
}

function assertRegularFile(filePath, code = 'preview_asset_corrupt') {
  let stat;
  try {
    const linkStat = fs.lstatSync(filePath);
    if (linkStat.isSymbolicLink()) throw new Error('symbolic link');
    stat = fs.statSync(filePath);
  } catch {
    throw new PreviewAssetStoreError(
      code,
      'Preview asset is unavailable.',
      code === 'preview_asset_corrupt' ? 500 : 404,
    );
  }
  if (!stat.isFile()) {
    throw new PreviewAssetStoreError(
      code,
      'Preview asset is unavailable.',
      code === 'preview_asset_corrupt' ? 500 : 404,
    );
  }
  return stat;
}

function assertRegularDirectory(directory) {
  try {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('invalid directory');
  } catch {
    throw new PreviewAssetStoreError(
      'preview_asset_corrupt',
      'Preview asset directory is invalid.',
      500,
    );
  }
}

function writePrivateFile(filePath, value) {
  const handle = fs.openSync(filePath, 'wx', 0o600);
  try {
    fs.writeFileSync(handle, value);
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  try {
    fs.chmodSync(filePath, 0o600);
  } catch (_error) {
    // Windows ACL ownership is inherited from the private Workbench state root.
  }
}

/**
 * Authoritative store for generated Workbench preview derivatives.
 *
 * It never stores or serves an original artefact body. Asset references are
 * content-addressed opaque IDs and every read revalidates the private manifest,
 * file type, byte count, and digest before returning bytes to the route layer.
 */
export class PreviewAssetStore {
  constructor({
    stateDir = process.env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR,
    now,
  } = {}) {
    this.root = path.resolve(stateDir, 'preview_assets');
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
  }

  paths(reference) {
    const digest = assetHash(reference);
    const directory = path.join(this.root, `asset~${digest}`);
    return {
      digest,
      directory,
      asset: path.join(directory, ASSET_FILE),
      manifest: path.join(directory, MANIFEST_FILE),
    };
  }

  write({
    bytes,
    height,
    sourceArtefactId,
    sourceRevision,
    width,
  }) {
    if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > PREVIEW_ASSET_LIMITS.bytes) {
      throw new PreviewAssetStoreError(
        'preview_asset_limit_exceeded',
        'Generated preview asset is outside the supported size.',
        413,
      );
    }
    const safeWidth = Number(width);
    const safeHeight = Number(height);
    if (
      !Number.isSafeInteger(safeWidth)
      || !Number.isSafeInteger(safeHeight)
      || safeWidth < 1
      || safeHeight < 1
      || safeWidth > PREVIEW_ASSET_LIMITS.dimensionPixels
      || safeHeight > PREVIEW_ASSET_LIMITS.dimensionPixels
    ) {
      throw new PreviewAssetStoreError(
        'preview_asset_invalid',
        'Generated preview dimensions are invalid.',
      );
    }
    const artefactId = String(sourceArtefactId || '');
    if (!ARTEFACT_ID.test(artefactId)) {
      throw new PreviewAssetStoreError(
        'preview_asset_invalid',
        'Generated preview source identity is invalid.',
      );
    }
    const revision = Number(sourceRevision);
    if (!Number.isSafeInteger(revision) || revision < 0) {
      throw new PreviewAssetStoreError(
        'preview_asset_invalid',
        'Generated preview source revision is invalid.',
      );
    }

    const digest = sha256(bytes);
    const reference = `asset:${digest}`;
    const paths = this.paths(reference);
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    assertRegularDirectory(this.root);
    try {
      fs.chmodSync(this.root, 0o700);
    } catch (_error) {
      // Windows ACL ownership is inherited from the private Workbench state root.
    }

    if (fs.existsSync(paths.directory)) return this.read(reference);

    const temporary = path.join(this.root, `.tmp-${process.pid}-${crypto.randomUUID()}`);
    fs.mkdirSync(temporary, { mode: 0o700 });
    try {
      const manifest = {
        schema_version: PREVIEW_ASSET_SCHEMA_VERSION,
        asset_ref: reference,
        media_type: 'image/webp',
        bytes: bytes.length,
        width: safeWidth,
        height: safeHeight,
        sha256: digest,
        source_artefact_id: artefactId,
        source_revision: revision,
        created_at: this.now(),
      };
      writePrivateFile(path.join(temporary, ASSET_FILE), bytes);
      writePrivateFile(
        path.join(temporary, MANIFEST_FILE),
        `${JSON.stringify(manifest, null, 2)}\n`,
      );
      try {
        fs.renameSync(temporary, paths.directory);
      } catch (error) {
        if (!fs.existsSync(paths.directory)) throw error;
      }
    } finally {
      fs.rmSync(temporary, { recursive: true, force: true });
    }
    return this.read(reference);
  }

  read(reference) {
    const paths = this.paths(reference);
    if (!fs.existsSync(paths.directory)) {
      throw new PreviewAssetStoreError(
        'preview_asset_unavailable',
        'Preview asset is unavailable.',
        404,
      );
    }
    assertRegularDirectory(paths.directory);
    const manifestStat = assertRegularFile(paths.manifest);
    if (manifestStat.size < 2 || manifestStat.size > 16 * 1024) {
      throw new PreviewAssetStoreError(
        'preview_asset_corrupt',
        'Preview asset manifest is invalid.',
        500,
      );
    }
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(paths.manifest, 'utf8'));
    } catch {
      throw new PreviewAssetStoreError(
        'preview_asset_corrupt',
        'Preview asset manifest is invalid.',
        500,
      );
    }
    const assetStat = assertRegularFile(paths.asset);
    const validManifest = manifest
      && typeof manifest === 'object'
      && !Array.isArray(manifest)
      && manifest.schema_version === PREVIEW_ASSET_SCHEMA_VERSION
      && manifest.asset_ref === reference
      && manifest.media_type === 'image/webp'
      && manifest.sha256 === paths.digest
      && Number.isSafeInteger(manifest.bytes)
      && manifest.bytes === assetStat.size
      && manifest.bytes > 0
      && manifest.bytes <= PREVIEW_ASSET_LIMITS.bytes
      && Number.isSafeInteger(manifest.width)
      && Number.isSafeInteger(manifest.height)
      && manifest.width > 0
      && manifest.height > 0
      && manifest.width <= PREVIEW_ASSET_LIMITS.dimensionPixels
      && manifest.height <= PREVIEW_ASSET_LIMITS.dimensionPixels
      && ARTEFACT_ID.test(String(manifest.source_artefact_id || ''))
      && Number.isSafeInteger(manifest.source_revision)
      && manifest.source_revision >= 0;
    if (!validManifest) {
      throw new PreviewAssetStoreError(
        'preview_asset_corrupt',
        'Preview asset manifest is invalid.',
        500,
      );
    }
    const bytes = fs.readFileSync(paths.asset);
    if (sha256(bytes) !== paths.digest) {
      throw new PreviewAssetStoreError(
        'preview_asset_corrupt',
        'Preview asset integrity check failed.',
        500,
      );
    }
    return {
      reference,
      bytes,
      filePath: paths.asset,
      manifest: { ...manifest },
    };
  }

  prune({
    maximumAssets = 512,
    maximumBytes = 512 * 1024 * 1024,
    onError,
    referenced = new Set(),
    retentionMs = 30 * 24 * 60 * 60 * 1000,
  } = {}) {
    if (!fs.existsSync(this.root)) {
      return { removed: 0, retained: 0, retained_bytes: 0 };
    }
    assertRegularDirectory(this.root);
    const now = Date.now();
    const inventory = [];
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true })) {
      const match = entry.name.match(/^asset~([a-f0-9]{64})$/u);
      if (!entry.isDirectory() || !match) continue;
      const reference = `asset:${match[1]}`;
      try {
        const paths = this.paths(reference);
        assertRegularDirectory(paths.directory);
        const manifestStat = assertRegularFile(paths.manifest);
        const assetStat = assertRegularFile(paths.asset);
        if (manifestStat.size > 16 * 1024 || assetStat.size > PREVIEW_ASSET_LIMITS.bytes) {
          throw new PreviewAssetStoreError(
            'preview_asset_corrupt',
            'Preview asset inventory is invalid.',
            500,
          );
        }
        const manifest = JSON.parse(fs.readFileSync(paths.manifest, 'utf8'));
        if (
          manifest?.asset_ref !== reference
          || manifest?.sha256 !== match[1]
          || manifest?.bytes !== assetStat.size
          || !Number.isFinite(Date.parse(manifest?.created_at))
        ) {
          throw new PreviewAssetStoreError(
            'preview_asset_corrupt',
            'Preview asset inventory is invalid.',
            500,
          );
        }
        inventory.push({
          reference,
          directory: paths.directory,
          bytes: assetStat.size,
          createdAt: Date.parse(manifest.created_at),
        });
      } catch (error) {
        onError?.({
          asset_directory: entry.name.slice(0, 80),
          error_code: String(error?.code || 'preview_asset_corrupt').slice(0, 80),
          exception_type: String(error?.name || 'Error').slice(0, 80),
        });
      }
    }

    inventory.sort((left, right) => left.createdAt - right.createdAt);
    let retainedCount = inventory.length;
    let retainedBytes = inventory.reduce((total, item) => total + item.bytes, 0);
    let removed = 0;
    for (const item of inventory) {
      if (referenced.has(item.reference)) continue;
      const expired = now - item.createdAt >= retentionMs;
      const overBudget = retainedCount > maximumAssets || retainedBytes > maximumBytes;
      if (!expired && !overBudget) continue;
      try {
        this.read(item.reference);
        fs.rmSync(item.directory, { recursive: true, force: true });
        retainedCount -= 1;
        retainedBytes -= item.bytes;
        removed += 1;
      } catch (error) {
        onError?.({
          asset_ref: item.reference,
          error_code: String(error?.code || 'preview_asset_cleanup_failed').slice(0, 80),
          exception_type: String(error?.name || 'Error').slice(0, 80),
        });
      }
    }
    return { removed, retained: retainedCount, retained_bytes: retainedBytes };
  }
}

export function isPreviewAssetReference(value) {
  return ASSET_REF.test(String(value || ''));
}
