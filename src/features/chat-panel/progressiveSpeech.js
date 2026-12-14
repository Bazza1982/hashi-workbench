import { decodeSpeechPayload } from './speechPresentation.js';

const ID = /^[0-9a-f-]{36}$/u;
const headers = { 'Content-Type': 'application/json', 'X-HASHI-Speech': '1' };
function invalid() { return Object.assign(new Error('speech_response_invalid'), { code: 'speech_response_invalid' }); }

// The delivery chain prefers MP3 for the chat bubble; Ogg stays accepted so a
// provider upgrade does not have to land in lockstep with this player.
const AUDIO_TYPES = new Set(['audio/ogg', 'audio/mpeg']);

function audioMatchesType(mediaType, bytes) {
  if (mediaType === 'audio/ogg') return String.fromCharCode(...bytes.subarray(0, 4)) === 'OggS';
  if (mediaType !== 'audio/mpeg' || bytes.length < 3) return false;
  if (String.fromCharCode(...bytes.subarray(0, 3)) === 'ID3') return true;
  return bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
}
async function json(response) {
  const body = await response.json().catch(() => null);
  if (!response.ok || body?.ok !== true) {
    throw Object.assign(new Error(String(body?.error_message || body?.error || 'HTTP_' + response.status)), {
      code: String(body?.error_code || body?.code || 'HTTP_' + response.status), status: response.status,
    });
  }
  return body;
}
function pause(ms, signal) {
  signal.throwIfAborted();
  return new Promise((resolve,reject) => {
    const abort=()=>{ clearTimeout(timer); reject(signal.reason); };
    const timer=setTimeout(()=>{ signal.removeEventListener('abort',abort); resolve(); },ms);
    signal.addEventListener('abort',abort,{once:true});
  });
}

