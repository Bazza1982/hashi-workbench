import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeDurableFile } from './state_file_durability.js';

const SOURCES = Object.freeze(['workbench', 'hashi']);
const DEFAULT_STATE_DIR = fileURLToPath(new URL('../state/workbench', import.meta.url));
const MAX_BYTES = 64 * 1024;

export class GroupSourceError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'GroupSourceError';
    this.code = code;
    this.status = status;
  }
}

const fail = (code, message, status) => {
  throw new GroupSourceError(code, message, status);
};

/**
 * Where the Agent roster's groups come from.
 *
 * `workbench` keeps today's behaviour: groups are this Workbench's own display
 * state. `hashi` makes one instance the single authority, so every Workbench
 * opening that instance shows the same groups. The setting is board-local
 * display state and grants nothing.
 */
export class GroupSourceStore {
  constructor({ env = process.env, stateDir, filePath, io = fs } = {}) {
    this.io = io;
    this.filePath = filePath || path.join(
      stateDir || env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR,
      'roster-group-source.json',
    );
  }

  read() {
    let raw;
    try {
      if (this.io.statSync(this.filePath).size > MAX_BYTES) fail('group_source_invalid', 'Stored setting is too large.', 503);
      raw = JSON.parse(this.io.readFileSync(this.filePath, 'utf8'));
    } catch (error) {
      if (error?.code === 'ENOENT') return { schema_version: 1, source: 'workbench', revision: 0 };
      if (error instanceof GroupSourceError) throw error;
      fail('group_source_unavailable', 'The stored setting cannot be read.', 503);
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('group_source_unavailable', 'The stored setting cannot be read.', 503);
    const { source, revision } = raw;
    if (!SOURCES.includes(source) || !Number.isSafeInteger(revision) || revision < 0) {
      fail('group_source_unavailable', 'The stored setting cannot be read.', 503);
    }
    return { schema_version: 1, source, revision };
  }

  /** Full replacement, compare-and-set on `expected_revision`. */
  write(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('group_source_invalid', 'Expected an object.');
    const extra = Object.keys(body).filter(key => !['expected_revision', 'source'].includes(key));
    if (extra.length) fail('group_source_invalid', 'Unexpected field.');
    if (!SOURCES.includes(body.source)) fail('group_source_invalid', 'Unknown group source.');
    const current = this.read();
    const expected = body.expected_revision;
    if (!Number.isSafeInteger(expected) || expected < 0) fail('group_source_invalid', 'expected_revision is required.');
    if (expected !== current.revision) {
      throw new GroupSourceError('group_source_revision_conflict', 'Group source changed since this copy was read.', 409);
    }
    const next = { schema_version: 1, source: body.source, revision: current.revision + 1 };
    this._write(next);
    return next;
  }

  _write(document) {
    const directory = path.dirname(this.filePath);
    this.io.mkdirSync(directory, { recursive: true });
    const temp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeDurableFile(temp, `${JSON.stringify(document, null, 2)}\n`, { io: this.io });
      this.io.renameSync(temp, this.filePath);
    } catch {
      try { this.io.unlinkSync(temp); } catch {}
      fail('group_source_unavailable', 'The setting cannot be saved.', 503);
    }
  }
}

/**
 * GET/PUT /api/roster/v1/source.
 *
 * Same origin gate as the roster, plus the two things the card asks for:
 *
 *   - only an instance operator may change the source (`isInstanceOperator`).
 *
 * Nothing is asked of the instance here: a choice is saved as made, and the
 * roster itself reports the truth on the next read ("this instance does not
 * own groups yet"). A pre-save probe only locked the panel shut whenever the
 * instance was briefly unreachable.
 */
export function createGroupSourceRouter({
  store, isAllowed, isOperator = async () => false, log = () => {},
  // Whether this deployment offers the LAN operator sign-in at all. The panel
  // only shows the form when the server says it exists, so an instance that
  // relies on the tunnel entry alone is not offered a secret it does not have.
  loginAvailable = async () => false,
} = {}) {
  if (!store) throw new TypeError('Group source store is required.');
  return async function groupSourceRoute(req, res, next) {
    if (!['', '/'].includes(req.path || '')) return next();
    res.set('Cache-Control', 'no-store');
    if (typeof isAllowed === 'function' && !isAllowed(req)) {
      return res.status(403).json({ ok: false, error_code: 'group_source_origin_denied' });
    }
    if (!['GET', 'PUT'].includes(req.method)) {
      return res.status(405).set('Allow', 'GET, PUT').json({ ok: false, error_code: 'group_source_method_not_allowed' });
    }
    try {
      let canManage = false;
      try { canManage = (await isOperator(req)) === true; } catch { canManage = false; }
      if (req.method === 'GET') {
        // A caller that cannot manage yet is told whether there is a sign-in it
        // could use; without this the panel says "administrator required" and
        // offers no way to become one.
        let loginOffered = false;
        if (!canManage) {
          try { loginOffered = (await loginAvailable(req)) === true; } catch { loginOffered = false; }
        }
        return res.json({
          ok: true, ...store.read(), can_manage: canManage, login_available: loginOffered,
        });
      }
      if (!canManage) {
        throw new GroupSourceError(
          'group_source_admin_required',
          'Only an instance administrator may choose where Agent groups come from.',
          403,
        );
      }
      const saved = store.write(req.body);
      try { log('roster.group_source_saved', { source: saved.source, revision: saved.revision }); } catch {}
      return res.json({ ok: true, ...saved, can_manage: true });
    } catch (error) {
      const known = error instanceof GroupSourceError;
      return res.status(known ? error.status : 503).json({
        ok: false,
        error_code: known ? error.code : 'group_source_unavailable',
      });
    }
  };
}
