import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { FileShareError } from './fileshare_store.js';
import { FILE_LIBRARY_SOURCE_TEXT_LIMIT, librarySource } from './fileshare_library_store.js';
import { readSearchJson } from './chat_search_source.js';
import { stripChatPathEnvelope } from './chat_path_attachments.js';
import { telegramHtmlText } from '../src/features/chat-panel/telegramHtmlPolicy.js';

const fail=(code,status=502)=>{throw new FileShareError(code,code,status);};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const fileLibraryConnectionBinding=(registry,connection)=>hash([connection.id,connection.remote_url,registry.sharedToken()]);
const sourceError=status=>status===401||status===403?'fileshare_source_denied'
  :status===404?'fileshare_not_found':status===413?'fileshare_too_large':'fileshare_source_unavailable';
export function createFileLibrarySourceContext({registry,gateway}) {
  return async origin=>{
    const connection=registry.get(origin.connection_id),binding=fileLibraryConnectionBinding(registry,connection);
    const check=()=>{const current=registry.get(connection.id);if(!current.enabled||fileLibraryConnectionBinding(registry,current)!==binding)fail('fileshare_source_changed',409);};
    if(!connection.enabled)fail('fileshare_source_unavailable',503);
    const instance=await gateway.verifiedInstanceId(connection.id);check();
    if(String(instance).toLowerCase()!==String(origin.instance_id).toLowerCase())fail('fileshare_source_changed',409);
    const params=new URLSearchParams({session_id:origin.session_id,message_id:origin.message_id,attachment_id:origin.attachment_id});
    const response=await gateway.request('/api/v1/attachment-catalogue/source?'+params,{signal:AbortSignal.timeout(30000)},connection.id);
    try{check();}catch(error){await response.body?.cancel().catch(()=>{});throw error;}
    const data=await readSearchJson(response);check();
    if(!response.ok||data.ok!==true)fail(sourceError(response.status),response.status);
    if(String(data.instance_id||'').toLowerCase()!==String(instance).toLowerCase()||data.session_id!==origin.session_id
      ||data.target_message_id!==origin.message_id||!Array.isArray(data.messages)||data.messages.length>25
      ||!data.messages.some(row=>row.message_id===origin.message_id))fail('fileshare_source_invalid');
    return data;
  };
}
const COLLECTION_RETRY_DELAYS = [30_000, 60_000, 120_000, 300_000, 900_000];

