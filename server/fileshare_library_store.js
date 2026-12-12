import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { FILESHARE_ID, fileShareMediaType, fileSharePreviewKind } from '../shared/fileshare_contract.js';
import { FileShareStore, FileShareError } from './fileshare_store.js';
import { FileLibraryContent } from './fileshare_library_content.js';

export const FILE_LIBRARY_SOURCE_TEXT_LIMIT = 200000;

const fail=(code,status=400)=>{throw new FileShareError(code,code,status);};
const text=(value,max=512)=>typeof value==='string'&&value.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)?value:fail('fileshare_request_invalid');
const identity=value=>typeof value==='string'&&value.length>0&&value.length<=512&&!/[\u0000-\u001f\u007f]/u.test(value)&&!['__proto__','prototype','constructor'].includes(value)?value:fail('fileshare_source_invalid');
const collectionId=value=>typeof value==='string'&&FILESHARE_ID.test(value)?value:fail('fileshare_request_invalid');
const date=value=>{
  if(typeof value!=='string'||!/(Z|[+-]\d{2}:?\d{2})$/i.test(value)||!Number.isFinite(Date.parse(value)))fail('fileshare_date_invalid');
  return new Date(value).toISOString();
};
const words=value=>[...new Set(text(String(value||''),512).trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean))].slice(0,32);
const list=(value,max=64)=>Array.isArray(value)&&value.length<=max?[...new Set(value.map(item=>identity(item)))]:fail('fileshare_request_invalid');
const publicOrigin=origin=>Object.fromEntries(Object.entries(origin).filter(([key])=>!['binding','text'].includes(key)));
export function librarySource(raw) {
  if(!raw||!['sent','received'].includes(raw.direction))fail('fileshare_source_invalid');
  const source={};
  for(const key of ['instance_id','connection_id','agent_id','agent_identity','session_id','message_id','attachment_id'])source[key]=identity(raw[key]);
  Object.assign(source,{agent_name:text(raw.agent_name||raw.agent_id,240),direction:raw.direction,
    timestamp:date(raw.timestamp),original_timestamp:text(raw.original_timestamp||raw.timestamp,80),filename:text(raw.filename||'attachment',240),text:text(raw.text||'',FILE_LIBRARY_SOURCE_TEXT_LIMIT),
    ...(raw.duration_ms!==undefined?{duration_ms:Number(raw.duration_ms)}:{}),
    ...(Number.isSafeInteger(raw.size_bytes)&&raw.size_bytes>=0?{size_bytes:raw.size_bytes}:{}),binding:text(raw.binding||'',1024)});
  if(raw.sha256){if(typeof raw.sha256!=='string'||!/^[a-f0-9]{64}$/i.test(raw.sha256))fail('fileshare_source_invalid');source.sha256=raw.sha256.toLowerCase();}
  source.source_key=crypto.createHash('sha256').update(JSON.stringify([source.instance_id,source.session_id,source.message_id,source.attachment_id])).digest('hex');
  return source;
}
const metadata=record=>({
  original_name:record.original_name||record.name,favorite:record.favorite===true,tags:record.tags||[],folders:record.folders||[],
  notes:record.notes||'',origins:(record.origins||[]).map(publicOrigin),last_viewed_at:record.last_viewed_at||null,
  activity_revision:record.activity_revision||0,playback_position:record.playback_position||0,trashed_at:record.trashed_at||null,purge_at:record.purge_at||null,
  content_status:record.content_status||'pending',content_error:record.content_error||null,
  duration_ms:record.duration_ms||null,version_group:record.version_group||null,
});
function state(index) {
  index.library??={version:1,revision:0,pending:{},tombstones:{},folders:{},views:{},sync:{},settings:{content_paused:true,trash_days:30}};
  const value=index.library;
  if(value.version!==1||!['pending','tombstones','folders','views','sync','settings'].every(key=>value[key]&&typeof value[key]==='object'&&!Array.isArray(value[key])))
    fail('fileshare_state_unreadable',500);
  value.uploads??={};value.aliases??={};value.retired_ids??={};
  delete value.settings.capture_paused;delete value.settings.capture_connections;
  value.settings.media_processing??=false;value.settings.allow_compute??=false;
  value.settings.processing_connection_id??=null;
  return value;
}
/** Extends the existing File Share state owner; no second catalogue writer. */
export class FileLibraryStore extends FileShareStore {
  constructor(options={}) { super(options);this.contentIndex=new FileLibraryContent(this.root);this.retaining=new Map(); }
  close() {} // SQLite handles are bounded to each operation.
  resolveId(id,index=this.load()) {collectionId(id);let current=id;for(let depth=0;state(index).aliases[current];depth++){if(depth>4)fail('fileshare_state_unreadable',500);current=collectionId(state(index).aliases[current]);}return current;}
  record(id,index=this.load()) {return super.record(this.resolveId(id,index),index);}
  remove(id,revision) {return super.remove(this.resolveId(id),revision);}
  batch({action,items,change={}}={}) {
    if(!['organize','trash','restore','retry_index'].includes(action)||!Array.isArray(items)||items.length<1||items.length>200)fail('fileshare_request_invalid');
    const index=this.load(),library=state(index),seen=new Set(),results=[];
    for(const item of items) {
      try {
        collectionId(item?.id);if(seen.has(item.id))fail('fileshare_request_invalid');seen.add(item.id);
        const found=this.findAny(index,item.id),record=structuredClone(found.record);this.checkRevision(record,item.expected_revision);
        if(action==='organize'){if(found.pending)fail('fileshare_unavailable',409);this.organizeRecord(record,change,library);}
        if(action==='retry_index'){if(found.pending||record.trashed_at)fail('fileshare_unavailable',409);record.content_status='pending';record.content_error=null;}
        if(action==='trash'){record.trashed_at=new Date().toISOString();record.purge_at=new Date(Date.now()+library.settings.trash_days*86400000).toISOString();}
        if(action==='restore'){if(!record.trashed_at)fail('fileshare_not_trashed',409);delete record.trashed_at;delete record.purge_at;if(found.pending){delete record.attempt_at;delete record.error_code;}}
        if(action==='organize')this.bumpOrganization(record,change);else record.revision++;
        if(found.pending)library.pending[found.key]=record;else index.files[record.file_id]=record;
        if(['trash','restore'].includes(action))for(const origin of found.pending?[record.origin]:record.origins||[])if(action==='trash')library.tombstones[origin.source_key]=record.trashed_at;else delete library.tombstones[origin.source_key];
        results.push({id:item.id,ok:true,file:found.pending?this.pendingDescription(record):this.describe(record)});
      }catch(error){results.push({id:item?.id,ok:false,error_code:error instanceof FileShareError?error.code:'fileshare_failed'});}
    }
    if(results.some(row=>row.ok))this.save(index);return results;
  }
  detail(id) {const index=this.load(),{record,pending}=this.findAny(index,id);return pending?this.pendingDescription(record):this.describe(record);}
  retryContent(id,revision) {const index=this.load(),record=this.record(id,index);this.checkRevision(record,revision);if(record.trashed_at)fail('fileshare_trashed',410);record.content_status='pending';record.content_error=null;record.revision++;this.save(index);return this.describe(record);}
  storageUsage(index) {
    const usage=super.storageUsage(index);let derived_bytes=0,index_bytes=0;
    for(const name of ['content.sqlite','content.sqlite-wal','content.sqlite-shm']){const value=this.root+'/'+name;if(fs.existsSync(value)){const stat=fs.lstatSync(value);if(stat.isSymbolicLink()||!stat.isFile())fail('fileshare_state_unreadable',500);derived_bytes+=stat.size;}}
    if(fs.existsSync(this.indexPath))index_bytes=fs.statSync(this.indexPath).size;
    return {...usage,derived_bytes,index_bytes,managed_bytes:usage.managed_bytes+derived_bytes+index_bytes};
  }
  recover() {const usage=super.recover();this.recoveryReservedBytes+=usage.derived_bytes+usage.index_bytes;return usage;}
  load() { const index=super.load();if(index.library)state(index);for(const row of Object.values(index.files))row.content_revision??=row.revision;return index; }
  addRecord(record) { return super.addRecord({...record,content_revision:record.content_revision??1,original_name:record.original_name||record.name}); }
  describe(record) { return {...super.describe(record),...metadata(record),retention:record.source==='reference'?'reference':record.source==='remote'?'indexed':'retained'}; }
  open(id) { if(this.record(id).trashed_at)fail('fileshare_trashed',410);return super.open(id); }
  pendingDescription(record) {
    return {file_id:record.file_id,name:record.origin.filename,original_name:record.origin.filename,revision:record.revision,
      source:'chat',preview_kind:fileSharePreviewKind({name:record.origin.filename}),media_type:fileShareMediaType(record.origin.filename),size:record.origin.size_bytes||0,available:false,
      created_at:record.origin.timestamp,modified_at:record.origin.timestamp,...metadata({...record,name:record.origin.filename,origins:[record.origin]}),
      retention:record.error_code==='fileshare_not_found'?'missing':'waiting',retention_error:record.error_code||null};
  }
  discoverBatch(raw) {
    if(!Array.isArray(raw)||raw.length>800)fail('fileshare_source_invalid');
    const origins=raw.map(librarySource),index=this.load(),library=state(index),known=new Map();
    for(const row of Object.values(index.files))for(const origin of row.origins||[])known.set(origin.source_key,row);
    let changed=false;const files=[];
    for(const origin of origins){if(library.tombstones[origin.source_key])continue;const existing=known.get(origin.source_key);if(existing){files.push(this.describe(existing));continue;}
      let pending=library.pending[origin.source_key];if(!pending){library.pending[origin.source_key]=pending={file_id:crypto.randomUUID(),revision:1,origin};changed=true;}files.push(this.pendingDescription(pending));}
    if(changed)this.save(index);return files;
  }
  discover(raw) {
    const origin=librarySource(raw),index=this.load(),library=state(index);
    if(library.tombstones[origin.source_key])return null;
    const existing=Object.values(index.files).find(row=>(row.origins||[]).some(item=>item.source_key===origin.source_key));
    if(existing)return this.describe(existing);
    let pending=library.pending[origin.source_key];
    if(!pending){pending={file_id:crypto.randomUUID(),revision:1,origin};library.pending[origin.source_key]=pending;this.save(index);}
    return this.pendingDescription(pending);
  }
  commitUploadRecord(created,sha,origin,{pendingKey,check=()=>{}}={}) {
    check();const index=this.load(),library=state(index);
    if(pendingKey&&(library.tombstones[pendingKey]||!library.pending[pendingKey]||library.pending[pendingKey].trashed_at))return null;
    if(origin.sha256&&origin.sha256!==sha||origin.size_bytes!==undefined&&origin.size_bytes!==created.size)fail('fileshare_copy_mismatch',409);
    const same=Object.values(index.files).find(row=>row.source==='upload'&&row.sha256===sha&&!row.trashed_at);
    if(!same&&Object.keys(index.files).length>=10000)fail('fileshare_limit',413);
    const record=same||{...created,revision:pendingKey?(library.pending[pendingKey].revision+1):created.revision,original_name:created.name,sha256:sha,content_revision:1,content_status:'pending',origins:[]};
    record.origins??=[];if(!record.origins.some(row=>row.source_key===origin.source_key)){record.origins.push(origin);if(same)record.revision++;}
    record.duration_ms??=origin.duration_ms;index.files[record.file_id]=record;
    if(pendingKey){if(record.file_id!==created.file_id)library.aliases[created.file_id]=record.file_id;delete library.pending[pendingKey];}this.save(index);return this.describe(record);
  }
  /** Index an attachment by metadata only: no bytes are fetched and none are copied. */
  indexOrigin(origin, { check = () => {} } = {}) {
    check(); this.initialize(); const index = this.load(), library = state(index);
    if (library.tombstones[origin.source_key]) return null;
    const existing = Object.values(index.files).find(row => (row.origins || []).some(item => item.source_key === origin.source_key));
    if (existing && existing.trashed_at) return this.describe(existing);
    const record = existing || { file_id: crypto.randomUUID(), revision: 0, created_at: origin.timestamp, source: 'remote', origins: [] };
    record.name = origin.filename; record.original_name = origin.filename;
    record.size = Number(origin.size_bytes) || 0;
    record.media_type = fileShareMediaType(origin.filename);
    record.preview_kind = fileSharePreviewKind(origin.filename);
    record.modified_at = origin.timestamp;
    if (origin.sha256) record.sha256 = origin.sha256;
    if (origin.duration_ms !== undefined) record.duration_ms = origin.duration_ms;
    if (!(record.origins || []).some(item => item.source_key === origin.source_key)) (record.origins || (record.origins = [])).push(origin);
    record.revision += 1;
    index.files[record.file_id] = record;
    delete library.pending[origin.source_key];
    this.save(index);
    return this.describe(record);
  }
  async retain(raw,source,{check=()=>{}}={}) {
    const origin=librarySource(raw),key=origin.source_key;
    if(this.retaining.has(key)){source.destroy?.();return this.retaining.get(key);}
    const initial=this.discover(origin);
    if(!initial||initial.retention==='retained'){source.destroy?.();return initial;}
    const task=(async()=>{
      try {
        check();const pending=state(this.load()).pending[key],target=path.join(this.blobRoot,pending.file_id);
        if(fs.existsSync(target)) {
          const prepared=pending.prepared,stat=fs.lstatSync(target);
          if(!prepared||!stat.isFile()||stat.isSymbolicLink()||stat.size!==prepared.size)fail('fileshare_copy_mismatch',409);
          const digest=crypto.createHash('sha256');
          for await(const chunk of fs.createReadStream(target)){check();digest.update(chunk);}
          if(digest.digest('hex')!==prepared.sha256)fail('fileshare_copy_mismatch',409);
          const result=this.commitUploadRecord({...prepared,file_id:pending.file_id,path:target,source:'upload',name:origin.filename,revision:1},prepared.sha256,origin,{pendingKey:key,check});
          if(result?.file_id!==pending.file_id)fs.rmSync(target,{force:true});source.destroy?.();return result;
        }
        const digest=crypto.createHash('sha256');let sha;
        const hashed=Readable.from((async function*(){for await(const chunk of source){check();digest.update(chunk);yield chunk;}})());
        return await super.upload(hashed,{name:origin.filename,id:pending.file_id,prepareRecord:created=>{
          check();sha=digest.digest('hex');const index=this.load(),current=state(index).pending[key];
          if(!current||current.trashed_at)fail('fileshare_trashed',410);
          if(origin.sha256&&origin.sha256!==sha||origin.size_bytes!==undefined&&origin.size_bytes!==created.size)fail('fileshare_copy_mismatch',409);
          current.prepared={sha256:sha,size:created.size,created_at:created.created_at,modified_at:created.modified_at};this.save(index);
        },commitRecord:created=>this.commitUploadRecord(created,sha,origin,{pendingKey:key,check})});
      } catch(error) {
        const index=this.load(),pending=state(index).pending[key];
        if(pending?.trashed_at)return null;
        if(pending){pending.error_code=String(error.code||'fileshare_source_unavailable').slice(0,120);pending.attempt_at=new Date().toISOString();this.save(index);}
        throw error;
      }
    })();
    this.retaining.set(key,task);try{return await task;}finally{this.retaining.delete(key);}
  }
  async upload(source,options={}) {
    const digest=crypto.createHash('sha256');
    const hashed=Readable.from((async function*(){for await(const chunk of source){digest.update(chunk);yield chunk;}})());
    return super.upload(hashed,{...options,commitRecord:created=>this.commitUploadRecord(created,digest.digest('hex'),{
      source_key:'manual:'+created.file_id,direction:'manual',timestamp:created.created_at,filename:created.name,
    })});
  }
  async saveReferenceCopy(id) {
    const opened=this.open(id);if(opened.record.source!=='reference'){fs.closeSync(opened.fd);fail('fileshare_request_invalid');}
    return this.upload(fs.createReadStream('',{fd:opened.fd,autoClose:true}),{name:opened.record.original_name||opened.record.name,size:opened.stat.size});
  }
  update(id,body={}) {
    const index=this.load(),record=this.record(id,index);
    if(!record.original_name){record.original_name=record.name;this.save(index);}
    return super.update(id,body);
  }
  organize(id,body={}) {
    const index=this.load(),record=this.record(id,index),library=state(index);this.checkRevision(record,body.expected_revision);
    this.organizeRecord(record,body,library);this.bumpOrganization(record,body);this.save(index);return this.describe(record);
  }
  bumpOrganization(record,body) {const activity=Object.keys(body).every(key=>['expected_revision','expected_activity_revision','last_viewed_at','playback_position'].includes(key));if(activity)record.activity_revision=(record.activity_revision||0)+1;else record.revision++;}
  organizeRecord(record,body,library) {
    const allowed=['expected_revision','expected_activity_revision','favorite','tags','folders','add_tags','remove_tags','add_folders','remove_folders','notes','last_viewed_at','playback_position','version_group'];
    if(Object.keys(body).some(key=>!allowed.includes(key)))fail('fileshare_request_invalid');
    if(record.trashed_at)fail('fileshare_trashed',410);
    if(body.expected_activity_revision!==undefined&&body.expected_activity_revision!==(record.activity_revision||0))fail('fileshare_conflict',409);
    if(body.favorite!==undefined){if(typeof body.favorite!=='boolean')fail('fileshare_request_invalid');record.favorite=body.favorite;}
    if(body.tags!==undefined)record.tags=list(body.tags,32).map(value=>text(value,80));
    if(body.folders!==undefined){record.folders=list(body.folders);if(record.folders.some(id=>!library.folders[id]))fail('fileshare_folder_missing',404);}
    for(const key of ['tags','folders']) {
      const add=body['add_'+key],remove=body['remove_'+key];
      if(add!==undefined||remove!==undefined){const additions=add===undefined?[]:list(add,key==='tags'?32:64),removed=remove===undefined?[]:list(remove,key==='tags'?32:64);
        if(key==='folders'&&additions.some(id=>!library.folders[id]))fail('fileshare_folder_missing',404);
        record[key]=list([...new Set([...(record[key]||[]).filter(value=>!removed.includes(value)),...additions])],key==='tags'?32:64);if(key==='tags')record[key]=record[key].map(value=>text(value,80));}
    }
    if(body.notes!==undefined)record.notes=text(body.notes,8000);
    if(body.last_viewed_at!==undefined)record.last_viewed_at=date(body.last_viewed_at);
    if(body.playback_position!==undefined){if(!Number.isFinite(body.playback_position)||body.playback_position<0||body.playback_position>8640000)fail('fileshare_request_invalid');record.playback_position=body.playback_position;}
    if(body.version_group!==undefined)record.version_group=body.version_group===null?null:text(body.version_group,128);
  }
  findAny(index,id) {
    id=this.resolveId(id,index);
    if(index.files[id])return {record:index.files[id],pending:false};
    const pair=Object.entries(state(index).pending).find(([,row])=>row.file_id===id);
    if(pair)return {record:pair[1],pending:true,key:pair[0]};
    fail('fileshare_not_found',404);
  }
  trash(id,revision) {
    const index=this.load(),{record,pending}=this.findAny(index,id),library=state(index);this.checkRevision(record,revision);
    record.trashed_at=new Date().toISOString();record.purge_at=new Date(Date.now()+library.settings.trash_days*86400000).toISOString();record.revision++;
    for(const origin of pending?[record.origin]:record.origins||[])library.tombstones[origin.source_key]=record.trashed_at;
    this.save(index);return pending?this.pendingDescription(record):this.describe(record);
  }
  restore(id,revision) {
    const index=this.load(),{record,pending}=this.findAny(index,id),library=state(index);this.checkRevision(record,revision);
    if(!record.trashed_at)fail('fileshare_not_trashed',409);
    delete record.trashed_at;delete record.purge_at;record.revision++;
    if(pending){delete record.attempt_at;delete record.error_code;}
    for(const origin of pending?[record.origin]:record.origins||[])delete library.tombstones[origin.source_key];
    this.save(index);return pending?this.pendingDescription(record):this.describe(record);
  }
  purge(id,revision) {
    const index=this.load(),{record,pending,key}=this.findAny(index,id);this.checkRevision(record,revision);
    if(!record.trashed_at)fail('fileshare_not_trashed',409);
    state(index).retired_ids[record.file_id]=new Date().toISOString();
    if(pending){this.contentIndex.remove(record.file_id);delete state(index).pending[key];this.save(index);const target=path.join(this.blobRoot,record.file_id);if(record.prepared&&!Object.values(index.files).some(row=>row.path===target))fs.rmSync(target,{force:true});}else {
      // Persist the permanent-deletion marker first: the base store reloads the index itself
      // and would otherwise write back a copy without retired_ids.
      this.save(index);super.remove(record.file_id,revision);this.contentIndex.remove(record.file_id);
    }
    return {file_id:id};
  }
  sweepTrash(now=Date.now()) {
    const index=this.load(),records=[...Object.values(index.files),...Object.values(state(index).pending)];
    for(const record of records)if(record.trashed_at&&Date.parse(record.purge_at)<=now){try{this.purge(record.file_id,record.revision);}catch{/* one locked/corrupt record must not stop the sweep */}}
  }
  setContent(id,segments,{status='ready',error_code=null,token}={}) {
    const index=this.load(),record=index.files[id];if(!record||record.trashed_at)return false;
    if(token&&token!==this.contentToken(record))return false;
    if(!['ready','partial','failed','unavailable'].includes(status)||!Array.isArray(segments)||segments.length>10000)fail('fileshare_content_invalid');
    let bytes=0;
    const clean=segments.map(segment=>{
      const value=text(segment.text,2000000);bytes+=Buffer.byteLength(value);if(bytes>2*1024*1024)fail('fileshare_content_limit',413);
      const locator={};for(const key of ['kind','page','sheet','cell','start','end','source_key','region','entry','offset'])if(segment.locator?.[key]!==undefined)locator[key]=segment.locator[key];
      if(Buffer.byteLength(JSON.stringify(locator))>2048)fail('fileshare_content_invalid');
      return {text:value,locator};
    });
    let maxBytes;
    if(this.maxTotalBytes!==null){
      const usage=this.storageUsage(index),budget=this.maxTotalBytes-(usage.managed_bytes-usage.derived_bytes)-this.inflightBytes;
      if(clean.length&&budget<128*1024)fail('fileshare_quota_exceeded',413);
      maxBytes=Math.max(budget,usage.derived_bytes);
    }
    this.initialize();this.contentIndex.replace(id,clean,{maxBytes});
    record.content_status=status;record.content_error=error_code?text(error_code,120):null;
    if(status==='ready'||status==='partial'){record.indexed_token=this.contentToken(record);delete record.content_retry_at;}
    else if(status==='failed')record.content_retry_at=new Date(Date.now()+30000).toISOString();
    this.save(index);return true;
  }
  contentToken(record) { const info=this.describe(record);return JSON.stringify([record.sha256||'',info.size,info.modified_at]); }
  content(id,options) {let record;try{record=this.record(id);}catch(error){if(error.code==='fileshare_not_found')return [];throw error;}if(record.indexed_token&&record.indexed_token!==this.contentToken(record))return [];return this.contentIndex.read(record.file_id,options);}
  folder({id=crypto.randomUUID(),name,parent=null,remove=false,expected_revision}={}) {
    collectionId(id);if(parent!==null)collectionId(parent);
    const index=this.load(),library=state(index),previous=library.folders[id];
    if(previous?previous.revision!==expected_revision:expected_revision!==0)fail('fileshare_conflict',409);
    if(remove){
      if(!previous)fail('fileshare_folder_missing',404);
      delete library.folders[id];
      for(const folder of Object.values(library.folders))if(folder.parent===id){folder.parent=previous.parent;folder.revision++;}
      for(const record of Object.values(index.files))if(record.folders?.includes(id)){record.folders=record.folders.filter(value=>value!==id);record.revision++;}
    }else{
      if(parent&&!library.folders[parent])fail('fileshare_folder_missing',404);
      let ancestor=parent;for(let depth=0;ancestor;depth++){if(ancestor===id||depth>32)fail('fileshare_folder_cycle');ancestor=library.folders[ancestor]?.parent;}
      library.folders[id]={id,name:text(name,80)||fail('fileshare_name_invalid'),parent,revision:(previous?.revision||0)+1};
    }
    library.revision++;this.save(index);return library.folders[id]||{id,removed:true};
  }
  savedView({id=crypto.randomUUID(),name,filters={},remove=false,expected_revision}={}) {
    collectionId(id);
    const index=this.load(),library=state(index),previous=library.views[id];
    if(previous?previous.revision!==expected_revision:expected_revision!==0)fail('fileshare_conflict',409);
    if(remove)delete library.views[id];
    else {this.validateFilters(filters);library.views[id]={id,name:text(name,80)||fail('fileshare_name_invalid'),filters,revision:(previous?.revision||0)+1};}
    library.revision++;this.save(index);return library.views[id]||{id,removed:true};
  }
  savedViews() { return Object.values(state(this.load()).views); }
  syncState(key,change) {
    identity(key);const index=this.load(),library=state(index);
    if(change===undefined)return library.sync[key]||{};
    if(Buffer.byteLength(JSON.stringify(change))>16000)fail('fileshare_request_invalid');
    library.sync[key]={...library.sync[key],...change};this.save(index);return library.sync[key];
  }
  pendingSources() {
    return Object.values(state(this.load()).pending).filter(row=>!row.trashed_at).map(row=>({...row}));
  }
  sourceFailed(origin,error_code) {
    const index=this.load(),pending=state(index).pending[librarySource(origin).source_key];
    if(pending&&!pending.trashed_at){pending.error_code=text(error_code,120);pending.attempt_at=new Date().toISOString();this.save(index);}
  }
  settings(change,expectedRevision) {
    let stamp;
    if(change===undefined){try{const stat=fs.statSync(this.indexPath);stamp=[stat.ino,stat.mtimeMs,stat.ctimeMs,stat.size].join(':');}catch(error){if(error.code!=='ENOENT')throw error;stamp='new';}
      if(stamp===this.settingsStamp&&this.settingsCache)return {...this.settingsCache};}
    const index=this.load(),library=state(index);
    if(change===undefined){this.settingsStamp=stamp;this.settingsCache={...library.settings,revision:library.revision};return {...this.settingsCache};}
    if(expectedRevision!==library.revision)fail('fileshare_conflict',409);
    if(Object.keys(change).some(key=>!['content_paused','trash_days','media_processing','allow_compute','processing_connection_id','processing_binding'].includes(key)))fail('fileshare_request_invalid');
    for(const key of ['content_paused','media_processing','allow_compute'])if(change[key]!==undefined&&typeof change[key]!=='boolean')fail('fileshare_request_invalid');
    if(change.trash_days!==undefined&&(!Number.isSafeInteger(change.trash_days)||change.trash_days<1||change.trash_days>365))fail('fileshare_request_invalid');
    if(change.processing_connection_id!==undefined&&change.processing_connection_id!==null)identity(change.processing_connection_id);
    if(change.processing_binding!==undefined)text(change.processing_binding,64);
    if(change.media_processing===true||change.processing_binding!==undefined)for(const record of Object.values(index.files))if(record.content_status==='unavailable')record.content_status='pending';
    Object.assign(library.settings,change);library.revision++;this.save(index);return this.settings();
  }
  validateFilters(filters) {
    const allowed=['q','kind','agent_identity','direction','from','to','connection_id','folder','tag','favorite','view','retention','content_status','min_size','max_size','min_duration','max_duration','sort','offset','limit'];
    if(!filters||typeof filters!=='object'||Array.isArray(filters)||Object.keys(filters).some(key=>!allowed.includes(key)))fail('fileshare_request_invalid');
    if(filters.q!==undefined&&typeof filters.q!=='string'||filters.favorite!==undefined&&typeof filters.favorite!=='boolean')fail('fileshare_request_invalid');
    for(const key of ['kind','agent_identity','direction','connection_id','tag','retention','content_status'])if(filters[key]!==undefined){if(Array.isArray(filters[key]))list(filters[key]);else text(filters[key],512);}
    for(const key of ['folder','view','sort'])if(filters[key]!==undefined)text(filters[key],512);
    if(filters.sort&&!['newest','oldest','name','size','duration','viewed'].includes(filters.sort))fail('fileshare_request_invalid');
    if(filters.view&&!['all','trash','recent'].includes(filters.view))fail('fileshare_request_invalid');
    for(const key of ['from','to'])if(filters[key])date(filters[key]);
    if(filters.from&&filters.to&&Date.parse(filters.from)>=Date.parse(filters.to))fail('fileshare_date_invalid');
    for(const key of ['offset','limit','min_size','max_size','min_duration','max_duration'])if(filters[key]!==undefined&&(!Number.isSafeInteger(Number(filters[key]))||Number(filters[key])<0))fail('fileshare_request_invalid');
    return filters;
  }
  query(input={}) {
    const filters=this.validateFilters(input),index=this.load(),library=state(index),tokens=words(filters.q);
    const includes=(filter,value)=>!filter||(Array.isArray(filter)?filter.includes(value):filter===value);
    let content=new Map(),searchComplete=true;let unindexed=0;
    if(tokens.length){try{content=this.contentIndex.search(tokens);}catch{content=new Map();searchComplete=false;}}
    const rows=[...Object.values(index.files).map(record=>{const file=this.describe(record);if(record.indexed_token&&record.indexed_token!==this.contentToken(record))file.content_status='pending';return file;}),...Object.values(library.pending).map(record=>this.pendingDescription(record))];
    const files=rows.flatMap(file=>{
      if((filters.view==='trash')!==Boolean(file.trashed_at))return [];
      if(filters.view==='recent'&&!file.last_viewed_at)return [];
      if(filters.favorite&&!file.favorite||filters.folder&&!file.folders.includes(filters.folder)||filters.tag&&!(Array.isArray(filters.tag)?filters.tag:[filters.tag]).every(tag=>file.tags.includes(tag)))return [];
      if(!includes(filters.kind,file.preview_kind))return [];
      if(!includes(filters.retention,file.retention)||!includes(filters.content_status,file.content_status))return [];
      if(filters.min_size!==undefined&&file.size<Number(filters.min_size)||filters.max_size!==undefined&&file.size>Number(filters.max_size))return [];
      if(filters.min_duration!==undefined&&!(file.duration_ms>=Number(filters.min_duration))||filters.max_duration!==undefined&&!(file.duration_ms<=Number(filters.max_duration)))return [];
      // A manual upload belongs to this Workbench, not to a HASHI instance: the
      // active-instance scope narrows chat sources only, never local uploads.
      const origins=file.origins.length?file.origins:[{direction:'manual',timestamp:file.created_at}];
      const matching=origins.filter(origin=>includes(filters.agent_identity,origin.agent_identity)
        &&includes(filters.direction,origin.direction)&&(includes(filters.connection_id,origin.connection_id)||(!origin.connection_id&&origin.direction==='manual'))
        &&(!filters.from||Date.parse(origin.timestamp)>=Date.parse(filters.from))&&(!filters.to||Date.parse(origin.timestamp)<Date.parse(filters.to)));
      if(!matching.length)return [];
      if(file.content_status!=='ready')unindexed++;
      const original=index.files[file.file_id]||{origins:Object.values(library.pending).filter(row=>row.file_id===file.file_id).map(row=>row.origin)};
      const metadataText=[file.name,file.original_name,file.notes,...file.tags,...matching.map(origin=>(origin.agent_name||'')+' '+((original?.origins||[]).find(row=>row.source_key===origin.source_key)?.text||''))].join('\n').toLocaleLowerCase();
      const hits=file.content_status==='pending'?null:content.get(file.file_id);
      const permittedHits=(hits?.matches||[]).filter(hit=>!hit.locator.source_key||matching.some(origin=>origin.source_key===hit.locator.source_key));
      if(!tokens.every(token=>metadataText.includes(token)||permittedHits.some(hit=>hit.token===token)))return [];
      const event_at=matching.map(origin=>origin.timestamp).filter(Boolean).sort().at(-1)||file.created_at;
      return [{...file,event_at,matching_origins:matching.length,matches:permittedHits.map(({token,...hit})=>hit)}];
    });
    files.sort((a,b)=>filters.sort==='oldest'?a.event_at.localeCompare(b.event_at):filters.sort==='name'?a.name.localeCompare(b.name):filters.sort==='size'?b.size-a.size:
      filters.sort==='duration'?(b.duration_ms||0)-(a.duration_ms||0):filters.sort==='viewed'?(b.last_viewed_at||'').localeCompare(a.last_viewed_at||''):b.event_at.localeCompare(a.event_at));
    const offset=Math.max(0,Number(filters.offset)||0),limit=Math.max(1,Math.min(200,Number(filters.limit)||80));
    return {files:files.slice(offset,offset+limit),total:files.length,offset,limit,next_offset:offset+limit<files.length?offset+limit:null,
      library_total:rows.filter(row=>!row.trashed_at).length,unindexed,search_complete:searchComplete&&!content.partial,folders:Object.values(library.folders),saved_views:Object.values(library.views),
      settings:{...library.settings,processing_binding:undefined,revision:library.revision},sync:Object.values(library.sync).map(row=>Object.fromEntries(['connection_id','agent_name','status','checked','retained','waiting','complete','checked_through','error_code'].filter(key=>row[key]!==undefined).map(key=>[key,row[key]]))),agents:[...new Map(rows.flatMap(row=>row.origins).filter(origin=>origin?.agent_identity).map(origin=>[origin.agent_identity,{id:origin.agent_identity,name:origin.agent_name}])).values()]};
  }
}
