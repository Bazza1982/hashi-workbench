import fs from 'node:fs';
import path from 'node:path';

const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const KIND_DIRECTORIES = Object.freeze({
  loop: 'loops',
  recording: 'recordings',
  template: 'templates',
});

function bounded(value, maximum) {
  return String(value ?? '').trim().slice(0, maximum);
}

export class SuperloopCatalog {
  constructor({ root, reader } = {}) {
    const value = String(root || '').trim();
    if (!value || typeof reader !== 'function') {
      throw new TypeError('SuperloopCatalog requires root and reader');
    }
    this.root = path.resolve(value);
    this.reader = reader;
  }

  list({ kind = '', limit = 200 } = {}) {
    const requestedKind = bounded(kind, 40);
    if (requestedKind && !Object.hasOwn(KIND_DIRECTORIES, requestedKind)) {
      const error = new Error('INVALID_PARAMS');
      error.rpcMessage = 'INVALID_PARAMS';
      error.rpcData = { field: 'kind', reason: 'Unsupported Superloop kind' };
      throw error;
    }
    const maximum = Math.max(1, Math.min(Number(limit) || 200, 500));
    const kinds = requestedKind ? [requestedKind] : Object.keys(KIND_DIRECTORIES);
    const records = [];
    for (const sourceKind of kinds) {
      const directory = path.join(this.root, KIND_DIRECTORIES[sourceKind]);
      if (!fs.existsSync(directory)) continue;
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isDirectory() || !SOURCE_ID.test(entry.name)) continue;
        try {
          const source = this.reader({ id: entry.name, kind: sourceKind });
          records.push({
            id: entry.name,
            kind: sourceKind,
            title: bounded(source.title || entry.name, 240),
            status: bounded(source.status || 'snapshot', 40),
            updated_at: bounded(source.updated_at, 80),
            task_count: Array.isArray(source.tasks) ? source.tasks.length : 0,
          });
        } catch {
          records.push({
            id: entry.name,
            kind: sourceKind,
            title: entry.name,
            status: 'unavailable',
            updated_at: '',
            task_count: 0,
          });
        }
        if (records.length >= maximum) break;
      }
      if (records.length >= maximum) break;
    }
    return records.sort((left, right) => (
      right.updated_at.localeCompare(left.updated_at)
      || left.kind.localeCompare(right.kind)
      || left.id.localeCompare(right.id)
    ));
  }

  read({ id, kind = 'loop' } = {}) {
    const sourceId = bounded(id, 160);
    const sourceKind = bounded(kind, 40) || 'loop';
    if (!SOURCE_ID.test(sourceId) || !Object.hasOwn(KIND_DIRECTORIES, sourceKind)) {
      const error = new Error('INVALID_PARAMS');
      error.rpcMessage = 'INVALID_PARAMS';
      error.rpcData = { field: !SOURCE_ID.test(sourceId) ? 'id' : 'kind' };
      throw error;
    }
    return {
      kind: sourceKind,
      ...this.reader({ id: sourceId, kind: sourceKind }),
    };
  }
}
