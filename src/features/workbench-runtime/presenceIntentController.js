const ID=/^[A-Za-z0-9_.:-]{1,160}$/u;
const sameInstance=(a,b)=>typeof a==='string' && typeof b==='string' && a.toLowerCase()===b.toLowerCase();
const targetKeys=['agent_id','session_id','context_generation'];
const sameMediaTarget=(a,b)=>a && b && sameInstance(a.instance_id,b.instance_id) && targetKeys.every(k=>a[k]===b[k]);
const ACTIONS=new Set(['open_workbench','start_phone','start_call','hangup','toggle_mute','stop_speech','toggle_camera']);
export function validPresenceIntent(value,now=Date.now()) {
  const t=value?.target,expires=Date.parse(value?.expires_at);
  return value && Object.keys(value).every(k=>['request_id','action','target','expires_at','call_id'].includes(k))
    && typeof value.request_id==='string' && ID.test(value.request_id)
    && typeof value.expires_at==='string' && value.expires_at.length<=64 && ACTIONS.has(value.action) && t
    && ['instance_id','agent_id','session_id'].every(k=>typeof t[k]==='string' && ID.test(t[k]))
    && Number.isSafeInteger(t.context_generation) && t.context_generation>0
    && Number.isSafeInteger(t.route_revision) && t.route_revision>=0
    && Number.isFinite(expires) && expires>now && expires<=now+30_000
    && (!['hangup','toggle_mute','stop_speech','toggle_camera'].includes(value.action) || (typeof value.call_id==='string' && ID.test(value.call_id)));
}
export function samePresenceTarget(a,b) {
  return sameMediaTarget(a,b) && a.route_revision===b.route_revision;
}
export function presenceMediaSnapshot({call,phone,hashi}) {
  const direct=Boolean(call?.active || (call?.scope && call?.callId && !phone?.activeCall)),p=direct?call:phone;
  const scope=direct?call?.scope:(phone?.boundScope || phone?.projection?.scope);
  const callId=direct?call?.callId:(scope?.call_id || phone?.projection?.scope?.call_id);
  const connection=hashi?.connections?.find(c=>c.id===scope?.connection_id);
  const instance=scope?.instance_id || connection?.authenticated_instance_id
    || (scope?.connection_id===hashi?.active_connection?hashi?.authenticated_instance_id:'');
  if(!scope || !callId || !instance)return null;
  return {instance_id:instance,agent_id:scope.agent_id,session_id:scope.session_id,
    context_generation:scope.context_generation,call_id:callId,transport:direct?'call':'phone',
    phase:direct?call.stage:(phone.projection?.phase || 'idle'),
    active:direct?Boolean(call?.active):Boolean(p?.activeCall || p?.ending),muted:Boolean(p?.muted)};
}
/** Coordinates existing owners. It neither creates a Session nor retries a dial. */
export function createPresenceIntentController({getSnapshot,selectConnection,selectSession,openAgent,readContext,
  now=Date.now,schedule=setTimeout,cancel=clearTimeout}) {
  const seen=new Map(),waiters=new Set();let closed=false,inFlight=null;
  const fail=code=>{throw Object.assign(new Error(code),{code});};
  function update(){for(const wake of [...waiters])wake();}
  function waitFor(intent,predicate) {
    return new Promise((resolve,reject)=>{
      let timer;
      const finish=(error,value)=>{waiters.delete(wake);cancel(timer);error?reject(error):resolve(value);};
      const wake=()=>{try {
        if(closed)return finish(new Error('desktop_bridge_closed'));
        if(Date.parse(intent.expires_at)<=now())return finish(new Error('desktop_intent_expired'));
        const s=getSnapshot();if(predicate(s))finish(null,s);
      }catch(e){finish(e);}};
      timer=schedule(()=>finish(new Error('desktop_intent_expired')),Math.max(1,Date.parse(intent.expires_at)-now()));
      waiters.add(wake);wake();
    });
  }
  const fresh=intent=>{if(Date.parse(intent.expires_at)<=now())fail('desktop_intent_expired');};
  async function execute(intent,signal) {
    const t=intent.target;
    const readTarget=()=>readContext(connection,t.instance_id,{signal});
    let s=getSnapshot(),media=presenceMediaSnapshot(s);
    if(['hangup','toggle_mute','stop_speech','toggle_camera'].includes(intent.action)) {
      if(!media?.active || media.call_id!==intent.call_id
        || !sameMediaTarget(media,t))
        fail('desktop_call_changed');
      fresh(intent);
      if(intent.action==='toggle_camera'){
        if(media.transport!=='call' || typeof s.call.videoToggle!=='function')fail('desktop_camera_unavailable');
        if(await s.call.videoToggle()===false)fail('desktop_camera_unavailable');
      } else if(media.transport==='phone') {
        if(intent.action==='stop_speech')await s.phone.stopSpeech();
        else if(intent.action==='hangup')await s.phone.endCall();
        else await s.phone.toggleMute(!s.phone.muted);
      } else {
        if(intent.action==='stop_speech')await s.call.stop();
        else if(intent.action==='hangup')await s.call.end();else await s.call.mute();
      }
      return 'accepted'; // Delivery acknowledgement; projection owns actual termination.
    }
    if(media?.active && (intent.action!=='open_workbench' || !sameInstance(media.instance_id,t.instance_id)))fail('desktop_call_busy');
    const hashiUnreachable=()=>{const s=getSnapshot();return s.offline || s.bridgeOnline===false;};
    if(intent.action==='open_workbench' && hashiUnreachable()) {
      // F29: opening the desktop surface is a local action. Waiting for HASHI to
      // come back left the request hanging until expiry and opened nothing.
      // offline-reading is a preference; an unreachable bridge counts too.
      // offline-reading is a preference; an unreachable bridge counts too.
      const h=getSnapshot().hashi,active=h?.connections?.find(c=>c.id===h.active_connection);
      const known=active?.authenticated_instance_id || h?.authenticated_instance_id || '';
      if(known && !sameInstance(known,t.instance_id))fail('desktop_connection_unavailable');
      openAgent(t.agent_id);
      return 'opened';
    }
    const matching=()=>{const h=getSnapshot().hashi;return h?.connections?.filter(c=>
      sameInstance(c.authenticated_instance_id || (c.id===h.active_connection?h.authenticated_instance_id:''),t.instance_id) && c.enabled!==false) || [];};
    await waitFor(intent,s=>!s.offline && matching().length>0);
    const matches=matching();if(matches.length!==1)fail('desktop_connection_ambiguous');
    const connection=matches[0].id;
    if(getSnapshot().hashi.active_connection!==connection) {
      if(await selectConnection(connection)===false)fail('desktop_connection_unavailable');
    }
    await waitFor(intent,s=>!s.offline && !s.selecting && s.hashi.active_connection===connection);
    const pinnedScope=getSnapshot().connectionScope;
    const selected=()=>{
      const p=getSnapshot();
      return !closed && !p.offline && !p.selecting && p.hashi.active_connection===connection && p.connectionScope===pinnedScope;
    };
    const ready=()=>{
      const p=getSnapshot(),state=p.states?.[t.agent_id];
      return selected() && p.activeAgentId===t.agent_id && state?.sessionId===t.session_id
        && state?.contextGeneration===t.context_generation;
    };
    fresh(intent);
    const resolved=await readTarget();
    if(!samePresenceTarget(resolved,t))fail('desktop_target_changed');
    if(!selected())fail('desktop_connection_changed');
    const current=getSnapshot().states?.[t.agent_id];
    if(current?.sessionId!==t.session_id || current?.contextGeneration!==t.context_generation) {
      if(typeof selectSession!=='function')fail('desktop_session_selection_unavailable');
      await selectSession(t.agent_id,t.session_id);
    }
    fresh(intent);if(!selected())fail('desktop_connection_changed');openAgent(t.agent_id);
    await waitFor(intent,s=>{
      const state=s.states?.[t.agent_id];
      return !s.offline && s.hashi.active_connection===connection && s.activeAgentId===t.agent_id
        && state?.sessionId===t.session_id && state?.contextGeneration===t.context_generation;
    });
    if(intent.action==='open_workbench')return 'opened';
    await waitFor(intent,s=>{
      const configuration=s.phone?.configurationScope;
      if(intent.action==='start_phone' && s.phone?.capability?.available===false
        && configuration?.connection_id===connection && configuration?.connection_scope===pinnedScope
        && sameMediaTarget(configuration,t))
        fail(s.phone.capability.unavailable_reason || s.phone.capability.availability?.reason
          || s.phone.capability.configuration_error || 'desktop_phone_unavailable');
      const direct=s.call?.route?.configuration_scope;
      if(intent.action==='start_call' && s.call?.route?.call_ready===false
        && direct?.connection_id===connection && direct?.connection_scope===pinnedScope
        && ['agent_id','session_id','context_generation'].every(k=>direct[k]===t[k]))
        fail('desktop_call_unavailable');
      return intent.action==='start_phone' ? s.launcher?.canStart===true : s.launcher?.canStartDirect===true;
    });
    s=getSnapshot();fresh(intent);
    if(s.hashi.active_connection!==connection || s.activeAgentId!==t.agent_id)fail('desktop_target_changed');
    if(!samePresenceTarget(await readTarget(),t))fail('desktop_target_changed');
    fresh(intent);if(!ready())fail('desktop_target_changed');s=getSnapshot();
    const admissionGuard=()=>Date.parse(intent.expires_at)>now() && ready();
    const options={admissionGuard,beforeAdmission:async()=>{
      if(!admissionGuard())return false;
      try {
        const current=await readTarget();
        return admissionGuard() && samePresenceTarget(current,t);
      }catch{return false;}
    }};
    const result=intent.action==='start_phone'
      ?await s.launcher.startCall(t.agent_id,options):await s.launcher.startDirectCall(t.agent_id,options);
    if(result===false || result?.ok===false)fail(result?.outcome_unknown || result===false ? 'desktop_outcome_unknown' : (result?.error_code || 'desktop_call_not_started'));
    await waitFor(intent,s=>{
      const value=presenceMediaSnapshot(s);
      return value?.active && sameMediaTarget(value,t);
    }).catch(()=>fail('desktop_outcome_unknown'));
    return 'accepted';
  }
  function handle(intent) {
    if(!validPresenceIntent(intent,now()))return Promise.resolve({request_id:intent?.request_id,result:'failed',error_code:'desktop_intent_invalid'});
    const key=JSON.stringify(intent),old=seen.get(intent.request_id);
    if(old)return old.key===key?old.promise:Promise.resolve({request_id:intent.request_id,result:'failed',error_code:'desktop_request_id_reused'});
    for(const [id,entry] of seen)if(entry.until<now())seen.delete(id);
    if(seen.size>=64)return Promise.resolve({request_id:intent.request_id,result:'failed',error_code:'desktop_intent_limit'});
    const control=['hangup','toggle_mute','stop_speech','toggle_camera','open_workbench'].includes(intent.action);
    if(inFlight && !control)return Promise.resolve({request_id:intent.request_id,result:'failed',error_code:'desktop_intent_busy'});
    if(!control)inFlight=intent.request_id;
    const aborter=new AbortController();
    const deadline=schedule(()=>aborter.abort(),Math.max(1,Date.parse(intent.expires_at)-now()));
    const promise=execute(intent,aborter.signal).then(result=>({request_id:intent.request_id,result}),error=>({
      request_id:intent.request_id,result:'failed',error_code:String(error.code || error.message || 'desktop_operation_failed').slice(0,160)})).finally(()=>{cancel(deadline);if(inFlight===intent.request_id)inFlight=null;});
    seen.set(intent.request_id,{key,promise,aborter,until:Date.parse(intent.expires_at)+60_000});return promise;
  }
  return {handle,update,dispose(){closed=true;for(const entry of seen.values())entry.aborter.abort();update();waiters.clear();}};
}
