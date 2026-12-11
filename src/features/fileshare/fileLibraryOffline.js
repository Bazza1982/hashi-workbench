import {FILESHARE_ID} from '../../../shared/fileshare_contract.js';
import {releaseFileShareDeviceContent,registerFileShareDeviceContent,retainFileShareDeviceContent,removeFileShareDeviceContent,fileShareDeviceContentVersion} from '../../../shared/fileshare_device_content.js';
import {createBrowserUuid} from '../../browserId.js';
const CACHE='hashi-workbench-explicit-file-copies-v1',PREFIX='/__workbench_file_device__/';
const MAX_FILE=256*1024*1024,MAX_TOTAL=512*1024*1024;
// Remaining browser space already counts the device copies this library holds, so it is kept
// separate from MAX_TOTAL: charging both would count the same bytes twice and reject copies
// that genuinely fit.
async function freeStorage(){try{const value=await globalThis.navigator?.storage?.estimate?.();const quota=Number(value?.quota),usage=Number(value?.usage)||0;if(!Number.isFinite(quota)||quota<=0)return null;return Math.max(0,quota-usage);}catch{return null;}}
async function cache(){if(!globalThis.caches)throw new Error('fileshare_device_unavailable');return caches.open(CACHE);}
const metadata=id=>PREFIX+'meta/'+id;
export async function deviceFileCopies({activate=false}={}) {
 const owner=await cache(),files=[];
 const activated=[];
 for(const key of await owner.keys())if(new URL(key.url).pathname.startsWith(PREFIX+'meta/')) {
  try{const data=await (await owner.match(key)).json();if(!FILESHARE_ID.test(data.file?.file_id)||!String(data.content_key).startsWith(PREFIX+'bytes/'))continue;
   const content=await owner.match(data.content_key);if(!content)continue;
   if(activate){activated.push(data.file.file_id);if(fileShareDeviceContentVersion(data.file.file_id)!==data.content_key)registerFileShareDeviceContent(data.file.file_id,await content.blob(),data.content_key);}
   files.push({...data.file,device_copy:true,available:true});
  }catch{/* A partial device copy never becomes an available file. */}
 }
 if(activate)retainFileShareDeviceContent(activated);
 return files;
}
export async function saveDeviceFileCopy(file,{signal}={}) {
 if(!file.available||file.size>MAX_FILE)throw new Error('fileshare_device_limit');
 const action=async()=>{
  const owner=await cache(),files=await deviceFileCopies();
  const libraryBytes=files.filter(row=>row.file_id!==file.file_id).reduce((sum,row)=>sum+row.size,0);
  if(libraryBytes+file.size>MAX_TOTAL)throw new Error('fileshare_device_limit');
  const free=await freeStorage();
  if(free!==null&&file.size>free)throw new Error('fileshare_device_limit');
  const response=await fetch('/api/fileshare/files/'+file.file_id+'/content',{cache:'no-store',signal});
  if(!response.ok)throw new Error('fileshare_unavailable');
  const key=PREFIX+'bytes/'+file.file_id+'/'+createBrowserUuid();let length=0;
  const body=response.body.pipeThrough(new TransformStream({transform(chunk,controller){length+=chunk.byteLength;if(length>MAX_FILE)throw new Error('fileshare_device_limit');controller.enqueue(chunk);}}));
  try{
   await owner.put(key,new Response(body,{headers:{'Content-Type':file.media_type||'application/octet-stream'}}));
   if(length!==file.size)throw new Error('fileshare_source_changed');
   const previous=await owner.match(metadata(file.file_id)),old=previous?await previous.json():null;
   let device_segments=[];
   try {
    let offset=0,totalText=0;
    for(;;){const response=await fetch('/api/fileshare/files/'+file.file_id+'/text?offset='+offset,{cache:'no-store',signal});
     if(!response.ok)break;const data=await response.json();if(data.ok!==true||!Array.isArray(data.segments)||!data.segments.length)break;
     for(const segment of data.segments){totalText+=new TextEncoder().encode(segment.text||'').byteLength;if(totalText>2*1024*1024){device_segments=[];break;}device_segments.push(segment);}
     if(totalText>2*1024*1024||data.segments.length<100||device_segments.length>=10000)break;offset+=data.segments.length;}
   } catch(error) {
    if(error?.name==='AbortError')throw error;
    // Bytes are the durable copy. Text indexing is an optional search index and
    // must never discard a downloaded file when the server or size limit fails.
    device_segments=[];
   }
   await owner.put(metadata(file.file_id),new Response(JSON.stringify({content_key:key,file:{...file,matches:[],device_segments,size:length}}),{headers:{'Content-Type':'application/json'}}));
   if(old?.content_key)await owner.delete(old.content_key);
  }catch(error){await owner.delete(key);throw error;}
 };
 if(globalThis.navigator?.locks)return navigator.locks.request('hashi-file-device-copies',action);
 return action();
}
export async function removeDeviceFileCopy(id) {
 if(!FILESHARE_ID.test(id))throw new Error('fileshare_request_invalid');const owner=await cache(),response=await owner.match(metadata(id));
 if(response){const previous=await response.json();await owner.delete(metadata(id));if(String(previous.content_key).startsWith(PREFIX+'bytes/'))await owner.delete(previous.content_key);}
 removeFileShareDeviceContent(id);
}
export async function updateDeviceFilePosition(id,position){const owner=await cache(),key=metadata(id),response=await owner.match(key);if(!response)return;const data=await response.json();data.file.playback_position=position;data.file.last_viewed_at=new Date().toISOString();await owner.put(key,new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}}));}
export {releaseFileShareDeviceContent};
