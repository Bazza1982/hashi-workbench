/** Fixed product entrances share foreground media admission, never a fallback. */
export function createCallLauncher({call,phone,translation={},activeAgentId,onOpenAgent,onOpenTranslation,onOpenSetup,mediaGate={current:false}}) {
  const active=Boolean(call.active || phone.activeCall || translation.activeCall);
  const reveal=direct=>{
    const id=direct?call.scope?.agent_id:(translation.activeCall?translation:phone).projection?.scope?.agent_id;
    if(id)onOpenAgent?.(id);
    if(direct)return call.returnToCall();
    const view=globalThis.window;
    view?.dispatchEvent(new view.Event('hashi-workbench:reveal-live-call'));
  };
  const connecting=call.stage==='connecting';
  const busy=active || mediaGate.current || call.route?.busy===true;
  const directReady=Boolean(call.active || (call.enabled===true && call.route?.call_ready===true));
  const phoneTransportConfigured=Boolean(phone.activeCall
    || (phone.capability?.available===true && phone.capability?.protocol_version==='1.0'));
  const canAttemptDirect=!busy && !connecting && directReady;
  const canStartPhone=!busy && !connecting && Boolean(phone.canStart);
  const canStartTranslation=!busy && !connecting && Boolean(translation.canStart);
  const translationConfigured=Boolean(translation.activeCall
    || (translation.capability?.available===true && translation.capability?.protocol_version==='1.0'));
  // Held before the first await, shared across renders by the root owner.
  const admit=async action=>{
    if(mediaGate.current)return false;
    mediaGate.current=true;
    try{return await action();}finally{mediaGate.current=false;}
  };
  const launchDirect=async (agentId,options={})=>{
    try {
      if(typeof options.admissionGuard==='function' && options.admissionGuard()!==true)return {ok:false,error_code:'desktop_intent_expired'};
      call.prepareMedia?.({camera:true});
      return typeof options.admissionGuard==='function'
        ? await call.startDirect(agentId,true,options) : await call.startDirect(agentId,true);
    } catch(error) {
      call.launchFailed?.(error,agentId);
      return false;
    }
  };
  const startCall=async(agentId=activeAgentId,options={})=>{
    if(translation.activeCall)return false;
    if(active)return reveal(Boolean(call.active));
    if(!canStartPhone)return false;
    if(agentId!==activeAgentId){onOpenAgent?.(agentId);return;}
    return admit(()=>typeof options.admissionGuard==='function' ? phone.startCall(options) : phone.startCall());
  };
  const startDirectCall=async(agentId=activeAgentId,options={})=>{
    if(translation.activeCall)return false;
    if(active)return reveal(Boolean(call.active));
    if(!canAttemptDirect)return false;
    if(agentId!==activeAgentId){onOpenAgent?.(agentId);return;}
    return admit(()=>launchDirect(agentId,options));
  };
  const openTranslation=(agentId=activeAgentId)=>{
    if(translation.activeCall)return reveal(false);
    if(!canStartTranslation || mediaGate.current)return false;
    if(agentId!==activeAgentId){onOpenAgent?.(agentId);return;}
    return onOpenTranslation?.();
  };
  const startTranslation=async(agentId=activeAgentId,options={})=>{
    if(!canStartTranslation || agentId!==activeAgentId)return false;
    return admit(()=>translation.startCall(options));
  };
  // A wired service has a usable transport; starting it also needs an idle
  // media gate. Setup answers "this service is not wired", never "not now".
  const wired=entrypoint=>entrypoint==='phone'?phoneTransportConfigured:entrypoint==='call'?directReady:translationConfigured;
  // Product entrances remain reachable; admission is enforced only by the start methods.
  const openEntry=(entrypoint,agentId=activeAgentId,{blocked=false}={})=>{
    if(!['phone','call','translate'].includes(entrypoint))return false;
    if(agentId!==activeAgentId){onOpenAgent?.(agentId);return false;}
    const ownActive=entrypoint==='phone'?phone.activeCall:entrypoint==='call'?call.active:translation.activeCall;
    if(ownActive)return reveal(entrypoint==='call');
    if(!wired(entrypoint))return onOpenSetup?onOpenSetup(entrypoint,agentId,{busy:blocked}):false;
    const ready=entrypoint==='phone'?canStartPhone:entrypoint==='call'?canAttemptDirect:canStartTranslation;
    // A wired, idle entrance starts the product directly. A wired entrance that
    // is merely busy keeps its start protection and reports back so the header
    // can say why nothing started; the setup panel is reserved for services
    // that are not wired at all.
    if(!ready || blocked)return {ok:false,reason:blocked || busy || connecting?'media_busy':'entry_unavailable',entrypoint};
    return entrypoint==='phone'?startCall(agentId):entrypoint==='call'?startDirectCall(agentId):openTranslation(agentId);
  };
  return {...phone,activeCall:active,openEntry,
    phoneActive:Boolean(phone.activeCall),directActive:Boolean(call.active),
    translationActive:Boolean(translation.activeCall),translationConfigured,
    phoneConfigured:phoneTransportConfigured,
    callConfigured:Boolean(call.active || directReady),
    busy:busy || connecting,canStart:canStartPhone,canStartDirect:canAttemptDirect,canStartTranslation,
    startCall,startDirectCall,openTranslation,startTranslation,returnToCall:()=>reveal(Boolean(call.active)),
  };
}
