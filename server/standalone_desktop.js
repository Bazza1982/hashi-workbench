import crypto from 'node:crypto';
import os from 'node:os';
import { RemoteDesktopInstallation } from './remote_desktop_installation.js';
import { StandaloneDesktopWorker } from './standalone_desktop_worker.js';

const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const fail=(code,status=400)=>{throw Object.assign(new Error(code),{code,status});};
const stable=value=>crypto.createHash('sha256').update(String(value)).digest('hex').slice(0,24);
// Re-probing spawns host.exe (CLR cold start 150-400ms). Doing that every
// second blocked frame and input requests once per second; a session/user
// change is rare, so revalidate far less often while keeping the safety net.
const TARGET_REVALIDATE_MS=15000;
const equalTarget=(a,b)=>Boolean(a&&b) && ['instance_id','capability_id','device_id','user_session_id',
  'worker_generation','physical_host_id','interactive_session_id'].every(field=>(a[field]??null)===(b[field]??null));

/** Preserve the existing desktop opt-out and recovery state; discover only this installation. */
export class StandaloneDesktopInstallation extends RemoteDesktopInstallation {
  constructor({ worker = new StandaloneDesktopWorker(), ...options } = {}) {
    super(options); this.worker=worker; this.verifiedAt=0;
    this.key=crypto.randomBytes(32).toString('hex');
    this.localGeneration=crypto.randomUUID(); this.verifyPromise=null;
  }
  async discover() {
    if(!this.config?.enabled)fail('desktop_disabled',404);
    if(this.platform!=='win32')fail('desktop_platform_unsupported',501);
    const selection=await this.worker.probe();
    const machine=stable(os.hostname());
    const user=stable(selection.user_sid);
    const session=stable(selection.user_sid+'|'+selection.session_id);
    const target={instance_id:'workbench',capability_id:'local-desktop',device_id:'device-'+machine,
      user_session_id:'user-'+user,worker_generation:'workbench-'+this.localGeneration,
      physical_host_id:'host-'+machine,interactive_session_id:'session-'+session};
    this.verifiedAt=Date.now();
    return {connection:{id:'local-desktop',enabled:true},instanceId:'workbench',target,selection};
  }
  async resolve(operation, {revalidate=false} = {}) {
    const ready=await this.prepare();
    if(revalidate || Date.now()-this.verifiedAt>=TARGET_REVALIDATE_MS) {
      if(!this.verifyPromise) {
        this.verifyPromise=(async()=>{
          const current=await this.worker.probe();
          this.verifiedAt=Date.now();
          if(current.session_id!==ready.selection.session_id || current.user_sid!==ready.selection.user_sid
              || current.is_system!==ready.selection.is_system) {
            await this.worker.close();
            this.ready=null; this.localGeneration=crypto.randomUUID(); this.key=crypto.randomBytes(32).toString('hex');
            fail('desktop_target_changed',409);
          }
          if(!this.config?.enabled || this.ready!==ready)fail('desktop_target_changed',409);
        })().finally(()=>{this.verifyPromise=null;});
      }
      await this.verifyPromise;
    }
    return ready;
  }
  async shutdown() { this.ready=null; await this.worker.close(); }
}

