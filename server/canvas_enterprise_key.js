import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CanvasStoreError } from './canvas_store.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');
const KEY_FILE = 'canvas_enterprise_kek.json';
const KEY_BYTES = 32;
const ENROLL_PBKDF2_ITERATIONS = 310_000;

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

function deriveEnterpriseKek(orgId, enterpriseSecret, salt, iterations = ENROLL_PBKDF2_ITERATIONS) {
  const secret = String(enterpriseSecret || '');
  if (secret.length < 16) {
    throw new CanvasStoreError(
      'canvas_enterprise_secret_weak',
      'Enterprise secret must be at least 16 characters.',
      400,
    );
  }
  const org = String(orgId || '').trim();
  if (!org || org.length > 120) {
    throw new CanvasStoreError('canvas_enterprise_org_invalid', 'Enterprise org_id is invalid.');
  }
  // Bind KEK to org id so secrets cannot be casually reused across orgs.
  return crypto.pbkdf2Sync(
    `${org}\0${secret}`,
    salt,
    iterations,
    KEY_BYTES,
    'sha256',
  );
}

/**
 * Per-org enterprise KEK enrollment for Phase D.
 *
 * - Derived from org_id + enterprise_secret via PBKDF2 (no fleet master key).
 * - Stored only on enrolled machines with owner-only permissions.
 * - Authorized device list is local policy metadata, not a crypto authority.
 */
export class CanvasEnterpriseKeyStore {
  constructor({
    stateDir = process.env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR,
  } = {}) {
    this.root = path.resolve(stateDir);
    this.filePath = path.join(this.root, KEY_FILE);
  }

  status() {
    if (!fs.existsSync(this.filePath)) {
      return { enrolled: false };
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      return {
        enrolled: true,
        org_id: raw.org_id,
        enrolled_at: raw.enrolled_at,
        admin_label: raw.admin_label || null,
        authorized_device_ids: Array.isArray(raw.authorized_device_ids)
          ? raw.authorized_device_ids.slice(0, 64)
          : [],
      };
    } catch {
      throw new CanvasStoreError(
        'canvas_enterprise_key_corrupt',
        'Enterprise Canvas key is unreadable.',
        500,
      );
    }
  }

  load() {
    if (!fs.existsSync(this.filePath)) {
      throw new CanvasStoreError(
        'canvas_enterprise_not_enrolled',
        'This machine is not enrolled in an enterprise Canvas key.',
        404,
      );
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (Number(raw.version) !== 1 || !raw.org_id || !raw.kek_b64) {
        throw new Error('invalid enterprise key file');
      }
      const kek = Buffer.from(String(raw.kek_b64), 'base64');
      if (kek.length !== KEY_BYTES) throw new Error('invalid length');
      return {
        org_id: raw.org_id,
        kek,
        enrolled_at: raw.enrolled_at,
        admin_label: raw.admin_label || null,
        authorized_device_ids: Array.isArray(raw.authorized_device_ids)
          ? raw.authorized_device_ids
          : [],
      };
    } catch (error) {
      if (error instanceof CanvasStoreError) throw error;
      throw new CanvasStoreError(
        'canvas_enterprise_key_corrupt',
        'Enterprise Canvas key is unreadable.',
        500,
      );
    }
  }

  enroll({
    org_id: orgId,
    enterprise_secret: enterpriseSecret,
    admin_label: adminLabel = '',
    device_id: deviceId,
  } = {}) {
    const org = String(orgId || '').trim();
    // Deterministic salt so the same org+secret enrolls the same KEK on every machine.
    // This is intentional for enterprise wrap portability — not a fleet master key.
    const salt = crypto.createHash('sha256')
      .update(`hashi-enterprise-v1:${org}`)
      .digest()
      .subarray(0, 16);
    const kek = deriveEnterpriseKek(org, enterpriseSecret, salt);
    const authorized = [];
    if (deviceId) authorized.push(String(deviceId).slice(0, 80));
    const record = {
      version: 1,
      org_id: org,
      kek_b64: kek.toString('base64'),
      kdf: 'PBKDF2-HMAC-SHA256',
      iterations: ENROLL_PBKDF2_ITERATIONS,
      salt_b64: salt.toString('base64'),
      salt_mode: 'org_deterministic_v1',
      enrolled_at: new Date().toISOString(),
      admin_label: String(adminLabel || '').slice(0, 120),
      authorized_device_ids: authorized,
      note: 'Per-org enterprise KEK for .hashicanvas wraps. Not a fleet master key.',
    };
    writeAtomic(this.filePath, record);
    kek.fill(0);
    return this.status();
  }

  authorizeDevice(deviceId) {
    const loaded = this.load();
    const id = String(deviceId || '').trim();
    if (!id) {
      throw new CanvasStoreError('canvas_invalid', 'device_id is required');
    }
    const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    const list = Array.isArray(raw.authorized_device_ids) ? raw.authorized_device_ids : [];
    if (!list.includes(id)) {
      list.push(id);
      raw.authorized_device_ids = list.slice(-64);
      writeAtomic(this.filePath, raw);
    }
    return {
      org_id: loaded.org_id,
      authorized_device_ids: raw.authorized_device_ids,
    };
  }

  unenroll({ confirm = false } = {}) {
    if (!confirm) {
      throw new CanvasStoreError(
        'canvas_enterprise_unenroll_confirm_required',
        'Set confirm=true to remove the enterprise Canvas key from this machine.',
        400,
      );
    }
    try {
      fs.rmSync(this.filePath, { force: true });
    } catch {
      throw new CanvasStoreError(
        'canvas_enterprise_unenroll_failed',
        'Could not remove enterprise Canvas key.',
        500,
      );
    }
    return { enrolled: false };
  }
}

/**
 * Append-only content-free security audit log for protected Canvas operations.
 */
export class CanvasSecurityAuditLog {
  constructor({
    stateDir = process.env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR,
  } = {}) {
    this.root = path.resolve(stateDir);
    this.filePath = path.join(this.root, 'canvas_security_audit.jsonl');
  }

  record(event, details = {}) {
    const entry = {
      ts: new Date().toISOString(),
      event: String(event || 'canvas.security').slice(0, 80),
      // Content-free fields only.
      canvas_export_id: details.canvas_export_id
        ? String(details.canvas_export_id).slice(0, 80)
        : undefined,
      action: details.action ? String(details.action).slice(0, 80) : undefined,
      org_id: details.org_id ? String(details.org_id).slice(0, 120) : undefined,
      device_id: details.device_id ? String(details.device_id).slice(0, 80) : undefined,
      unlocked_by: details.unlocked_by
        ? String(details.unlocked_by).slice(0, 40)
        : undefined,
      result: details.result ? String(details.result).slice(0, 40) : 'ok',
      actor: details.actor ? String(details.actor).slice(0, 80) : 'local',
    };
    for (const key of Object.keys(entry)) {
      if (entry[key] === undefined) delete entry[key];
    }
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(this.root, 0o700); } catch { /* best effort */ }
    fs.appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    try { fs.chmodSync(this.filePath, 0o600); } catch { /* best effort */ }
    return entry;
  }

  recent(limit = 20) {
    if (!fs.existsSync(this.filePath)) return [];
    const lines = fs.readFileSync(this.filePath, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    return lines.slice(-Math.max(1, Math.min(limit, 200))).map((line) => {
      try { return JSON.parse(line); } catch { return { raw: true }; }
    });
  }
}
