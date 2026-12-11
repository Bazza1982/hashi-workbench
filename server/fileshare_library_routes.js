import { FileShareError } from './fileshare_store.js';
import { retryLibraryCopy } from './getfile_library.js';
import { FileLibraryUploads } from './fileshare_resumable.js';
import { configureFileLibraryProcessing } from './fileshare_library_processor.js';
const fail=(code,status=400)=>{throw new FileShareError(code,code,status);};
export function libraryFilters(query,registry) {
  if(!Object.keys(query||{}).length)return scoped({},registry);
  if(Object.keys(query).some(key=>key!=='filter')||typeof query.filter!=='string'||query.filter.length>16000)fail('fileshare_request_invalid');
  try{return scoped(JSON.parse(query.filter),registry);}catch{fail('fileshare_request_invalid');}
}
// The library follows the machine this browser is running on: a caller that does
// not ask for a specific source gets the active connection, and switching
// instances switches the list immediately instead of showing every machine.
function scoped(filters,registry) {
  if(filters&&typeof filters==='object'&&!Array.isArray(filters)&&filters.connection_id===undefined){
    const active=registry?.active?.()?.id;if(active)filters.connection_id=active;
  }
  return filters;
}
// The active connection is the machine this browser is running on. The library
// reports it so the list follows the instance a person switched to, and so the
// compute target can default to this machine.
export function libraryConnections(registry){
  const active=registry?.active?.()?.id;
  return registry?.list().map(row=>({id:row.id,name:row.display_name||row.id,enabled:row.enabled,active:Boolean(active)&&row.id===active}))||[];
}

export function installFileLibraryRoutes(router,{store,registry,gateway,collector,sourceContext,errorResponse,requireHost}) {
  const uploads=new FileLibraryUploads(store);
  const send=action=>async(req,res)=>{try{res.set('Cache-Control','no-store');res.json({ok:true,...await action(req,res)});}catch(error){errorResponse(res,error);}};
  const connections=()=>libraryConnections(registry);
  router.get('/library',send(req=>({...store.query(libraryFilters(req.query,registry)),library_version:1,
    uploads:uploads.list(),connections:connections()})));
  router.get('/library/status',send(()=>{const state=store.query({limit:1});return {settings:state.settings,sync:state.sync,uploads:uploads.list(),connections:connections()};}));
  router.patch('/library/settings',send(req=>{
    if(!req.body?.change||typeof req.body.change!=='object')fail('fileshare_request_invalid');
    const change=req.body.change;
    const settings=registry?configureFileLibraryProcessing(store,registry,change,req.body.expected_revision):store.settings(change,req.body.expected_revision);
    collector?.wake?.();return {settings:{...settings,processing_binding:undefined}};
  }));
  router.post('/library/retry-copy',send(req=>retryLibraryCopy({fileId:req.body?.file_id,store,registry,gateway})));
  router.post('/library/batch',send(req=>({results:store.batch(req.body)})));
  router.post('/library/folders',send(req=>({folder:store.folder(req.body)})));
  router.post('/library/views',send(req=>({view:store.savedView(req.body)})));
  router.patch('/files/:id/metadata',send(req=>({file:store.organize(req.params.id,req.body)})));
  router.post('/files/:id/restore',send(req=>({file:store.restore(req.params.id,req.body?.expected_revision)})));
  router.delete('/files/:id/permanent',send(req=>{
    if(req.body?.confirm!==req.params.id)fail('fileshare_confirmation_required');
    return store.purge(req.params.id,req.body?.expected_revision);
  }));
  router.post('/files/:id/retry-index',send(req=>{const file=store.retryContent(req.params.id,req.body?.expected_revision);collector?.wake?.();return {file};}));
  router.get('/files/:id/text',send(req=>{
    const file=store.detail(req.params.id);if(file.trashed_at)fail('fileshare_trashed',410);
    const offset=Number(req.query.offset||0);
    if(!Number.isSafeInteger(offset)||offset<0)fail('fileshare_request_invalid');
    let locator;
    if(req.query.locator!==undefined){if(typeof req.query.locator!=='string'||req.query.locator.length>2048)fail('fileshare_request_invalid');try{locator=JSON.parse(req.query.locator);}catch{fail('fileshare_request_invalid');}}
    const segments=store.content(req.params.id,{offset,limit:100,locator});return {segments,offset:segments.offset??offset};
  }));
  router.get('/files/:id/source/:key',send(async req=>{
    if(!sourceContext)fail('fileshare_source_unavailable',503);
    const file=store.detail(req.params.id),origin=file.origins.find(row=>row.source_key===req.params.key);
    if(!origin?.session_id||file.trashed_at)fail('fileshare_source_unavailable',404);
    return {source:await sourceContext(origin)};
  }));
  router.post('/files/:id/save-copy',send(async req=>{
    requireHost(req);const file=store.record(req.params.id);
    if(file.source!=='reference')fail('fileshare_request_invalid');
    store.checkRevision(file,req.body?.expected_revision);
    return {file:await store.saveReferenceCopy(req.params.id)};
  }));
  router.get('/uploads',send(()=>({uploads:uploads.list()})));
  router.post('/uploads',send(req=>({upload:uploads.begin(req.body)})));
  router.get('/uploads/:id',send(req=>({upload:uploads.get(req.params.id)})));
  router.put('/uploads/:id',send(async req=>{
    if(!req.is('application/octet-stream'))fail('fileshare_upload_type',415);
    const raw=req.get('x-upload-offset');if(!/^\d+$/.test(String(raw)))fail('fileshare_upload_invalid');
    const timer=setTimeout(()=>req.destroy(),120000);timer.unref();
    try{return {upload:await uploads.chunk(req.params.id,Number(raw),req.get('x-chunk-sha256'),req)};}finally{clearTimeout(timer);}
  }));
  router.post('/uploads/:id/complete',send(req=>uploads.complete(req.params.id)));
  router.delete('/uploads/:id',send(req=>({upload:uploads.cancel(req.params.id)})));
  return {uploads};
}
