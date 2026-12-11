/** Explicit one-file retention from a HASHI command receipt; no background capture. */
import { Readable } from 'node:stream';
import { FileShareError } from './fileshare_store.js';
import { librarySource } from './fileshare_library_store.js';
import { fileLibraryConnectionBinding, createFileLibrarySourceContext } from './fileshare_library_source.js';

const fail=(code,status=409)=>{throw new FileShareError(code,code,status);};
export function getfileReceipt(result) {
  const value=result?.result?.getfile || result?.getfile;
  if(!value)return null;
  if(value.version!==1 || !['agent_id','session_id','message_id','attachment_id','instance_id','agent_identity','filename','created_at'].every(key=>
    typeof value[key]==='string' && value[key].length>0 && value[key].length<=512)
    || !Number.isSafeInteger(value.context_generation) || value.context_generation<1
    || !/^[a-f0-9]{64}$/i.test(value.sha256||'') || !Number.isSafeInteger(value.size_bytes)
    || value.size_bytes<0)fail('fileshare_source_invalid');
  return value;
}
function sourceCheck({connection,registry,gateway,requireActive=true}) {
  const binding=fileLibraryConnectionBinding(registry,connection);
  const check=()=>{
    const current=registry.get(connection.id);
    if(!current.enabled || fileLibraryConnectionBinding(registry,current)!==binding)fail('fileshare_source_changed');
    if(requireActive && registry.active()?.id!==connection.id)fail('fileshare_source_changed');
  };
  return {binding,check};
}
const DOWNLOAD_TIMEOUT_MS=30*60*1000;
async function retainOrigin(origin,{connection,registry,gateway,store,requireActive=false}) {
  const {binding,check}=sourceCheck({connection,registry,gateway,requireActive});
  check();if(origin.binding!==binding)fail('fileshare_source_changed');
  const existing=store.discover(origin);
  if(existing?.retention==='retained')return existing;
  if(!existing)fail('fileshare_trashed',410);
  if(origin.size_bytes>store.maxFileBytes)fail('fileshare_too_large',413);
  const sourceContext=createFileLibrarySourceContext({registry,gateway});
  const page=await sourceContext(origin);check();
  const message=page.messages.find(row=>row.message_id===origin.message_id);
  const attachment=message?.attachments?.find(row=>row.attachment_id===origin.attachment_id);
  if(!attachment || message.agent_id!==origin.agent_id || message.session_id!==origin.session_id
    || message.agent_identity!==origin.agent_identity || !Number.isSafeInteger(attachment.size_bytes)
    || attachment.size_bytes!==origin.size_bytes
    || attachment.sha256 && attachment.sha256!==origin.sha256)fail('fileshare_source_invalid',502);
  const route='/api/transcript/'+encodeURIComponent(origin.agent_id)+'/attachments/'
    +encodeURIComponent(origin.message_id)+'/'+encodeURIComponent(origin.attachment_id);
  const response=await gateway.request(route,{signal:AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)},connection.id);
  try {
    check();
    if(!response.ok || !response.body)fail('fileshare_source_unavailable',502);
    const length=response.headers.get('content-length');
    if(length!==null && Number(length)!==origin.size_bytes)fail('fileshare_copy_mismatch');
    const file=await store.retain(origin,Readable.fromWeb(response.body),{check});
    check();
    if(!file || file.retention!=='retained')fail('fileshare_unavailable');
    return file;
  } catch(error) {
    await response.body?.cancel().catch(()=>{});
    throw error;
  }
}
export async function retainGetfile({result,agentId,sessionId,generation,connection,registry,gateway,store}) {
  const receipt=getfileReceipt(result);
  if(!receipt)return null;
  if(!store)fail('fileshare_source_unavailable',503);
  if(receipt.agent_id!==agentId || sessionId && receipt.session_id!==sessionId
    || generation!==undefined && receipt.context_generation!==generation)fail('fileshare_source_changed');
  const {binding,check}=sourceCheck({connection,registry,gateway});check();
  const instance=await gateway.verifiedInstanceId(connection.id);check();
  if(String(instance).toLowerCase()!==receipt.instance_id.toLowerCase())fail('fileshare_source_changed');
  // This intent originates in a trusted HASHI command reply, not browser-supplied
  // paths/digests. Persist it before another network read, so offline copies retry.
  const origin=librarySource({instance_id:instance,connection_id:connection.id,binding,
    agent_id:agentId,agent_identity:receipt.agent_identity,agent_name:receipt.agent_name||agentId,
    session_id:receipt.session_id,message_id:receipt.message_id,attachment_id:receipt.attachment_id,
    direction:'received',timestamp:receipt.created_at,filename:receipt.filename,
    size_bytes:receipt.size_bytes,sha256:receipt.sha256,text:''});
  const file=await retainOrigin(origin,{connection,registry,gateway,store});
  return {file,receipt};
}
export function pendingGetfileCopy(store,receipt) {
  if(!store||!receipt)return null;
  const pending=store.pendingSources().find(row=>row.origin.session_id===receipt.session_id
    &&row.origin.message_id===receipt.message_id&&row.origin.attachment_id===receipt.attachment_id);
  return pending?store.detail(pending.file_id):null;
}
export async function retryLibraryCopy({fileId,store,registry,gateway}) {
  if(!registry||!gateway)fail('fileshare_source_unavailable',503);
  const file=store.detail(fileId);
  if(file.available&&file.retention==='retained')return {file};
  const pending=store.pendingSources().find(row=>row.file_id===fileId);
  if(!pending||pending.trashed_at)fail('fileshare_unavailable',404);
  const origin=pending.origin,connection=registry.get(origin.connection_id);
  return {file:await retainOrigin(origin,{connection,registry,gateway,store,requireActive:false})};
}
