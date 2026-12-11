'use strict';
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {randomUUID}=require('node:crypto');
const CHANNELS=['workbench:presence-state','workbench:presence-complete','workbench:presence-caption'];
const ID=/^[A-Za-z0-9_.:-]{1,160}$/u;
function loopback(value) {
  const url=new URL(value);
  if(url.protocol!=='http:' || !['127.0.0.1','[::1]','localhost'].includes(url.hostname)
    || url.username || url.password || url.search || url.hash || url.pathname!=='/')throw new Error('presence_loopback_required');
  return url.origin;
}
function configuredOrigin(settingsFile) {
  const settings=JSON.parse(fs.readFileSync(settingsFile,'utf8').replace(/^\uFEFF/u,''));
  const port=settings.ApiPort;
  if(!Number.isInteger(port) || port<1 || port>65535)throw new Error('presence_configuration_unavailable');
  return loopback('http://127.0.0.1:'+port+'/');
}
function sanitize(value={}) {
  if(!Array.isArray(value.instances) || value.instances.length>16
    || value.instances.some(x=>typeof x!=='string' || !ID.test(x)))throw new Error('presence_state_invalid');
  const media=value.media;
  if(media && (!['instance_id','agent_id','session_id','call_id'].every(k=>typeof media[k]==='string' && ID.test(media[k]))
    || !Number.isSafeInteger(media.context_generation) || media.context_generation<1
    || !['phone','call'].includes(media.transport) || typeof media.active!=='boolean' || typeof media.muted!=='boolean'
    || typeof media.phase!=='string' || !ID.test(media.phase)))throw new Error('presence_media_invalid');
  return {instances:[...new Set(value.instances)],media:media?Object.fromEntries(
    ['instance_id','agent_id','session_id','context_generation','call_id','transport','phase','active','muted'].map(k=>[k,media[k]])):null};
}
function sanitizeCaption(value={}) {
  const fields=['target','caption_id','sequence','speaker','phase','text','source','call_id','speech_id'];
  const t=value.target;
  if(Object.keys(value).some(k=>!fields.includes(k)) || !t ||
    Object.keys(t).some(k=>!['instance_id','agent_id','session_id','context_generation','route_revision'].includes(k)) ||
    !['instance_id','agent_id','session_id'].every(k=>typeof t[k]==='string'&&ID.test(t[k])) ||
    !Number.isSafeInteger(t.context_generation)||t.context_generation<1||
    !Number.isSafeInteger(t.route_revision)||t.route_revision<0||
    typeof value.caption_id!=='string'||!ID.test(value.caption_id)||
    !Number.isSafeInteger(value.sequence)||value.sequence<1||
    !['user','assistant'].includes(value.speaker)||
    !['draft','preparing','playing','final','ended','interrupted'].includes(value.phase)||
    typeof value.text!=='string'||value.text.length>262144||
    !['text','phone','call','voice'].includes(value.source)||
    !['call_id','speech_id'].every(k=>typeof value[k]==='string'&&(!value[k]||ID.test(value[k]))))
    throw new Error('presence_caption_invalid');
  return Object.fromEntries(fields.map(k=>[k,value[k]]));
}

