import crypto from 'node:crypto';
import fs from 'node:fs';
import express from 'express';
import JSZip from 'jszip';
import sharp from 'sharp';
import { FileShareError, FileShareStore } from './fileshare_store.js';
import { createLocalWorkbenchRequestGuard } from './local_workbench_request.js';
import { fileShareMediaType, fileSharePreviewKind, fileShareAccessBase, FILESHARE_ZIP_MAX_FILES, FILESHARE_ZIP_MAX_BYTES } from '../shared/fileshare_contract.js';
import { fileShareValidator, fileShareCacheHeaders, fileShareNotModified } from './fileshare_cache.js';
import { generateFileSharePreview, FILESHARE_PREVIEW_LIMITS } from './fileshare_preview.js';
import { FileLibraryUploads } from './fileshare_resumable.js';
import { FileLibraryStore } from './fileshare_library_store.js';
import { installFileLibraryRoutes, libraryFilters, libraryConnections } from './fileshare_library_routes.js';
import { createRemoteSource } from './fileshare_remote_source.js';

// The library inlines only what it can preview, and every inlined body stays sandboxed: a hostile
// document must not run as the Workbench origin. Indexed entries reuse both rules verbatim.
const INLINE_PREVIEW_KINDS = new Set(['image', 'audio', 'video', 'pdf', 'text']);
const INLINE_SANDBOX_CSP = "sandbox; default-src 'none'; media-src 'self'; style-src 'unsafe-inline';";
// An indexed image keeps no local bytes and a list must not pull the original from the other instance,
// so its tile is drawn here: the origin is only asked when the user opens, plays or downloads the file.
const INDEXED_THUMBNAIL = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" width="40" height="40">'
  + '<rect width="40" height="40" rx="6" fill="#e9edf1"/>'
  + '<path d="M9 27l7-8 5 5 4-4 6 7z" fill="#9aa7b4"/>'
  + '<circle cx="14" cy="13" r="2.6" fill="#9aa7b4"/></svg>', 'utf8');

