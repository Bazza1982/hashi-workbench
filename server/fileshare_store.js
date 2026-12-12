import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILESHARE_ID, fileShareMediaType, fileSharePreviewKind } from '../shared/fileshare_contract.js';

const DEFAULT_STATE = fileURLToPath(new URL('../state/workbench/', import.meta.url));
const DEFAULT_FILE_BYTES = 8 * 1024 ** 3;
// Longer than the upload deadline; live uploads in this process are always protected.
const RECOVERY_GRACE_MS = 60 * 60 * 1000;
const activeManagedFiles = new Map();
export class FileShareError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}
function fail(code, message, status) { throw new FileShareError(code, message, status); }
export function fileShareFilename(value) {
  const name = String(value || '').normalize('NFC').trim();
  if (!name || name.length > 240 || /[\\/\x00-\x1f\x7f]/u.test(name) || ['.', '..'].includes(name)) {
    fail('fileshare_name_invalid', 'Choose a valid file name.');
  }
  return name;
}
const filename=fileShareFilename;
function limit(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}
export class FileShareStore {
  constructor({ root, stateDir, env = process.env, maxFileBytes, maxTotalBytes } = {}) {
    this.root = path.resolve(root || path.join(stateDir || env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE, 'fileshare'));
    this.blobRoot = path.join(this.root, 'files');
    this.stagingRoot = path.join(this.root, 'staging');
    this.indexPath = path.join(this.root, 'index.json');
    this.maxFileBytes = limit(maxFileBytes ?? env.HASHI_WORKBENCH_FILESHARE_MAX_FILE_BYTES, DEFAULT_FILE_BYTES);
    this.maxTotalBytes = limit(maxTotalBytes ?? env.HASHI_WORKBENCH_FILESHARE_MAX_TOTAL_BYTES, null);
    this.inflightBytes = 0;
    this.activeUploads = 0;
    if (!activeManagedFiles.has(this.root)) activeManagedFiles.set(this.root, new Set());
    this.activeFiles = activeManagedFiles.get(this.root);
    // Keep unrelated Workbench features available if this library is corrupt.
    // File Share reads still fail closed and recovery never deletes from bad state.
    try { this.recover(); } catch (error) { this.recoveryError = error; }
  }
  initialize() {
    for (const directory of [this.root, this.blobRoot, this.stagingRoot]) {
      fs.mkdirSync(directory, { recursive:true, mode:0o700 });
      if (fs.lstatSync(directory).isSymbolicLink() || !fs.lstatSync(directory).isDirectory()) {
        fail('fileshare_state_unreadable', 'Managed storage must use real directories.', 500);
      }
    }
  }
  managedFiles(directory) {
    if (!fs.existsSync(directory)) return [];
    if (fs.lstatSync(directory).isSymbolicLink()) fail('fileshare_state_unreadable', 'Managed storage must use real directories.', 500);
    return fs.readdirSync(directory).filter(id => FILESHARE_ID.test(id)).flatMap(id => {
      const target = path.join(directory, id), stat = fs.lstatSync(target);
      return stat.isFile() && !stat.isSymbolicLink() ? [{id, target, stat}] : [];
    });
  }
  storageUsage(index = this.load()) {
    const uploads = new Set(Object.values(index.files).filter(record => record.source === 'upload').map(record => record.path));
    const originals = new Set(Object.values(index.files).filter(record => record.source === 'reference').map(record => record.path));
    let uploaded_bytes = 0, unclaimed_bytes = 0, staging_bytes = 0, reference_bytes = 0;
    for (const {target, stat} of this.managedFiles(this.blobRoot)) {
      if (uploads.has(target)) uploaded_bytes += stat.size;
      else if(originals.has(target))reference_bytes+=stat.size;
      else if (!this.activeFiles.has(target)) unclaimed_bytes += stat.size;
    }
    for (const {target, stat} of this.managedFiles(this.stagingRoot)) {
      if(originals.has(target))reference_bytes+=stat.size;
      else if (!this.activeFiles.has(target)) staging_bytes += stat.size;
    }
    return {uploaded_bytes, unclaimed_bytes, staging_bytes, reference_bytes, managed_bytes:uploaded_bytes + unclaimed_bytes + staging_bytes + reference_bytes};
  }
  recover() {
    // Validate first. Corrupt state must never become an empty cleanup allowlist.
    // Explicit originals are protected even if they happen to live in these folders.
    const index = this.load(), protectedPaths = new Set(Object.values(index.files).map(record => record.path));
    for(const row of Object.values(index.library?.uploads||{}))if(['uploading','finalizing'].includes(row.status)&&FILESHARE_ID.test(row.id)) {
      protectedPaths.add(path.join(this.stagingRoot,row.id));protectedPaths.add(path.join(this.blobRoot,row.id));
    }
    for(const row of Object.values(index.library?.pending||{}))if(row.prepared&&FILESHARE_ID.test(row.file_id))protectedPaths.add(path.join(this.blobRoot,row.file_id));
    this.initialize();
    const cutoff = Date.now() - RECOVERY_GRACE_MS;
    for (const directory of [this.stagingRoot, this.blobRoot]) {
      for (const {target, stat} of this.managedFiles(directory)) {
        if (protectedPaths.has(target) || this.activeFiles.has(target) || stat.nlink !== 1 || stat.mtimeMs > cutoff) continue;
        // Only exact UUID regular files; never links, directories or arbitrary names.
        fs.unlinkSync(target);
      }
    }
    const usage = this.storageUsage(index);
    this.recoveryReservedBytes = usage.unclaimed_bytes + usage.staging_bytes + usage.reference_bytes;
    this.committedUploadBytes = this.total(index);
    return usage;
  }
  load() {
    for (const target of [this.root, this.blobRoot, this.stagingRoot, this.indexPath]) {
      if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) {
        fail('fileshare_state_unreadable', 'Managed storage links are not allowed.', 500);
      }
    }
    if (!fs.existsSync(this.indexPath)) return { schema_version: 1, files: {} };
    try {
      if (fs.statSync(this.indexPath).size > 16 * 1024 ** 2) throw new Error('large index');
      const index = JSON.parse(fs.readFileSync(this.indexPath, 'utf8'));
      if (index.schema_version !== 1 || !index.files || typeof index.files !== 'object' || Array.isArray(index.files)) throw new Error('schema');
      // Deliberate resource bound: callers receive fileshare_limit rather than silent truncation.
    if (Object.keys(index.files).length > 10000) throw new Error('count');
      for (const [id, record] of Object.entries(index.files)) {
        if (!FILESHARE_ID.test(id) || record.file_id !== id
          || !Number.isSafeInteger(record.revision) || record.revision < 1
          || !Number.isSafeInteger(record.size) || record.size < 0) throw new Error('record');
        filename(record.name);
        // An indexed entry keeps no local bytes, so it has no path to validate - only its origins.
        if (record.source === 'remote') {
          if (!Array.isArray(record.origins) || !record.origins.length) throw new Error('remote origin');
          continue;
        }
        if (!['upload','reference'].includes(record.source) || !path.isAbsolute(record.path)) throw new Error('record');
        if (record.source === 'upload' && record.path !== path.join(this.blobRoot, id)) throw new Error('blob path');
      }
      return index;
    } catch { fail('fileshare_state_unreadable', 'The shared file index cannot be read. It has been preserved.', 500); }
  }
  save(index) {
    this.initialize();
    const serialized = JSON.stringify(index) + '\n';
    if (Buffer.byteLength(serialized) > 16 * 1024 ** 2) fail('fileshare_limit', 'The file library is full.', 413);
    const temporary = this.indexPath + '.tmp-' + crypto.randomUUID();
    try {
      const fd = fs.openSync(temporary, 'wx', 0o600);
      try { fs.writeFileSync(fd, serialized); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      fs.renameSync(temporary, this.indexPath);
      this.committedUploadBytes = this.total(index);
    } finally { fs.rmSync(temporary, { force: true }); }
  }
  record(id, index = this.load()) {
    if (!FILESHARE_ID.test(String(id)) || !Object.hasOwn(index.files, id)) fail('fileshare_not_found', 'Shared file not found.', 404);
    return index.files[id];
  }
  describe(record) {
    // A remote entry is indexed metadata only: there are no local bytes to stat.
    if (record.source === 'remote') return { file_id: record.file_id, name: record.name, source: 'remote',
      revision: record.revision, size: record.size, media_type: fileShareMediaType(record.name),
      preview_kind: fileSharePreviewKind(record), available: true, created_at: record.created_at, modified_at: record.modified_at };
    let available = true, size = record.size, modified = record.modified_at;
    try {
      const st = fs.lstatSync(record.path);
      if (!st.isFile() || st.isSymbolicLink() || fs.realpathSync(record.path) !== record.path) throw new Error('replaced');
      size = st.size; modified = st.mtime.toISOString();
    } catch { available = false; }
    return { file_id: record.file_id, name: record.name, source: record.source,
      revision: record.revision, size, media_type: fileShareMediaType(record.name),
      preview_kind: fileSharePreviewKind(record), available, created_at: record.created_at, modified_at: modified };
  }
  list() { return Object.values(this.load().files).map(record => this.describe(record)).sort((a,b) => b.created_at.localeCompare(a.created_at)); }
  total(index) { return this.storageUsage(index).uploaded_bytes; }
  addRecord(record) {
    const index = this.load();
    if (Object.keys(index.files).length >= 10000) fail('fileshare_limit', 'The file library is full.', 413);
    if (this.maxTotalBytes !== null && record.source === 'upload' && this.total(index) + record.size > this.maxTotalBytes) fail('fileshare_quota_exceeded', 'The shared storage limit has been reached.', 413);
    index.files[record.file_id] = record;
    this.save(index);
    return this.describe(record);
  }
  async upload(source, { name, size: declaredSize, id:requestedId, prepareRecord, commitRecord } = {}) {
    const safeName = filename(name);
    this.recover();
    const index = this.load();
    this.committedUploadBytes = this.total(index);
    if (this.activeUploads >= 4) fail('fileshare_busy', 'Too many uploads are active. Try again shortly.', 429);
    if (Number(declaredSize) > this.maxFileBytes) fail('fileshare_too_large', 'This file exceeds the upload limit.', 413);
    this.initialize();
    const id=requestedId||crypto.randomUUID(),temporary=path.join(this.stagingRoot,crypto.randomUUID());
    if(!FILESHARE_ID.test(id)||index.files[id]||fs.existsSync(path.join(this.blobRoot,id)))fail('fileshare_conflict','Upload identity is already in use.',409);
    const target = path.join(this.blobRoot, id);
    let handle, bytes = 0, published = false;
    this.activeFiles.add(temporary);
    this.activeFiles.add(target);
    this.activeUploads++;
    try {
      handle = await fs.promises.open(temporary, 'wx', 0o600);
      // Async disk writes apply backpressure; the entire upload is never buffered.
      for await (const chunk of source) {
        bytes += chunk.length;
        this.inflightBytes += chunk.length;
        if (bytes > this.maxFileBytes) fail('fileshare_too_large', 'This file exceeds the upload limit.', 413);
        if (this.maxTotalBytes !== null && this.committedUploadBytes + this.recoveryReservedBytes + this.inflightBytes > this.maxTotalBytes) fail('fileshare_quota_exceeded', 'The shared storage limit has been reached.', 413);
        await handle.writeFile(chunk);
      }
      if (declaredSize !== undefined && Number(declaredSize) !== bytes) fail('fileshare_upload_incomplete', 'The file upload did not finish.', 400);
      await handle.sync(); await handle.close();
      const timestamp = new Date().toISOString();
      const record={file_id:id,source:'upload',path:target,name:safeName,size:bytes,revision:1,created_at:timestamp,modified_at:timestamp};
      prepareRecord?.(record);
      if(fs.existsSync(target))fail('fileshare_conflict','Upload identity is already in use.',409);
      fs.renameSync(temporary, target);
      const result=commitRecord?commitRecord(record):this.addRecord(record);
      if(result?.file_id!==id)fs.rmSync(target,{force:true});
      published = true;
      return result;
    } finally {
      this.inflightBytes -= bytes;
      this.activeUploads--;
      this.activeFiles.delete(temporary);
      this.activeFiles.delete(target);
      if (handle) await handle.close().catch(() => {});
      fs.rmSync(temporary, { force:true });
      if(!published){let keep=true;try{const durable=this.load();keep=durable.files[id]?.path===target||Object.values(durable.library?.pending||{}).some(row=>row.file_id===id&&row.prepared);}catch{/* Keep uncertain bytes until state can be read. */}if(!keep)fs.rmSync(target,{force:true});}
    }
  }
  reference(localPath) {
    const value = String(localPath || '');
    if (!path.isAbsolute(value) || value.length > 4096) fail('fileshare_path_invalid', 'Select a file on the Workbench host.');
    let canonical, st;
    try {
      if (fs.lstatSync(value).isSymbolicLink()) throw new Error('symlink');
      canonical = fs.realpathSync(value); st = fs.statSync(canonical);
      if (!st.isFile()) throw new Error('not a file');
    } catch { fail('fileshare_unavailable', 'The selected host file is unavailable.', 404); }
    const previous = Object.values(this.load().files).find(r => r.source === 'reference' && r.path === canonical);
    if (previous) return this.describe(previous);
    return this.addRecord({ file_id:crypto.randomUUID(), name:filename(path.basename(canonical)), path:canonical,
      source:'reference', size:st.size, revision:1, created_at:new Date().toISOString(), modified_at:st.mtime.toISOString() });
  }
  update(id, { expected_revision, name, path: replacementPath } = {}) {
    const index = this.load(), record = this.record(id, index);
    this.checkRevision(record, expected_revision);
    if (name !== undefined) record.name = filename(name);
    if (replacementPath !== undefined) {
      if (record.source !== 'reference' || !path.isAbsolute(replacementPath)) fail('fileshare_path_invalid', 'Only a host reference can be relocated.');
      try {
        if (fs.lstatSync(replacementPath).isSymbolicLink()) throw new Error('symlink');
        const canonical = fs.realpathSync(replacementPath), st = fs.statSync(canonical);
        if (!st.isFile()) throw new Error('not file');
        record.path = canonical; record.size = st.size; record.modified_at = st.mtime.toISOString();
      } catch { fail('fileshare_unavailable', 'The selected host file is unavailable.', 404); }
    }
    if(record.content_revision!==undefined)record.content_revision++;
    record.revision++; this.save(index); return this.describe(record);
  }
  checkRevision(record, revision) {
    if (!Number.isSafeInteger(revision)) fail('fileshare_revision_required', 'Refresh the file before changing it.', 428);
    if (record.revision !== revision) fail('fileshare_conflict', 'This file was changed on another device. Refresh and try again.', 409);
  }
  remove(id, revision) {
    const index = this.load(), record = this.record(id, index);
    this.checkRevision(record, revision);
    delete index.files[id]; this.save(index);
    // Reference removal never deletes or edits its original.
    if (record.source === 'upload'&&!Object.values(index.files).some(other=>other.path===record.path)) fs.rmSync(record.path, { force:true });
  }
  open(id) {
    const record = this.record(id);
    if (record.source === 'remote') fail('fileshare_source_remote', 'This entry lives on another instance; stream it through the proxy.', 409);
    let fd;
    try {
      if (!fs.lstatSync(record.path).isFile() || fs.lstatSync(record.path).isSymbolicLink()
        || fs.realpathSync(record.path) !== record.path) throw new Error('replaced');
      fd = fs.openSync(record.path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) throw new Error('not file');
      return { record, fd, stat };
    } catch {
      if (fd !== undefined) fs.closeSync(fd);
      fail('fileshare_unavailable', 'The original file is no longer available. Relocate it on the host.', 404);
    }
  }
}
