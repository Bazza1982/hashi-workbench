import {shareRequest,shareMutation} from './fileShareClient.js';
import {libraryQuery} from './fileLibraryPolicy.js';
import {createBrowserUuid as newClientId} from '../../browserId.js';
import {libraryChunkDigest as digest} from './fileLibraryHash.js';
async function fileBytes(file,from,to){try{return await file.slice(from,to).arrayBuffer();}catch(cause){throw new Error('fileshare_upload_input_unavailable',{cause});}}
export async function resumeLibraryUpload(file,{resume,signal,onProgress,onIntent}={}) {
  signal?.throwIfAborted();
  let row=resume;
  if(row) {
    row=(await shareRequest('/uploads/'+row.id,{signal})).upload;
    if(row.name!==file.name||row.size!==file.size||row.last_modified!==(file.lastModified||0))throw new Error('fileshare_upload_mismatch');
  } else {
    const intent={id:newClientId(),name:file.name,size:file.size,last_modified:file.lastModified||0};onIntent?.(intent);
    try{row=(await shareMutation('/uploads','POST',intent)).upload;}
    catch(error){try{row=(await shareRequest('/uploads/'+intent.id,{signal})).upload;}catch{throw error;}}
  }
  if(row.status==='complete')return (await shareMutation('/uploads/'+row.id+'/complete','POST',{})).file;
  if(row.status==='cancelled')throw new Error('fileshare_upload_cancelled');
  // Reselecting a file proves every saved prefix chunk, not merely its name/size.
  for(const chunk of row.chunks||[]) {
    signal?.throwIfAborted();
    if(await digest(await fileBytes(file,chunk.offset,chunk.offset+chunk.size))!==chunk.hash)throw new Error('fileshare_upload_mismatch');
  }
  const chunkBytes=row.chunk_bytes||4*1024*1024;let offset=row.offset;
  onProgress?.(offset,file.size,row.id);
  while(offset<file.size) {
    signal?.throwIfAborted();const bytes=await fileBytes(file,offset,Math.min(file.size,offset+chunkBytes)),hash=await digest(bytes);
    try{row=(await shareRequest('/uploads/'+row.id,{method:'PUT',headers:{'Content-Type':'application/octet-stream','X-Upload-Offset':String(offset),'X-Chunk-SHA256':hash},body:bytes,signal})).upload;}
    catch(error) {
      // An unknown acknowledgement is observed; it never initiates a fresh upload.
      const observed=(await shareRequest('/uploads/'+row.id,{signal})).upload;
      if(observed.offset!==offset+bytes.byteLength||!observed.chunks.some(chunk=>chunk.offset===offset&&chunk.hash===hash))throw error;row=observed;
    }
    offset=row.offset;onProgress?.(offset,file.size,row.id);
  }
  signal?.throwIfAborted();return (await shareMutation('/uploads/'+row.id+'/complete','POST',{})).file;
}
export async function allLibraryFiles(filters,{signal}={}) {
  const files=[];let offset=0;
  for(;;) {const page=await shareRequest('/library'+libraryQuery({...filters,offset,limit:200}),{signal});files.push(...page.files);
    if(page.next_offset===null)return files;if(files.length>=10000)throw new Error('fileshare_limit');offset=page.next_offset;}
}
export async function runLibraryBatch(files,action,change,{signal,onProgress}={}) {
  const results=[];
  for(let offset=0;offset<files.length;offset+=200) {
    signal?.throwIfAborted();
    const batch=files.slice(offset,offset+200);
    try {const data=await shareMutation('/library/batch','POST',{action,change,items:batch.map(file=>({id:file.file_id,expected_revision:file.revision}))});results.push(...data.results);}
    catch(error) {results.push(...batch.map(file=>({id:file.file_id,ok:false,uncertain:!error.status||error.status>=500||error.status<300,error_code:error.code||'fileshare_result_unknown'})));results.push(...files.slice(offset+200).map(file=>({id:file.file_id,ok:false,not_attempted:true,error_code:'fileshare_not_attempted'})));break;}
    onProgress?.(results.length,files.length);
  }
  return results;
}
