import { Worker } from 'node:worker_threads';
import { FileShareError } from './fileshare_store.js';

export const FILESHARE_PREVIEW_LIMITS = Object.freeze({
  sourceBytes:32*1024*1024, resultBytes:4*1024*1024, textBytes:2*1024*1024,
  timeoutMs:15000, concurrency:2, rows:500, columns:64, sheets:64, pages:500,
});
let active = 0;
export function generateFileSharePreview(bytes, filename, page=0, {signal,timeoutMs=FILESHARE_PREVIEW_LIMITS.timeoutMs,operation='preview',focus=null}={}) {
  if(bytes.length>FILESHARE_PREVIEW_LIMITS.sourceBytes) return Promise.reject(new FileShareError('fileshare_preview_limit','This file is too large for an inline preview.',413));
  if(signal?.aborted)return Promise.reject(new FileShareError('fileshare_preview_cancelled','Preview cancelled.',499));
  if(active>=FILESHARE_PREVIEW_LIMITS.concurrency)return Promise.reject(new FileShareError('fileshare_preview_busy','Preview processing is busy. Try again shortly.',429));
  active++;
  const input=Uint8Array.from(bytes);
  return new Promise((resolve,reject)=>{
    let settled=false,worker;
    const finish=async(error,result)=>{
      if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
      await worker?.terminate().catch(()=>{});active--;
      if(error)reject(error);else resolve(result);
    };
    const abort=()=>void finish(new FileShareError('fileshare_preview_cancelled','Preview cancelled.',499));
    const timer=setTimeout(()=>void finish(new FileShareError('fileshare_preview_timeout','Preview processing timed out.',422)),timeoutMs);
    try {
      worker=new Worker(new URL('./fileshare_preview_worker.js',import.meta.url),{
        workerData:{bytes:input,filename,page,operation,focus,limits:operation==='index'?{...FILESHARE_PREVIEW_LIMITS,rows:10000,columns:512}:FILESHARE_PREVIEW_LIMITS},transferList:[input.buffer],
        execArgv:[],resourceLimits:{maxOldGenerationSizeMb:128,stackSizeMb:4},
      });
      worker.once('message',message=>{
        if(!message.ok)return void finish(new FileShareError(message.code||'fileshare_preview_invalid','Preview could not be generated.',message.status||422));
        if(Buffer.byteLength(JSON.stringify(message.preview))>FILESHARE_PREVIEW_LIMITS.resultBytes)
          return void finish(new FileShareError('fileshare_preview_limit','The preview exceeds its display limit.',413));
        void finish(null,message.preview);
      });
      worker.once('error',error=>void finish(new FileShareError(error.code==='ERR_WORKER_OUT_OF_MEMORY'?'fileshare_preview_limit':'fileshare_preview_invalid','Preview could not be generated.',error.code==='ERR_WORKER_OUT_OF_MEMORY'?413:422)));
      worker.once('exit',()=>void finish(new FileShareError('fileshare_preview_invalid','Preview could not be generated.',422)));
      signal?.addEventListener('abort',abort,{once:true});
      if(signal?.aborted)abort();
    } catch { void finish(new FileShareError('fileshare_preview_invalid','Preview could not be generated.',422)); }
  });
}
export function generateFileShareIndexPage(bytes,filename,page=0,options={}) {
  return generateFileSharePreview(bytes,filename,page,{...options,operation:'index'});
}