export function directFileShareHostRequest(req) {
  const remote = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  return ['127.0.0.1', '::1'].includes(remote)
    && !['forwarded','x-forwarded-for','x-forwarded-host','x-forwarded-proto','x-real-ip'].some(key => req.get(key));
}
function errorResponse(res, error) {
  if (res.headersSent || res.destroyed) return;
  res.set('Cache-Control','no-store').set('Pragma','no-cache');
  const known = error instanceof FileShareError;
  res.status(known ? error.status : 500).json({ ok:false,
    error_code:known ? error.code : 'fileshare_failed',
    error:known ? error.message : 'The file operation could not finish.' });
}
function requireHost(req) {
  if (!directFileShareHostRequest(req)) throw new FileShareError('fileshare_host_only', 'Add or relocate host references from this computer.', 403);
}
function encodedFilename(value) {
  return encodeURIComponent(value).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16));
}
export function fileShareRange(value, size) {
  if (!value) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(value).trim());
  if (!match || (!match[1] && !match[2]) || size === 0) return false;
  let start, end;
  if (!match[1]) { const suffix = Number(match[2]); if (!suffix) return false; start = Math.max(0, size - suffix); end = size - 1; }
  else { start = Number(match[1]); end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1; }
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start <= end && start < size ? { start, end } : false;
}
export function createFileShareRouter({ store = new FileLibraryStore(), env = process.env, previewFile = generateFileSharePreview, registry, gateway, collector, sourceContext } = {}) {
  const configuredBase = String(env.HASHI_WORKBENCH_PUBLIC_BASE_URL || '').trim();
  const publicBase = fileShareAccessBase(configuredBase);
  if (configuredBase && !publicBase) throw new Error('HASHI_WORKBENCH_PUBLIC_BASE_URL must be a non-loopback HTTP(S) URL without credentials.');
  const router = express.Router();
  router.use(createLocalWorkbenchRequestGuard());
  const library=store instanceof FileLibraryStore;
  router.use(express.json({ limit:library?'64kb':'32kb' }));
  router.use(express.urlencoded({extended:false, limit:'32kb'}));
  if(library)installFileLibraryRoutes(router,{store,registry,gateway,collector,sourceContext,errorResponse,requireHost});
  router.get('/', (req,res) => {
    try { res.json({ ok:true, ...(library?{library_version:1,...store.query(libraryFilters(req.query,registry)),uploads:new FileLibraryUploads(store).list(),connections:libraryConnections(registry)}: {files:store.list()}), host_references:directFileShareHostRequest(req),
      public_base_url:publicBase, storage:store.storageUsage(),
      limits:{ file_bytes:store.maxFileBytes, storage_bytes:store.maxTotalBytes } }); }
    catch (error) { errorResponse(res,error); }
  });
  router.post('/files', async (req,res) => {
    const timer = setTimeout(() => req.destroy(), 30 * 60 * 1000);
    timer.unref();
    try {
      if (!req.is('application/octet-stream')) throw new FileShareError('fileshare_upload_type', 'Upload file bytes as application/octet-stream.', 415);
      let name;
      try { name = decodeURIComponent(req.get('x-file-name') || ''); }
      catch { throw new FileShareError('fileshare_name_invalid', 'The file name is invalid.'); }
      const size = req.get('content-length');
      const file = await store.upload(req, { name, size:size === undefined ? undefined : Number(size) });
      res.status(201).json({ ok:true, file });
    } catch (error) { errorResponse(res,error); }
    finally { clearTimeout(timer); }
  });
  router.post('/references', (req,res) => {
    try { requireHost(req); res.status(201).json({ ok:true, file:store.reference(req.body?.path) }); }
    catch (error) { errorResponse(res,error); }
  });
  router.get('/files/:id', (req,res) => {
    try { res.json({ok:true,file:library?store.detail(req.params.id):store.describe(store.record(req.params.id))}); }
    catch(error) { errorResponse(res,error); }
  });
  router.get('/files/:id/host-path', (req,res) => {
    let opened;
    try { requireHost(req); opened = store.open(req.params.id); res.json({ok:true,path:opened.record.path}); }
    catch(error) { errorResponse(res,error); }
    finally { if (opened) fs.closeSync(opened.fd); }
  });
  router.patch('/files/:id', (req,res) => {
    try {
      if (req.body?.path !== undefined) requireHost(req);
      res.json({ ok:true, file:store.update(req.params.id, req.body) });
    } catch (error) { errorResponse(res,error); }
  });
  router.delete('/files/:id', (req,res) => {
    try { if(library)store.trash(req.params.id, req.body?.expected_revision);else store.remove(req.params.id, req.body?.expected_revision); res.json({ ok:true }); }
    catch (error) { errorResponse(res,error); }
  });
  const remoteSource = createRemoteSource({ registry, gateway });
  // An indexed entry keeps the origin (with its connection binding) in the stored row: resolve that row,
  // never the public description, or the proxy cannot prove which instance holds the bytes.
  // store.record() bypasses the library's own open() gate, so the trash rule is applied here: a row in the
  // trash must be refused before any proxy call or cached reply, exactly as the local paths do.
  const remoteEntry = id => {
    let record;
    try { record = store.record(id); } catch { return null; }
    if (!record || record.source !== 'remote') return null;
    if (record.trashed_at) throw new FileShareError('fileshare_trashed', 'This file is in the trash.', 410);
    return record;
  };
  async function streamRemote(req,res,record,{download}={}) {
    const controller = new AbortController();
    const disconnected = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', disconnected);
    try {
      // A matching validator must not answer before the binding check: rebinding the connection keeps the
      // indexed metadata and its ETag identical while the bytes now live on another instance.
      await remoteSource.locate(record);
      // The row keeps no local stat, so freshness and range limits come from the indexed size.
      const stat = { size: record.size, mtime: new Date(record.modified_at || record.created_at || Date.now()) };
      const etag = fileShareValidator(record, stat);
      fileShareCacheHeaders(res, etag, stat.mtime);
      if (fileShareNotModified(req, etag)) { res.removeListener('close', disconnected); return res.status(304).end(); }
      const ifRange = req.get('if-range');
      // A date is not a strong validator for a mutable host reference: only an exact ETag unlocks a range.
      const range = !ifRange || ifRange === etag ? fileShareRange(req.get('range'), stat.size) : null;
      if (range === false) { res.removeListener('close', disconnected); return res.status(416).set('Content-Range','bytes */' + stat.size).end(); }
      // Same inline allowlist and download intent as local content: anything the library would not
      // preview is fetched as a download so the origin applies its download bound, not the inline one.
      const inline = !download && INLINE_PREVIEW_KINDS.has(fileSharePreviewKind(record));
      const { stream, size, contentType, disposition: sourceDisposition } = await remoteSource.open(
        record, { signal: controller.signal, range, download: !inline });
      // The origin's own policy wins: a file it forces to download is never inlined here.
      const attachment = !inline || /^attachment/i.test(sourceDisposition || '');
      // Same RFC 5987 encoding as local content: a non-ASCII name cannot travel in a quoted filename.
      const disposition = (attachment ? 'attachment' : 'inline') + "; filename*=UTF-8''" + encodedFilename(record.name);
      res.status(range ? 206 : 200).set('Content-Type', contentType).set('X-Content-Type-Options','nosniff')
        .set('Content-Disposition', disposition).set('Accept-Ranges','bytes')
        .set('Content-Security-Policy', INLINE_SANDBOX_CSP);
      if (range) res.set('Content-Range','bytes ' + range.start + '-' + range.end + '/' + stat.size);
      if (req.method === 'HEAD' || size) res.set('Content-Length', String(size));
      if (req.method === 'HEAD' || !size) { stream.destroy(); return res.end(); }
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    } catch (error) { if (!res.headersSent) errorResponse(res, error); else res.destroy(); }
    finally { res.removeListener('close', disconnected); }
  }
  // Indexed documents answer with the same {ok, preview} body as local ones: only the bytes come from the origin.
  async function previewRemote(req,res,record) {
    const controller = new AbortController();
    const disconnected = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', disconnected);
    try {
      // Same rule as content: the binding is proven before any cached answer, so a rebound origin cannot
      // keep serving a 304 for a validator that only describes local metadata.
      await remoteSource.locate(record);
      const page = Number(req.query.page ?? 0);
      if (!/^\d+$/.test(String(req.query.page ?? '0')) || !Number.isSafeInteger(page) || page >= FILESHARE_PREVIEW_LIMITS.pages) throw new FileShareError('fileshare_preview_page','Choose a valid preview page.',400);
      const cell = req.query.cell;
      if (cell !== undefined && (typeof cell !== 'string' || !/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(cell))) throw new FileShareError('fileshare_preview_page','Choose a valid cell.',400);
      const start = req.query.start;
      if (start !== undefined && (typeof start !== 'string' || !/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(start))) throw new FileShareError('fileshare_preview_page','Choose a valid start cell.',400);
      const variant = 'read-only-preview-v1:' + page + (cell ? ':' + cell : '') + (start ? ':s' + start : '');
      const stat = { size: record.size, mtime: new Date(record.modified_at || record.created_at || Date.now()) };
      const etag = fileShareValidator(record, stat, variant);
      if (fileShareNotModified(req, etag)) { res.removeListener('close', disconnected); return res.status(304).end(); }
      if (stat.size > FILESHARE_PREVIEW_LIMITS.sourceBytes) throw new FileShareError('fileshare_preview_limit','This file is too large for an inline preview.',413);
      const bytes = await remoteSource.buffer(record, { signal: controller.signal, limit: FILESHARE_PREVIEW_LIMITS.sourceBytes });
      const preview = await previewFile(bytes, record.name, page, { signal: controller.signal, focus: (cell || start) ? { cell, start } : null });
      // Parsing yields to another thread: a row moved to the trash (or replaced) meanwhile must still win
      // over the derived bytes about to be published, as the local preview path does.
      const current = store.record(record.file_id);
      if (!current || current.trashed_at) throw new FileShareError('fileshare_trashed', 'This file is in the trash.', 410);
      if (fileShareValidator(current, { size: current.size, mtime: new Date(current.modified_at || current.created_at || Date.now()) }, variant) !== etag)
        throw new FileShareError('fileshare_conflict', 'The file changed during preview processing.', 409);
      if (res.destroyed) return;
      fileShareCacheHeaders(res, etag, stat.mtime);
      res.set('X-Content-Type-Options','nosniff').json({ ok: true, preview });
    } catch (error) { if (!res.headersSent) errorResponse(res, error); else res.destroy(); }
    finally { res.removeListener('close', disconnected); }
  }
  router.get('/files/:id/preview', async (req,res) => {
    try { const remote = remoteEntry(req.params.id); if (remote) return previewRemote(req, res, remote); }
    catch (error) { if (!res.headersSent) errorResponse(res, error); else res.destroy(); return; }
    let opened;
    const controller=new AbortController();
    const disconnected=()=>{if(!res.writableEnded)controller.abort();};
    res.on('close',disconnected);
    try {
      const page=Number(req.query.page ?? 0);
      if(!/^\d+$/.test(String(req.query.page ?? '0'))||!Number.isSafeInteger(page)||page>=FILESHARE_PREVIEW_LIMITS.pages)
        throw new FileShareError('fileshare_preview_page','Choose a valid preview page.',400);
      opened=store.open(req.params.id);
      const cell=req.query.cell;
      if(cell!==undefined&&(typeof cell!=='string'||!/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(cell)))throw new FileShareError('fileshare_preview_page','Choose a valid cell.',400);
      const start=req.query.start;
      if(start!==undefined&&(typeof start!=='string'||!/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(start)))throw new FileShareError('fileshare_preview_page','Choose a valid start cell.',400);
      const variant='read-only-preview-v1:'+page+(cell?':'+cell:'')+(start?':s'+start:'');
      const etag=fileShareValidator(opened.record,opened.stat,variant);
      if(fileShareNotModified(req,etag)){
        fileShareCacheHeaders(res,etag,opened.stat.mtime);fs.closeSync(opened.fd);opened=null;
        return res.status(304).end();
      }
      if(opened.stat.size>FILESHARE_PREVIEW_LIMITS.sourceBytes)
        throw new FileShareError('fileshare_preview_limit','This file is too large for an inline preview.',413);
      const bytes=fs.readFileSync(opened.fd),name=opened.record.name;
      fs.closeSync(opened.fd);opened=null;
      const preview=await previewFile(bytes,name,page,{signal:controller.signal,focus:(cell||start)?{cell,start}:null});
      // Parsing yields to another thread: removal, rename and source replacement
      // must still take effect before any derived bytes or validators are sent.
      opened=store.open(req.params.id);
      if(fileShareValidator(opened.record,opened.stat,variant)!==etag)
        throw new FileShareError('fileshare_conflict','The file changed during preview processing.',409);
      const modified=opened.stat.mtime;fs.closeSync(opened.fd);opened=null;
      if(res.destroyed)return;
      fileShareCacheHeaders(res,etag,modified);
      res.set('X-Content-Type-Options','nosniff').json({ok:true,preview});
    }catch(error){if(opened)fs.closeSync(opened.fd);errorResponse(res,error);}
    finally{res.removeListener('close',disconnected);}
  });
  router.get('/files/:id/thumbnail', async (req,res) => {
    let remote;
    try { remote = remoteEntry(req.params.id); }
    catch (error) { return errorResponse(res, error); }
    // A list renders every image row, so this must never stream the original: the tile is local and the
    // bytes are fetched only once the user opens, plays or downloads the entry.
    if (remote) {
      // An indexed image gets a real thumbnail: the bytes come from the instance that holds them and are
      // shrunk here. Only an unreadable or undecodable entry falls back to the generic tile.
      let tile = null;
      try {
        if (fileSharePreviewKind(remote) === 'image' && !(Number(remote.size) > 20 * 1024 ** 2)) {
          const bytes = await remoteSource.buffer(remote, { limit: 20 * 1024 ** 2 });
          tile = await sharp(bytes, { limitInputPixels: 40_000_000 }).rotate()
            .resize(240, 160, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 75 }).toBuffer();
        }
      } catch (error) {
        // An origin nobody can name is refused here too; only a readable-but-unusable body falls back to
        // the stand-in tile (that one carries no private bytes and is revalidated).
        if (error?.code === 'fileshare_source_unverified') return errorResponse(res, error);
        tile = null;
      }
      if (tile) {
        // A tile shrunk from the origin's bytes is a private derivative of a private file: it revalidates on
        // every use exactly like the local thumbnail, so a revoked or rebound origin stops being served.
        const etag = '"' + crypto.createHash('sha256')
          .update(JSON.stringify(['remote-thumbnail-webp-240x160-q75-v1', remote.file_id,
            remote.content_revision ?? remote.revision ?? remote.activity_revision ?? 0, remote.size || 0]))
          .digest('base64url').slice(0, 27) + '"';
        res.set('Cache-Control','private, no-cache, max-age=0, must-revalidate').set('ETag',etag);
        if (fileShareNotModified(req, etag)) { res.status(304).end(); return; }
        res.set('X-Content-Type-Options','nosniff').type('image/webp').set('Content-Length',String(tile.length)).end(tile);
        return;
      }
      // The generic tile stands in while the origin cannot be read, so it must not be cached as if it were
      // the real picture: revalidate every time and answer 304 while the entry is unchanged.
      const fallbackEtag = '"' + crypto.createHash('sha256')
        .update(JSON.stringify(['indexed-placeholder-240x160-v1', remote.file_id])).digest('base64url').slice(0, 27) + '"';
      res.set('Cache-Control','private, no-cache, max-age=0, must-revalidate').set('ETag',fallbackEtag);
      if (fileShareNotModified(req, fallbackEtag)) { res.status(304).end(); return; }
      res.set('X-Content-Type-Options','nosniff').type('image/svg+xml')
        .set('Content-Length',String(INDEXED_THUMBNAIL.length)).end(INDEXED_THUMBNAIL);
      return;
    }
    let opened;
    try {
      opened = store.open(req.params.id);
      if (fileSharePreviewKind(opened.record) !== 'image' || opened.stat.size > 20 * 1024 ** 2) throw new FileShareError('fileshare_preview_unavailable', 'A thumbnail is unavailable.', 415);
      const etag = fileShareValidator(opened.record, opened.stat, 'thumbnail-webp-240x160-q75-v1');
      fileShareCacheHeaders(res, etag, opened.stat.mtime);
      if (fileShareNotModified(req, etag)) {
        fs.closeSync(opened.fd); opened = null;
        return res.status(304).end();
      }
      const bytes = fs.readFileSync(opened.fd);
      fs.closeSync(opened.fd); opened = null;
      const thumbnail = await sharp(bytes, { limitInputPixels:40_000_000 }).rotate()
        .resize(240,160,{ fit:'inside', withoutEnlargement:true }).webp({quality:75}).toBuffer();
      // Sharp yields: recheck removal/revision/source replacement before publishing.
      opened = store.open(req.params.id);
      const current = fileShareValidator(opened.record, opened.stat, 'thumbnail-webp-240x160-q75-v1');
      fs.closeSync(opened.fd); opened = null;
      if (current !== etag) throw new FileShareError('fileshare_conflict','The file changed during thumbnail creation.',409);
      // End explicitly: Express.send would perform another, date-only freshness
      // check and could hide same-second revisions despite our ETag policy.
      res.set('X-Content-Type-Options','nosniff').type('image/webp')
        .set('Content-Length',String(thumbnail.length)).end(thumbnail);
    } catch (error) { if (opened) fs.closeSync(opened.fd); errorResponse(res,error); }
  });
  router.post('/download', async (req,res) => {
    const streams = [];
    let zipStream;
    try {
      let ids = req.body?.file_ids;
      if (typeof req.body?.selection === 'string') {
        try { ids = JSON.parse(req.body.selection); } catch { ids = null; }
      }
      if (!Array.isArray(ids) || !ids.length || ids.length > FILESHARE_ZIP_MAX_FILES || new Set(ids).size !== ids.length) throw new FileShareError('fileshare_selection_invalid', 'The ZIP selection is invalid.');
      const zip = new JSZip(), names = new Set();
      let total = 0;
      for (const id of ids) {
        const remote = remoteEntry(id);
        const opened = remote ? null : store.open(id);
        const record = remote || opened.record, stat = remote ? { size: remote.size } : opened.stat;
        const stream = remote ? (await remoteSource.open(remote, { signal: req.signal, download: true })).stream
          : fs.createReadStream('', { fd: opened.fd, autoClose:true });
        streams.push(stream);
        // Avoid gigantic ZIPs tying up a browser connection indefinitely.
        total += stat.size;
        // JSZip does not produce ZIP64 archives; retain a margin below the 4 GiB boundary.
        if (total > FILESHARE_ZIP_MAX_BYTES) throw new FileShareError('fileshare_too_large', 'Download this selection as individual files.', 413);
        let name = record.name, count = 1;
        while (names.has(name)) name = '(' + count++ + ') ' + record.name;
        names.add(name);
        zip.file(name, stream, { date:new Date(record.modified_at) });
      }
      res.type('application/zip').set('Content-Disposition','attachment; filename="shared-files.zip"');
      zipStream = zip.generateNodeStream({ type:'nodebuffer', streamFiles:true, compression:'STORE' });
      zipStream.on('error', () => { streams.forEach(stream=>stream.destroy()); res.destroy(); });
      res.on('close', () => { zipStream.destroy(); streams.forEach(stream=>stream.destroy()); });
      zipStream.pipe(res);
    } catch (error) { streams.forEach(stream=>stream.destroy()); errorResponse(res,error); }
  });
  router.get('/files/:id/content', (req,res) => {
    { const remote = remoteEntry(req.params.id); if (remote) return streamRemote(req,res,remote,{download:req.query.download === '1'}); }
    let opened;
    try {
      opened = store.open(req.params.id);
      const { record, fd, stat } = opened;
      const mediaType = fileShareMediaType(record.name);
      const inline = INLINE_PREVIEW_KINDS.has(fileSharePreviewKind(record)) && req.query.download !== '1';
      const etag = fileShareValidator(record, stat);
      fileShareCacheHeaders(res, etag, stat.mtime);
      res.set({
        'Content-Type':mediaType, 'Accept-Ranges':'bytes', ETag:etag,
        'Last-Modified':stat.mtime.toUTCString(), 'X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':INLINE_SANDBOX_CSP,
        'Content-Disposition':(inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodedFilename(record.name),
      });
      if (fileShareNotModified(req, etag)) {
        fs.closeSync(fd); opened = null;
        return res.status(304).end();
      }
      const ifRange = req.get('if-range');
      // A date is not a strong validator for mutable host references or renames.
      // Fall back to a full response unless If-Range contains the exact ETag.
      const rangeAllowed = !ifRange || ifRange === etag;
      const range = rangeAllowed ? fileShareRange(req.get('range'), stat.size) : null;
      if (range === false) {
        fs.closeSync(fd); opened = null;
        return res.status(416).set('Content-Range','bytes */' + stat.size).end();
      }
      const start = range?.start || 0, end = range?.end ?? stat.size - 1;
      res.status(range ? 206 : 200).set('Content-Length', String(range ? end - start + 1 : stat.size));
      if (range) res.set('Content-Range','bytes ' + start + '-' + end + '/' + stat.size);
      if (req.method === 'HEAD' || stat.size === 0) { fs.closeSync(fd); opened = null; return res.end(); }
      const stream = fs.createReadStream('', { fd, start, end, autoClose:true });
      opened = null;
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      return stream.pipe(res);
    } catch (error) { if (opened) fs.closeSync(opened.fd); errorResponse(res,error); }
  });
  router.use((error,_req,res,_next)=>{if(error?.type==='entity.too.large')return errorResponse(res,new FileShareError('fileshare_request_too_large','Reduce the selection or text size.',413));if(error?.type==='entity.parse.failed')return errorResponse(res,new FileShareError('fileshare_request_invalid','The request is not valid JSON.',400));return errorResponse(res,error);});
  return router;
}
