import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CanvasStoreError } from './canvas_store.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');
const KEY_FILE = 'canvas_device_kek.json';
const KEY_BYTES = 32;

function writeAtomic(filePath, value) {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(directory, 0o700); } catch { /* best effort */ }
  const temporary = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  let handle;
  try {
    handle = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(handle, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(temporary, filePath);
    try { fs.chmodSync(filePath, 0o600); } catch { /* best effort */ }
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
    try { fs.rmSync(temporary, { force: true }); } catch { /* best effort */ }
  }
}

/**
 * Local device KEK store for Phase C "本机保护".
 *
 * Honest MVP boundary (documented in plan):
 * - KEK lives in the Workbench state directory with owner-only permissions.
 * - This is NOT full Windows TPM binding; TPM/DPAPI Host integration is a later slice.
 * - There is no fleet master key.
 */
export class CanvasDeviceKeyStore {
  constructor({
    stateDir = process.env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR,
  } = {}) {
    this.root = path.resolve(stateDir);
    this.filePath = path.join(this.root, KEY_FILE);
  }

  loadOrCreate() {
    if (fs.existsSync(this.filePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        if (Number(raw.version) !== 1 || typeof raw.device_id !== 'string') {
          throw new Error('invalid device key file');
        }
        const key = Buffer.from(String(raw.kek_b64 || ''), 'base64');
        if (key.length !== KEY_BYTES) {
          throw new Error('invalid device key length');
        }
        return {
          device_id: raw.device_id,
          kek: key,
          created_at: raw.created_at,
        };
      } catch {
        throw new CanvasStoreError(
          'canvas_device_key_corrupt',
          'Local Canvas device key is unreadable.',
          500,
        );
      }
    }

    const record = {
      version: 1,
      device_id: crypto.randomUUID(),
      kek_b64: crypto.randomBytes(KEY_BYTES).toString('base64'),
      created_at: new Date().toISOString(),
      note: 'Workbench-local device KEK for .hashicanvas wraps. Not a fleet master key. Not TPM-bound in Phase C MVP.',
    };
    writeAtomic(this.filePath, record);
    return {
      device_id: record.device_id,
      kek: Buffer.from(record.kek_b64, 'base64'),
      created_at: record.created_at,
    };
  }
}
