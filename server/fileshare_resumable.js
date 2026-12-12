import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FILESHARE_ID } from '../shared/fileshare_contract.js';
import { FileShareError, fileShareFilename } from './fileshare_store.js';
export const FILE_LIBRARY_CHUNK_BYTES=4*1024*1024;
export const FILE_LIBRARY_STALE_UPLOAD_MS=24*60*60*1000;
const fail=(code,status=400)=>{throw new FileShareError(code,code,status);};
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const publicUpload=row=>Object.fromEntries(['id','name','size','last_modified','offset','chunks','status','file_id','updated_at'].map(key=>[key,row[key]]));
/** One durable upload intent, verified prefix chunks, no browser-owned catalogue. */
export class FileLibraryUploads {
  constructor(store) { this.store=store;this.writers=new Set(); }
  rows(index) { index.library??={version:1,revision:0,pending:{},tombstones:{},folders:{},views:{},sync:{},settings:{content_paused:true,trash_days:30}};return index.library.uploads??={}; }
  row(id,index=this.store.load()) { if(!FILESHARE_ID.test(String(id)))fail('fileshare_upload_missing',404);const row=this.rows(index)[id];if(!row)fail('fileshare_upload_missing',404);return row; }
  pathname(row,final=false) { return path.join(final?this.store.blobRoot:this.store.stagingRoot,row.id); }
  list() { return Object.values(this.rows(this.store.load())).filter(row=>['uploading','finalizing'].includes(row.status)).map(row=>{const {chunks,...summary}=publicUpload(row);return summary;}); }
  get(id) { const row=this.row(id);return {...publicUpload(row),chunk_bytes:FILE_LIBRARY_CHUNK_BYTES}; }
  reserve() { const value=this.store.storageUsage();this.store.recoveryReservedBytes=value.unclaimed_bytes+value.staging_bytes+(value.reference_bytes||0)+(value.derived_bytes||0)+(value.index_bytes||0);this.store.committedUploadBytes=value.uploaded_bytes; }
  begin(body={}) {
    const {id,size,last_modified=0}=body,name=fileShareFilename(body.name);
    if(!FILESHARE_ID.test(String(id))||!Number.isSafeInteger(size)||size<0||size>this.store.maxFileBytes||!Number.isSafeInteger(last_modified)||last_modified<0)fail('fileshare_upload_invalid');
    const index=this.store.load(),rows=this.rows(index),existing=rows[id];
    if(existing) { if(existing.name!==name||existing.size!==size||existing.last_modified!==last_modified)fail('fileshare_upload_mismatch',409);return this.get(id); }
    let pruned=false;const staleBefore=Date.now()-FILE_LIBRARY_STALE_UPLOAD_MS;
    // Never reclaim an upload that a live writer is still feeding.
    for(const [key,row] of Object.entries(rows))if(!this.writers.has(key)&&['uploading','finalizing'].includes(row.status)&&Date.parse(row.updated_at||0)<staleBefore){
      delete rows[key];fs.rmSync(this.pathname(row),{force:true});fs.rmSync(this.pathname(row,true),{force:true});pruned=true;
    }
    if(pruned)this.store.save(index);
    if(index.files[id]||index.library?.aliases?.[id]||index.library?.retired_ids?.[id]||Object.values(rows).filter(row=>['uploading','finalizing'].includes(row.status)).length>=32)fail('fileshare_busy',429);
    this.store.initialize();
    const row={id,name,size,last_modified,offset:0,chunks:[],status:'uploading',updated_at:new Date().toISOString()};
    const fd=fs.openSync(this.pathname(row),'wx',0o600);fs.closeSync(fd);
    rows[id]=row;
    for(const old of Object.values(rows))if(['complete','cancelled'].includes(old.status)&&Date.parse(old.updated_at)<Date.now()-30*86400000)delete rows[old.id];
    try {this.store.save(index);}catch(error){fs.rmSync(this.pathname(row),{force:true});throw error;}
    return this.get(id);
  }
  async chunk(id,offset,expectedHash,source,{signal}={}) {
    if(!Number.isSafeInteger(offset)||offset<0||!/^[a-f0-9]{64}$/.test(String(expectedHash)))fail('fileshare_upload_invalid');
    if(this.writers.has(id)||this.store.activeUploads>=4)fail('fileshare_busy',429);
    this.writers.add(id);this.store.activeUploads++;
    let handle,reserved=0;
    try {
      const initial=this.row(id);
      if(initial.status!=='uploading')fail('fileshare_upload_inactive',409);
      const previous=initial.chunks.find(row=>row.offset===offset);
      if(offset!==initial.offset&&!previous)fail('fileshare_upload_offset',409);
      const chunks=[];let length=0;
      for await(const piece of source) {
        signal?.throwIfAborted();length+=piece.length;
        if(length>FILE_LIBRARY_CHUNK_BYTES)fail('fileshare_chunk_too_large',413);
        chunks.push(Buffer.from(piece));
      }
      const bytes=Buffer.concat(chunks,length),digest=sha(bytes);
      if(digest!==expectedHash)fail('fileshare_upload_mismatch',409);
      if(previous) { if(previous.hash!==digest||previous.size!==length)fail('fileshare_upload_mismatch',409);return this.get(id); }
      if(length!==Math.min(FILE_LIBRARY_CHUNK_BYTES,initial.size-offset)||!length)fail('fileshare_upload_incomplete');
      let index=this.store.load(),row=this.row(id,index);
      if(row.status!=='uploading'||row.offset!==offset)fail('fileshare_upload_offset',409);
      this.reserve();
      if(this.store.maxTotalBytes!==null&&this.store.committedUploadBytes+this.store.recoveryReservedBytes+this.store.inflightBytes+length>this.store.maxTotalBytes)fail('fileshare_quota_exceeded',413);
      this.store.inflightBytes+=length;reserved=length;
      const target=this.pathname(row);
      if(fs.lstatSync(target).isSymbolicLink()||!fs.statSync(target).isFile())fail('fileshare_state_unreadable',500);
      handle=await fs.promises.open(target,'r+');
      if((await handle.stat()).size<offset)fail('fileshare_upload_incomplete',409);
      await handle.truncate(offset);let written=0;while(written<length){const part=await handle.write(bytes,written,length-written,offset+written);if(!part.bytesWritten)fail('fileshare_upload_incomplete');written+=part.bytesWritten;}await handle.sync();await handle.close();handle=null;
      index=this.store.load();row=this.row(id,index);
      if(row.status!=='uploading'||signal?.aborted) {fs.rmSync(target,{force:true});fail('fileshare_upload_cancelled',409);}
      if(row.offset!==offset)fail('fileshare_upload_offset',409);
      row.chunks.push({offset,size:length,hash:digest});row.offset+=length;row.updated_at=new Date().toISOString();
      try {this.store.save(index);}
      catch(error) {
        // A lost write acknowledgement is resolved from the durable offset.
        if(this.row(id).offset!==row.offset)fs.truncateSync(target,offset);
        throw error;
      }
      return this.get(id);
    } finally {
      await handle?.close().catch(()=>{});
      try{this.reserve();}finally{this.store.inflightBytes-=reserved;this.store.activeUploads--;this.writers.delete(id);}
      if(this.row(id).status==='cancelled')fs.rmSync(this.pathname(this.row(id)),{force:true});
    }
  }
  async complete(id) {
    const observed=this.row(id);if(observed.status==='complete')return {upload:publicUpload(observed),file:this.store.describe(this.store.record(observed.file_id))};
    if(this.writers.has(id)||this.store.activeUploads>=4)fail('fileshare_busy',429);
    this.writers.add(id);this.store.activeUploads++;
    try {
      let index=this.store.load(),row=this.row(id,index);
      if(row.status==='complete')return {upload:publicUpload(row),file:this.store.describe(this.store.record(row.file_id,index))};
      if(!['uploading','finalizing'].includes(row.status)||row.offset!==row.size)fail('fileshare_upload_incomplete',409);
      const staging=this.pathname(row),target=this.pathname(row,true),filename=fs.existsSync(staging)?staging:target;
      if(fs.lstatSync(filename).isSymbolicLink())fail('fileshare_state_unreadable',500);
      const digest=crypto.createHash('sha256');let length=0;
      for await(const bytes of fs.createReadStream(filename)){digest.update(bytes);length+=bytes.length;}
      const value=digest.digest('hex');
      index=this.store.load();row=this.row(id,index);
      if(!['uploading','finalizing'].includes(row.status)||length!==row.size||row.sha256&&row.sha256!==value)fail('fileshare_upload_mismatch',409);
      row.status='finalizing';row.sha256=value;this.store.save(index);
      if(fs.existsSync(staging)) {if(fs.existsSync(target))fail('fileshare_conflict',409);fs.renameSync(staging,target);}
      index=this.store.load();row=this.row(id,index);
      if(row.status!=='finalizing')fail('fileshare_upload_cancelled',409);
      let record=Object.values(index.files).find(item=>item.source==='upload'&&item.sha256===value&&!item.trashed_at);
      const timestamp=new Date().toISOString(),origin={source_key:'manual:'+id,direction:'manual',timestamp,filename:row.name};
      if(record){record.origins??=[];if(!record.origins.some(item=>item.source_key===origin.source_key)){record.origins.push(origin);record.revision++;}}
      else {
        if(Object.keys(index.files).length>=10000)fail('fileshare_limit',413);
        record={file_id:id,source:'upload',path:target,name:row.name,original_name:row.name,size:length,revision:1,created_at:timestamp,modified_at:timestamp,sha256:value,origins:[origin],content_status:'pending'};
        index.files[id]=record;
      }
      row.status='complete';row.file_id=record.file_id;row.updated_at=timestamp;this.store.save(index);
      if(record.file_id!==id)fs.rmSync(target,{force:true});
      return {upload:publicUpload(row),file:this.store.describe(record)};
    } finally {this.writers.delete(id);this.store.activeUploads--;this.reserve();}
  }
  cancel(id) {
    const index=this.store.load(),row=this.row(id,index);
    if(row.status==='complete')fail('fileshare_upload_already_complete',409);
    row.status='cancelled';row.updated_at=new Date().toISOString();this.store.save(index);
    if(!this.writers.has(id)){fs.rmSync(this.pathname(row),{force:true});fs.rmSync(this.pathname(row,true),{force:true});}
    this.reserve();return publicUpload(row);
  }
}