// Decoded playback is current + next only. Compressed blob URLs retain the same
// replay ability as the former complete asset, and are revoked on disposal.
// All HTTP steps are short and <=256 KiB; no model credentials reach the browser.
export class ProgressiveSpeechStream {
  constructor(path, requester, { signal, pollIntervalMs = 350, persistent = false, connectionId = '', preview = false, onStatus } = {}) {
    Object.assign(this,{path,pollIntervalMs,preview});
    // Browser fetch requires its Window receiver or a plain function call.
    this.requester=(url,init)=>requester(url,init);
    Object.assign(this,{persistent,connectionId,onStatus});
    this.controller = new AbortController();
    this.cache = new Map();
    this.pending = new Map();
    this.played = 0;
    this.total = null;
    this.closed = false;
    this.stopped = false;
    this.leave = () => this.dispose();
    this.outerSignal = signal;
    signal?.addEventListener('abort',this.leave,{once:true});
    globalThis.addEventListener?.('pagehide',this.leave);
    if (signal?.aborted) this.dispose();
    this.heartbeat = setInterval(() => {
      if (!this.closed) void this.status(0).catch(() => {});
    },10000);
    this.heartbeat.unref?.();
  }
  async step(suffix = '', options = {}) {
    this.controller.signal.throwIfAborted();
    const query=this.connectionId?(suffix.includes('?')?'&':'?')+'connection_id='+encodeURIComponent(this.connectionId):'';
    return this.requester(this.path + suffix + query,{
      ...options, headers: { ...headers, ...(this.playbackToken ? { 'X-Workbench-Playback': this.playbackToken } : {}) },
      signal: AbortSignal.any([this.controller.signal,AbortSignal.timeout(30000)]),
    });
  }
  async status(from) {
    const body=await json(await this.step('?from='+from+'&played='+this.played));
    if (body.protocol !== 'speech-parts-v1' || !['running','completed','failed'].includes(body.state)
        || !Array.isArray(body.parts) || body.parts.length>2
        || !Number.isSafeInteger(body.available) || body.available<0) throw invalid();
    if (body.total != null) {
      if (!Number.isSafeInteger(body.total) || body.total<0 || body.available>body.total) throw invalid();
      this.total=body.total;
    }
    if (this.persistent && /^[a-f0-9]{64}$/.test(body.playback_token || '')) this.playbackToken=body.playback_token;
    if(this.persistent&&body.state==='failed'&&body.can_retry===false){this.partial=true;this.total=body.available;}
    if (body.result?.skipped) this.skipped=true;
    if(body.reading)this.onStatus?.(body.reading);
    if(this.persistent){this.canRetry=body.can_retry===true;if(body.state!=='running')clearInterval(this.heartbeat);}
    return body;
  }
  acknowledge(count) {
    this.played=Math.max(this.played,count);
    // Wake the bounded producer at the actual playback boundary, not download.
    if (!this.closed) void this.status(0).catch(()=>{});
  }
  part(index) {
    if (this.cache.has(index)) return Promise.resolve(this.cache.get(index));
    if (this.total != null && index >= this.total) return Promise.resolve(null);
    if (this.pending.has(index)) return this.pending.get(index);
    const task=this.receive(index).finally(()=>this.pending.delete(index));
    this.pending.set(index,task);
    return task;
  }
  async receive(index) {
    for (;;) {
      const status=await this.status(index);
      if (this.skipped) { this.release(); return null; }
      const metadata=status.parts.find(p=>p.index===index);
      if (metadata) {
        const size=Number(metadata.size_bytes);
        const mediaType=metadata.media_type;
        if (!AUDIO_TYPES.has(mediaType) || !Number.isSafeInteger(size) || size<=0) throw invalid();
        const received=[];
        for (let offset=0;offset<size;) {
          const response=await this.step('/audio?part='+index+'&offset='+offset);
          if (!response.ok) await json(response);
          const bytes=new Uint8Array(await response.arrayBuffer());
          if (!bytes.length || bytes.length>262144 || offset+bytes.length>size
              || Number(response.headers.get('x-hashi-audio-offset'))!==offset
              || Number(response.headers.get('x-hashi-audio-size'))!==size) throw invalid();
          received.push(bytes); offset+=bytes.length;
        }
        const complete=new Uint8Array(size);
        let cursor=0;
        for (const bytes of received) { complete.set(bytes,cursor); cursor+=bytes.length; }
        if (metadata.sha256 && globalThis.crypto?.subtle) {
          const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',complete));
          if (Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')!==metadata.sha256) throw invalid();
        }
        if (!audioMatchesType(mediaType, complete)) throw invalid();
        this.controller.signal.throwIfAborted();
        const url=URL.createObjectURL(new Blob([complete],{type:mediaType}));
        const part={...metadata,url};
        this.cache.set(index,part);
        if (status.state==='completed' && this.cache.size===this.total) this.release();
        return part;
      }
      if(this.persistent&&this.partial&&index>=status.available)return null;
      if (status.state==='failed') {
        const failure=status.failure || {};
        throw Object.assign(new Error(failure.error_message || 'Speech generation failed.'),{
          code:failure.error_code || 'speech_generation_failed',part:index,retryable:true,
        });
      }
      if (status.state==='completed') return null;
      await pause(this.pollIntervalMs,this.controller.signal);
    }
  }
  async retry() {
    if (this.stopped) throw Object.assign(new Error('speech_cancelled'),{code:'speech_cancelled'});
    if(this.persistent&&!this.canRetry)throw Object.assign(new Error('speech_reading_interrupted'),{code:'speech_reading_interrupted'});
    await json(await this.step('/retry',{method:'POST',body:'{}'}));
  }
  release() {
    if (this.closed) return;
    this.closed=true;
    clearInterval(this.heartbeat);
    if (this.preview) return;
    try {
      const suffix=this.persistent?'/cancel':'';
      const query=this.connectionId?'?connection_id='+encodeURIComponent(this.connectionId):'';
      Promise.resolve(this.requester(this.path+suffix+query,{method:this.persistent?'POST':'DELETE',
        headers,body:this.persistent?'{}':undefined,keepalive:true,
        signal:AbortSignal.timeout(30000)})).catch(()=>{});
    } catch { /* Server lease also cleans abandoned jobs. */ }
  }
  stop() {
    this.stopped=true;
    this.controller.abort();
    this.release();
  }
  dispose() {
    this.stop();
    this.outerSignal?.removeEventListener('abort',this.leave);
    globalThis.removeEventListener?.('pagehide',this.leave);
    for (const part of this.cache.values()) URL.revokeObjectURL(part.url);
    this.cache.clear();
  }
}

export async function requestProgressiveSpeech(agentId,text,reason,sourceLanguage='',fetchImpl=fetch,options={}) {
  const response=await fetchImpl('/api/agents/'+encodeURIComponent(agentId)+'/speech',{
    method:'POST',headers,signal:AbortSignal.any([
      ...(options.signal?[options.signal]:[]),AbortSignal.timeout(30000),
    ]),
    body:JSON.stringify({text,reason,source_language:sourceLanguage,delivery:'job',progressive:true,
      ...(options.connectionId?{connection_id:options.connectionId}:{}),
      ...(options.persistent?{persist:true,source:options.source||{}}:{} )}),
  });
  const body=await json(response);
  // Older Workbench servers remain compatible; only a negotiated protocol may
  // be treated as a stream. Never reinterpret an old whole-asset response.
  if (response.status!==202) return decodeSpeechPayload(body);
  if (!ID.test(body.job_id) || body.protocol!=='speech-parts-v1') {
    if (ID.test(body.job_id)) {
      void fetchImpl('/api/agents/'+encodeURIComponent(agentId)+'/speech/jobs/'+body.job_id,
        {method:'DELETE',headers}).catch(()=>{});
    }
    throw invalid();
  }
  // F39: the server negotiates temporary delivery when it cannot store the reading.
  // That audio is still valid; only the durable id is missing.
  const temporary=options.persistent===true&&body.storage_degraded==='speech_storage_unavailable';
  if(options.persistent&&!temporary&&body.reading?.id!==body.job_id)throw invalid();
  const saved=options.persistent===true&&!temporary;
  options.onCreated?.(body.reading);
  const stream=new ProgressiveSpeechStream('/api/agents/'+encodeURIComponent(agentId)
    +(saved?'/speech/readings/':'/speech/jobs/')+body.job_id,fetchImpl,saved?options:{...options,persistent:false});
  try {
    const first=await stream.part(0);
    if (!first) { stream.dispose(); return null; }
    // Same metadata surface consumed by read-aloud/fallback presentation.
    return { dataUrl:first.url,stream,requestId:first.request_id,sizeBytes:first.size_bytes,
      ...(saved?{readingId:body.job_id}:{}),
      ...(temporary?{storageDegraded:true}:{}),
      provider:first.provider,profile:first.profile,voiceName:first.voice_name,
      notice:first.notice,fallbackFrom:first.fallback_from,
      fallbackReason:first.fallback_reason,fallbackReasonCode:first.fallback_reason_code };
  } catch (error) { stream.dispose(); throw error; }
}
