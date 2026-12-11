import fs from 'node:fs';
import { FileShareError } from './fileshare_store.js';
import { generateFileShareIndexPage, FILESHARE_PREVIEW_LIMITS } from './fileshare_preview.js';
import { fileLibraryConnectionBinding } from './fileshare_library_source.js';
import { createRemoteSource } from './fileshare_remote_source.js';
import { readSearchJson } from './chat_search_source.js';

const fail=(code,status=400)=>{throw new FileShareError(code,code,status);};
export const FILE_LIBRARY_MEDIA_SOURCE_BYTES=128*1024*1024;
export function configureFileLibraryProcessing(store,registry,change,revision) {
  const next={...change};
  if(next.processing_binding!==undefined)fail('fileshare_request_invalid');
  if(next.media_processing===false||next.processing_connection_id===null&&next.media_processing!==true&&!store.settings().media_processing)next.processing_binding='';
  else if(next.media_processing===true||next.processing_connection_id!==undefined) {
    const id=next.processing_connection_id||store.settings().processing_connection_id;
    const connection=registry.get(id);
    if(!connection?.enabled)fail('fileshare_processing_unavailable',503);
    next.processing_connection_id=connection.id;
    next.processing_binding=fileLibraryConnectionBinding(registry,connection);
  }
  return store.settings(next,revision);
}
/** Deterministic parsers run locally; OCR/STT use the explicitly selected PAO. */
export function createFileLibraryProcessor({store,registry,gateway}={}) {
  const remoteSource=createRemoteSource({registry,gateway});
  async function media(bytes,filename,operation,signal) {
    const settings=store.settings();
    if(!settings.media_processing||!settings.processing_connection_id)fail('fileshare_processing_not_enabled',503);
    const connection=registry.get(settings.processing_connection_id);
    const binding=fileLibraryConnectionBinding(registry,connection);
    const check=()=>{
      signal?.throwIfAborted();
      const current=registry.get(connection.id),now=store.settings();
      if(!current.enabled||binding!==fileLibraryConnectionBinding(registry,current)
        ||now.processing_binding!==binding||!now.media_processing||now.allow_compute!==settings.allow_compute
        ||now.content_paused!==settings.content_paused)fail('fileshare_processing_target_changed',409);
    };
    check();const instance=await gateway.verifiedInstanceId(connection.id);check();
    // Remote signs one strict JSON body, including policy and the original bytes.
    const body=JSON.stringify({filename,operation,allow_compute:settings.allow_compute===true,payload:Buffer.from(bytes).toString('base64')});
    const response=await gateway.request('/api/v1/file-content',{method:'POST',headers:{'Content-Type':'application/json'},
      body,signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(110000)])},connection.id);
    try{check();}catch(error){await response.body?.cancel().catch(()=>{});throw error;}
    const result=await readSearchJson(response,3*1024*1024);check();
    if(!response.ok||result.ok!==true)fail(String(result.error_code||'fileshare_processing_failed').slice(0,120),response.status);
    if(String(result.instance_id||'').toLowerCase()!==String(instance).toLowerCase())fail('fileshare_processing_target_changed',409);
    if(!Array.isArray(result.segments)||!['ready','partial'].includes(result.status))fail('fileshare_content_invalid',502);
    return result;
  }
  return async (record,{signal}={})=>{
    let opened,remoteBytes=null;
    try {
      const file=store.describe(record),isMedia=['audio','video'].includes(file.preview_kind);
      const sourceLimit=isMedia?FILE_LIBRARY_MEDIA_SOURCE_BYTES:FILESHARE_PREVIEW_LIMITS.sourceBytes;
      // Remote entries keep their bytes on the owning instance; fetch them on demand.
      if(record.source==='remote')remoteBytes=await remoteSource.buffer(record,{limit:sourceLimit,signal});
      else{opened=store.open(record.file_id);if(opened.stat.size>sourceLimit)fail('fileshare_content_limit',413);}
      const bytes=remoteBytes||fs.readFileSync(opened.fd);
      if(opened){fs.closeSync(opened.fd);opened=null;}
      const segments=[];let status='ready',error_code=null,totalBytes=0;
      const add=rows=>{
        for(const row of rows) {
          totalBytes+=Buffer.byteLength(String(row.text||''));
          if(totalBytes>2*1024*1024||segments.length>=10000){status='partial';error_code='fileshare_content_limit';return false;}
          segments.push(row);
        }
        return true;
      };
      if(['audio','video'].includes(file.preview_kind)) {
        try{return await media(bytes,record.original_name||record.name,'transcribe',signal);}
        catch(error){if(error.code==='fileshare_processing_not_enabled')return {segments:[],status:'unavailable',error_code:error.code};throw error;}
      }
      for(let page=0,total=1;page<total;page++) {
        signal?.throwIfAborted();
        const result=await generateFileShareIndexPage(bytes,record.original_name||record.name,page,{signal});
        if(!Number.isSafeInteger(result.pages)||result.pages<1||result.pages>500)fail('fileshare_content_invalid',502);
        total=result.pages;
        if(result.truncated){status='partial';error_code='fileshare_content_limit';}
        if(!add(result.segments||[]))break;
        for(const image of result.ocr_images||[]) {
          try {
            const result=await media(Buffer.from(image.bytes_base64,'base64'),image.filename,'ocr',signal);
            if(!add(result.segments.map(row=>({...row,locator:image.locator}))))break;
            if(result.status==='partial'){status='partial';error_code=result.error_code;}
          } catch(error) {
            if(signal?.aborted)throw error;
            status=segments.length?'partial':'unavailable';error_code=error.code||'fileshare_processing_failed';
          }
        }
      }
      return {segments,status,error_code};
    } finally {if(opened)fs.closeSync(opened.fd);}
  };
}