function installPresenceBridge({ipcMain,getWindow,origin,showWindow,fetchImpl=globalThis.fetch,env=process.env,readToken,
  schedule=setTimeout,cancel=clearTimeout,onState=()=>{}}) {
  const bridgeId=randomUUID(),pending=new Map();
  let fixedBase='';
  try{if(env.HASHI_WORKBENCH_PRESENCE_URL)fixedBase=loopback(env.HASHI_WORKBENCH_PRESENCE_URL);}
  catch{return {enabled:false,dispose(){}};}
  const presenceData=path.join(env.APPDATA || path.join(os.homedir(),'AppData','Roaming'),'AgentPresence');
  const settingsFile=env.HASHI_WORKBENCH_PRESENCE_SETTINGS_FILE || path.join(presenceData,'settings.json');
  const tokenFile=env.HASHI_WORKBENCH_PRESENCE_TOKEN_FILE || path.join(presenceData,'ap-token');
  const token=readToken || (()=>{try{return fs.readFileSync(tokenFile,'utf8').trim();}catch{return '';}});
  let stopped=false,ready=false,state={instances:[],media:null},abort=null,retry=null,captionSequence=0;
  const trusted=event=>{
    const window=getWindow();
    if(!window || window.isDestroyed() || event?.sender!==window.webContents || event.senderFrame?.parent)return false;
    try{return new URL(event.senderFrame?.url || event.sender.getURL()).origin===origin;}catch{return false;}
  };
  const request=async(route,body,signal)=>{
    const secret=token();if(secret.length<16)throw new Error('presence_unavailable');
    const base=fixedBase || configuredOrigin(settingsFile);
    const response=await fetchImpl(base+route,{method:'POST',redirect:'error',signal,
      headers:{'Content-Type':'application/json','X-AP-Token':secret},body:JSON.stringify(body)});
    if(!response.ok)throw new Error('presence_unavailable');
    return response.json();
  };
  const update=()=>{if(ready)void request('/v1/workbench/state',{bridge_id:bridgeId,...state},
    AbortSignal.timeout(3000)).catch(()=>{});};
  const complete=async receipt=>{
    const entry=pending.get(receipt?.request_id);
    if(!entry || !['opened','accepted','failed'].includes(receipt.result))throw new Error('presence_receipt_unknown');
    if(receipt.error_code && (typeof receipt.error_code!=='string' || !ID.test(receipt.error_code)))throw new Error('presence_receipt_invalid');
    pending.delete(receipt.request_id);cancel(entry.timer);
    await request('/v1/workbench/receipt',{request_id:receipt.request_id,bridge_id:bridgeId,
      result:receipt.result,error_code:receipt.error_code || '',media:state.media},AbortSignal.timeout(3000));
  };
  async function poll() {
    if(stopped || !ready)return;
    abort=new AbortController();let retryMs=50;
    try{
      const body=await request('/v1/workbench/poll',{bridge_id:bridgeId,...state},AbortSignal.any([abort.signal,AbortSignal.timeout(25_000)]));
      const intent=body.intent;
      if(intent)retryMs=0;
      if(intent && ID.test(intent.request_id) && Date.parse(intent.expires_at)>Date.now()) {
        const window=getWindow();
        if(!window || window.isDestroyed() || new URL(window.webContents.getURL()).origin!==origin)throw new Error('presence_window_unavailable');
        if(!pending.has(intent.request_id)) {
          const timer=schedule(()=>{void complete({request_id:intent.request_id,result:'failed',error_code:'desktop_outcome_unknown'}).catch(()=>{});},
            Math.max(1,Date.parse(intent.expires_at)-Date.now()+1000));
          pending.set(intent.request_id,{timer});
          showWindow();window.webContents.send('workbench:presence-intent',intent);
        }
      }
    }catch{retryMs=1000;/* AP is optional. No token or raw intent is logged, no dial is replayed. */}
    finally{abort=null;if(!stopped && ready)retry=schedule(poll,retryMs);}
  }
  ipcMain.handle(CHANNELS[0],async(event,payload)=>{
    if(!trusted(event))return {ok:false,error_code:'presence_sender_forbidden'};
    try{
      state=sanitize(payload);onState(state.media);
      if(!ready){ready=true;void poll();}else update();
      return {ok:true};
    }catch{return {ok:false,error_code:'presence_state_invalid'};}
  });
  ipcMain.handle(CHANNELS[1],async(event,receipt)=>{
    if(!trusted(event))return {ok:false,error_code:'presence_sender_forbidden'};
    try{await complete(receipt);return {ok:true};}
    catch{return {ok:false,error_code:'presence_receipt_unknown'};}
  });
  ipcMain.handle(CHANNELS[2],async(event,payload)=>{
    if(!trusted(event))return {ok:false,error_code:'presence_sender_forbidden'};
    try {
      // This producer belongs to main and survives renderer reloads.
      const caption={...sanitizeCaption(payload),sequence:++captionSequence};
      return await request('/v1/workbench/caption',{bridge_id:bridgeId,caption},AbortSignal.timeout(4000));
    }catch{return {ok:false,error_code:'presence_caption_unavailable'};}
  });

  return {media:()=>state.media,dispose(){
    stopped=true;ready=false;abort?.abort();if(retry)cancel(retry);
    for(const value of pending.values())cancel(value.timer);
    pending.clear();for(const channel of CHANNELS)ipcMain.removeHandler(channel);
  }};
}
module.exports={installPresenceBridge,sanitize,sanitizeCaption,loopback,configuredOrigin};