/** The protocol is Workbench-owned and has no HASHI gateway or Agent dependency. */
export class StandaloneDesktopService {
  constructor({installation,worker=installation.worker,now=Date.now}={}) {
    this.installation=installation;this.worker=worker;this.now=now;this.sessions=new Map();
  }
  reset(){this.sessions.clear();return this.installation.shutdown();}
  prune(){for(const [id,record] of this.sessions)if(record.expires<=this.now())this.sessions.delete(id);}
  async request(body,binding) {
    try {
      return await this.dispatch(body,binding);
    } catch(error) {
      const code=/^desktop_[a-z0-9_]{1,80}$/.test(error.code||'')?error.code:'desktop_worker_failed';
      const status=Number(error.status)||503;
      return Response.json({ok:false,error_code:code,layer:'windows',
        retryable:['desktop_capture_busy','desktop_session_expired','desktop_target_changed','desktop_worker_unavailable'].includes(code)},
      {status});
    }
  }
  async dispatch(body,binding) {
    const operation=body.operation,client=body.client_id;
    // Only clients with a patch decoder may receive source-side deltas.
    const patchCapable=body.patch_capable===true;
    if(!ID.test(client||''))fail('desktop_invalid_client');
    this.prune();
    if(operation==='targets')return Response.json({ok:true,targets:[binding.target],protocol_version:1});
    if(operation==='open') {
      if(!equalTarget(body.target,binding.target))fail('desktop_target_changed',409);
      if(this.sessions.size>=8)fail('desktop_session_limit',429);
      const id='desktop-'+crypto.randomUUID();
      const record={client,expires:this.now()+60000,workerEpoch:null,opening:true,queue:Promise.resolve(),controlQueue:Promise.resolve(),pending:0};
      this.sessions.set(id,record);
      try {
        await this.worker.start(binding.selection);
        record.workerEpoch=this.worker.epoch;
        const info=await this.worker.invoke(binding.selection,'desktop_info',{},client,id);
        if(this.sessions.get(id)!==record)fail('desktop_session_expired',410);
        record.opening=false;
        return Response.json({ok:true,session_id:id,binding:binding.target,...info});
      } catch(error){this.sessions.delete(id);throw error;}
    }
    const id=body.session_id, record=this.sessions.get(id);
    if(!record || record.opening)fail('desktop_session_expired',410);
    if(record.client!==client)fail('desktop_session_forbidden',403);
    if(!this.worker.isAlive() || record.workerEpoch!==this.worker.epoch){
      this.sessions.delete(id);fail('desktop_session_expired',410);
    }
    record.expires=this.now()+60000;
    const mapping={previews:'desktop_previews',frame:'desktop_frame',view:'desktop_view',
      control:'desktop_control',input:'desktop_input',close:'desktop_close'};
    if(!mapping[operation])fail('desktop_invalid_operation');
    let args={};
    if(operation==='frame') {
      // Every caller keeps its cursor: an unchanged screen must answer 204
      // instead of re-encoding a frame per poll. Only a caller that asked for
      // patches may receive deltas; without that flag the capture source turns
      // each change into a single whole keyframe.
      args={after_frame:String(body.after_frame||'').slice(0,160), patches:patchCapable};
      if(body.refresh_profile)args.refresh_profile=body.refresh_profile;
      if(body.video)args.video=body.video;
      // The worker owns the capture engine, so the tier has to travel with
      // the frame request; dropping it silently kept Turbo unreachable.
      if(['classic','turbo_tiles','gpu_video'].includes(body.engine_mode))args.engine_mode=body.engine_mode;
      // A picture preset has to reach the capture itself; forwarding the
      // frame without it kept the worker at its own default ceiling.
      if(body.max_width!==undefined||body.max_height!==undefined){args.max_width=body.max_width;args.max_height=body.max_height;}
    } else if(operation==='previews' || operation==='view')args=body.options||{};
    else if(operation==='input')args={lease_id:body.lease_id,event:body.event};
    else if(operation==='control') {
      if(!['acquire','heartbeat','release'].includes(body.mode))fail('desktop_invalid_control');
      if(body.mode!=='acquire' && !ID.test(body.lease_id||''))fail('desktop_invalid_lease');
      args={mode:body.mode,lease_id:body.mode==='acquire'?'manual-'+crypto.randomUUID():body.lease_id,ttl:8};
    }
    const call=async()=>{
      if(this.sessions.get(id)!==record || !this.worker.isAlive() || record.workerEpoch!==this.worker.epoch)
        fail('desktop_session_expired',410);
      return this.worker.invoke(binding.selection,mapping[operation],args,client,id);
    };
    let result;
    try {
      if(['frame','previews'].includes(operation)) result=await call();
      else if(['control','close'].includes(operation)) {
        // Control heartbeat/release (and close) must never be starved or
        // rate-limited behind a backlog of queued input events.
        const task=record.controlQueue.then(call);
        record.controlQueue=task.catch(()=>{});
        result=await task;
      }
      else {
        if(record.pending>=64)fail('desktop_worker_busy',429);
        record.pending+=1;
        const task=record.queue.then(call);
        record.queue=task.catch(()=>{});
        try { result=await task; } finally { record.pending-=1; }
      }
    } finally { if(operation==='close')this.sessions.delete(id); }
    if(operation==='previews' && this.sessions.get(id)!==record)fail('desktop_session_expired',410);
    if(operation==='frame') {
      const raw=JSON.stringify(result.meta||{});
      if(raw.length>8192)fail('desktop_invalid_frame',502);
      const headers={'X-Desktop-Meta':raw,'Cache-Control':'no-store'};
      if(result.jpeg!=null) {
        const jpeg=Buffer.from(result.jpeg,'base64');
        if(jpeg.length>2097152 || jpeg[0]!==255 || jpeg[1]!==216)fail('desktop_invalid_frame',502);
        headers['Content-Type']='image/jpeg';
        return new Response(jpeg,{status:200,headers});
      }
      if(result.video!=null) {
        const video=Buffer.from(result.video,'base64');
        if(!video.length || video.length>2097152 || result.meta?.payload_length!==video.length
            || result.meta.codec!=='h264' || result.meta.keyframe!==true)fail('desktop_invalid_frame',502);
        headers['Content-Type']='video/h264';
        headers['X-Desktop-Keyframe']='1';
        return new Response(video,{status:200,headers});
      }
      if(result.payload!=null) {
        // The capture source already diffed and encoded each patch once, so
        // these bytes travel to the stream exactly as produced -- but only to
        // a caller that said it can apply them.
        if(!patchCapable)fail('desktop_invalid_frame',502);
        const patches=Buffer.from(result.payload,'base64');
        const declared=Number(result.meta?.payload_length);
        if(patches.length>2097152 || patches.length!==declared)fail('desktop_invalid_frame',502);
        headers['Content-Type']='application/octet-stream';
        return new Response(patches,{status:200,headers});
      }
      return new Response(null,{status:204,headers});
    }
    return Response.json({ok:true,...result});
  }
}
