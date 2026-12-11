import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ANNOUNCEMENTS, normalizeAnnouncementMessages } from '../shared/announcement_contract.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');
const SCHEMA_VERSION = 1;
const MAX_FILE_BYTES = 1024 * 1024;

export class AnnouncementError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'AnnouncementError';
    this.code = code;
    this.status = status;
  }
}

function fail(code, message, status = 400) {
  throw new AnnouncementError(code, message, status);
}

function validateRevision(value, code, status) {
  if (!Number.isSafeInteger(value) || value < 0) fail(code, 'Announcement revision is invalid.', status);
  return value;
}

function writeAtomically(filePath, value, io) {
  io.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporary = filePath + '.tmp-' + process.pid + '-' + crypto.randomUUID();
  let fd;
  try {
    fd = io.openSync(temporary, 'wx', 0o600);
    io.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n', 'utf8');
    io.fsyncSync(fd);
    io.closeSync(fd);
    fd = undefined;
    io.renameSync(temporary, filePath);
    try { io.chmodSync(filePath, 0o600); } catch { /* Windows permissions differ. */ }
  } finally {
    if (fd !== undefined) { try { io.closeSync(fd); } catch {} }
    try { io.rmSync(temporary, { force: true }); } catch {}
  }
}

export class AnnouncementStore {
  constructor({ stateDir, env = process.env, io = fs } = {}) {
    this.io = io;
    const root = path.resolve(stateDir || env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR);
    this.filePath = path.join(root, 'announcements.json');
  }

  get() {
    let raw;
    try {
      if (this.io.statSync(this.filePath).size > MAX_FILE_BYTES) {
        fail('announcement_storage_corrupt', 'Saved announcements are invalid.', 503);
      }
      raw = JSON.parse(this.io.readFileSync(this.filePath, 'utf8'));
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return { schema_version: SCHEMA_VERSION, revision: 0, messages: [...DEFAULT_ANNOUNCEMENTS] };
      }
      if (error instanceof AnnouncementError) throw error;
      fail('announcement_storage_unreadable', 'Saved announcements could not be read.', 503);
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.schema_version !== SCHEMA_VERSION) {
      fail('announcement_storage_corrupt', 'Saved announcements are invalid.', 503);
    }
    const revision = validateRevision(raw.revision, 'announcement_storage_corrupt', 503);
    let messages;
    try { messages = normalizeAnnouncementMessages(raw.messages); }
    catch { fail('announcement_storage_corrupt', 'Saved announcements are invalid.', 503); }
    if (JSON.stringify(messages) !== JSON.stringify(raw.messages)) {
      fail('announcement_storage_corrupt', 'Saved announcements are invalid.', 503);
    }
    return { schema_version: SCHEMA_VERSION, revision, messages };
  }

  put(body) {
    const expected = validateRevision(body?.expected_revision, 'announcement_revision_required', 400);
    let messages;
    try { messages = normalizeAnnouncementMessages(body?.messages); }
    catch { fail('announcement_invalid', 'Announcement text is invalid.', 400); }
    const current = this.get();
    if (expected !== current.revision) {
      fail('announcement_revision_conflict', 'Announcements changed on another device.', 409);
    }
    if (JSON.stringify(messages) === JSON.stringify(current.messages)) return current;
    if (current.revision === Number.MAX_SAFE_INTEGER) {
      fail('announcement_revision_exhausted', 'Announcement revision limit reached.', 503);
    }
    const next = { schema_version: SCHEMA_VERSION, revision: current.revision + 1, messages };
    writeAtomically(this.filePath, next, this.io);
    return next;
  }
}