/** Server-owned bounded collection. No browser visibility or selected chat dependency. */
export class FileLibraryCollector {
  constructor({store,registry,gateway,processContent=null,intervalMs=10000,now=Date.now}={}) {
    Object.assign(this,{store,registry,gateway,processContent,intervalMs,now});
    this.stopped=false;this.pending=null;this.controller=new AbortController();
    this.collectionBackoff=new Map();
  }
  binding(connection) { return fileLibraryConnectionBinding(this.registry,connection); }
  check(context) {
    this.controller.signal.throwIfAborted();
    const current=this.registry.get(context.connection.id);
    if(!current.enabled||this.binding(current)!==context.binding)fail('fileshare_source_changed',409);
  }
  async context(connection) {
    const context={connection:{...connection},binding:this.binding(connection)};
    context.instance=await this.gateway.verifiedInstanceId(connection.id);
    this.check(context);context.key='catalogue:'+hash([context.binding,context.instance]);return context;
  }
  async request(context,route) {
    this.check(context);
    const signal=AbortSignal.any([this.controller.signal,AbortSignal.timeout(30000)]);
    const response=await this.gateway.request(route,{signal},context.connection.id);
    try{this.check(context);}catch(error){await response.body?.cancel().catch(()=>{});throw error;}
    return response;
  }
  async collect(context) {
    const previous=this.store.syncState(context.key),suffix=previous.cursor?'&cursor='+encodeURIComponent(previous.cursor):'';
    const response=await this.request(context,'/api/v1/attachment-catalogue?limit=50'+suffix);
    if(!response.ok) {
      await response.body?.cancel().catch(()=>{});
      if(response.status===400&&previous.cursor) {
        this.store.syncState(context.key,{cursor:null,complete:false,status:'rescan_required',error_code:'fileshare_source_scope_changed'});
        return false;
      }
      fail(response.status===404||response.status===501?'fileshare_catalogue_unsupported':sourceError(response.status),response.status);
    }
    const page=await readSearchJson(response);this.check(context);
    if(page.ok!==true||page.catalogue_version!==1||String(page.instance_id||'').toLowerCase()!==String(context.instance).toLowerCase()
      ||!Array.isArray(page.messages)||page.messages.length>50||typeof page.history_complete!=='boolean'
      ||typeof page.next_cursor!=='string'||!/^[A-Za-z0-9._-]{1,2048}$/.test(page.next_cursor)
      ||!page.history_complete&&page.next_cursor===previous.cursor)fail('fileshare_source_invalid');
    const origins=[];
    for(const message of page.messages) {
      if(!message||!['user','assistant'].includes(message.role)||message.visibility&&message.visibility!=='visible'
        ||message.presentation_enabled===false||message.delivery_class==='internal'||message.deleted===true)continue;
      // Canonical groups are admitted by HASHI's advertised instance limits.
      // Keep the page/JSON budgets and validate every origin below rather than
      // copying a backend attachment-count default into this consumer.
      if(!Array.isArray(message.attachments))fail('fileshare_source_invalid');
      const rawText=stripChatPathEnvelope(typeof message.text==='string'?message.text:'');
      const visibleText=message.content_format==='telegram-html'?telegramHtmlText(rawText):rawText;
      let indexedEnd=FILE_LIBRARY_SOURCE_TEXT_LIMIT;
      if(visibleText.length>indexedEnd
        &&/[\uD800-\uDBFF]/u.test(visibleText[indexedEnd-1])
        &&/[\uDC00-\uDFFF]/u.test(visibleText[indexedEnd]))indexedEnd--;
      const indexedText=visibleText.slice(0,indexedEnd);
      for(const attachment of message.attachments) {
        const origin=librarySource({
          instance_id:context.instance,connection_id:context.connection.id,binding:context.binding,
          agent_id:message.agent_id,agent_identity:message.agent_identity,
          agent_name:message.agent_name||message.agent_id,session_id:message.session_id,
          message_id:message.message_id,attachment_id:attachment.attachment_id,
          direction:message.role==='user'?'sent':'received',timestamp:message.created_at||message.ts,
          filename:attachment.filename||'attachment',text:indexedText,size_bytes:attachment.size_bytes,sha256:attachment.sha256,
          ...(attachment.duration_ms!==undefined?{duration_ms:attachment.duration_ms}:{}),
        });
        this.check(context);origins.push(origin);
      }
    }
    this.check(context);
    let discovered=0;for(let offset=0;offset<origins.length;offset+=800)discovered+=this.store.discoverBatch(origins.slice(offset,offset+800)).length;
    this.store.syncState(context.key,{cursor:page.next_cursor,complete:page.history_complete,
      checked:(previous.checked||0)+page.messages.length,discovered:(previous.discovered||0)+discovered,
      connection_id:context.connection.id,checked_through:new Date(this.now()).toISOString(),
      status:page.history_complete?'current':'collecting',error_code:null});
    return !page.history_complete;
  }
  async takePending(contexts) {
    let budget=4;
    const pending=this.store.pendingSources().sort((a,b)=>(a.attempt_at||'').localeCompare(b.attempt_at||''));
    for(const row of pending) {
      if(budget<=0||this.stopped)break;
      if(row.attempt_at&&this.now()-Date.parse(row.attempt_at)<(row.error_code==='fileshare_not_found'?86400000:30000))continue;
      const origin=row.origin,context=contexts.get(origin.connection_id);
      if(!context||origin.binding!==context.binding||origin.instance_id.toLowerCase()!==context.instance.toLowerCase())continue;
      budget--;
      try {
        // Metadata only: the attachment stays on the instance that holds it.
        this.store.indexOrigin(origin,{check:()=>this.check(context)});
      } catch(error) {
        if(this.stopped)return;
        this.store.sourceFailed(origin,error.code||'fileshare_source_unavailable');
      }
    }
  }
  async indexOne() {
    if(!this.processContent||this.store.settings().content_paused)return;
    // One backoff gate for every reason a record becomes indexable: a stale indexed_token must
    // not let a failed record skip the retry interval.
    const retryReady=row=>!row.content_retry_at||Date.parse(row.content_retry_at)<=this.now();
    const record=Object.values(this.store.load().files).find(row=>!row.trashed_at&&retryReady(row)
      &&((row.content_status||'pending')==='pending'
        ||row.content_status==='failed'
        ||row.indexed_token&&row.indexed_token!==this.store.contentToken(row)));
    if(!record)return;
    const token=this.store.contentToken(record);
    try {
      const result=await this.processContent(record,{signal:this.controller.signal});
      this.controller.signal.throwIfAborted();if(this.store.settings().content_paused)return;
      this.store.setContent(record.file_id,result.segments||[],{status:result.status||'ready',error_code:result.error_code||null,token});
    } catch(error) {
      if(['fileshare_preview_busy','fileshare_processing_busy'].includes(error.code))return;
      if(!this.stopped&&!this.store.settings().content_paused)this.store.setContent(record.file_id,[],{status:'failed',error_code:error.code||'fileshare_content_failed',token});
    }
  }
  async tick() {
    if(this.pending)return this.pending;
    if(this.stopped)return;
    const run=(async()=>{
      const contexts=new Map();
      const connections=this.registry.list().filter(row=>row.enabled);
      const enabledIds=new Set(connections.map(connection=>connection.id));
      for(const id of this.collectionBackoff.keys()) {
        if(!enabledIds.has(id))this.collectionBackoff.delete(id);
      }
      const collected=await Promise.all(connections.map(async connection=>{
        const previous=this.collectionBackoff.get(connection.id);
        const retry=previous && previous.binding===this.binding(connection) ? previous : null;
        if(retry && this.now()<retry.retryAt)return false;

        let context;
        try {
          context=await this.context(connection);contexts.set(connection.id,context);
          const more=await this.collect(context);
          this.collectionBackoff.delete(connection.id);
          return more;
        } catch(error) {
          if(this.stopped)return false;
          const binding=context?.binding||this.binding(connection);
          const step=Math.min((retry?.step??-1)+1,COLLECTION_RETRY_DELAYS.length-1);
          this.collectionBackoff.set(connection.id,{binding,step,retryAt:this.now()+COLLECTION_RETRY_DELAYS[step]});
          const key=context?.key||'connection:'+hash([connection.id,binding]);
          const errorCode=error?.name==='TimeoutError'||error?.code===23
            ? 'fileshare_source_timeout' : error?.code||'fileshare_source_unavailable';
          this.store.syncState(key,{connection_id:connection.id,status:'failed',complete:false,error_code:errorCode});
          return false;
        }
      }));
      const more=collected.some(Boolean);
      const maintenance=(async()=>{await this.indexOne();if(!this.stopped)this.store.sweepTrash(this.now());})();
      await Promise.all([this.takePending(contexts),maintenance]);
      return {more};
    })();
    this.pending=run;try{return await run;}finally{this.pending=null;}
  }
  wake() {if(this.stopped||this.pending)return;clearTimeout(this.timer);this.timer=null;this.start();}
  start() {
    if(this.timer||this.stopped)return;
    const cycle=async()=>{
      this.timer=null;let result;
      try{result=await this.tick();}catch{/* Corrupt File Share state stays preserved; unrelated features keep running. */}
      if(!this.stopped){this.timer=setTimeout(cycle,result?.more?500:this.intervalMs);this.timer.unref?.();}
    };
    this.timer=setTimeout(cycle,1000);this.timer.unref?.();
  }
  stop() {this.stopped=true;clearTimeout(this.timer);this.timer=null;this.controller.abort();}
}
