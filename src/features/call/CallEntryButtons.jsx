import { useEffect,useState } from 'react';
import { LiveCallButton, LiveVideoButton } from '../live-call/LiveCallUI.jsx';
import { TranslationButton } from '../translate/TranslationUI.jsx';
import { serviceSetupText } from './serviceSetupText.js';

const BUSY_HINT_MS=4000;

/** Shared fixed entries for normal headers and the Simple composer. */
export default function CallEntryButtons({liveCall,agentId,language,disabled=false,onReturn}) {
  const [busyHint,setBusyHint]=useState('');
  useEffect(()=>{
    if(!busyHint)return undefined;
    const timer=setTimeout(()=>setBusyHint(''),BUSY_HINT_MS);
    return ()=>clearTimeout(timer);
  },[busyHint]);
  if(!liveCall)return null;
  const open=(entrypoint,fallback)=>{
    const result=liveCall.openEntry
      ? liveCall.openEntry(entrypoint,agentId,{blocked:disabled}) : fallback?.(agentId);
    if(result?.ok===false && result.reason==='media_busy')setBusyHint(serviceSetupText(language).entryBusy);
    return result;
  };
  return <span className="call-entry-buttons">
    <LiveCallButton language={language} capability={liveCall.capability}
      busy={Boolean(liveCall.busy && !liveCall.phoneActive)}
      configured={liveCall.phoneConfigured} available={Boolean(liveCall.canStart && !disabled)} active={Boolean(liveCall.phoneActive)}
      onStart={()=>open('phone',liveCall.startCall)}
      onReturn={()=>{liveCall.returnToCall?.();onReturn?.();}}/>
    <TranslationButton language={language} active={Boolean(liveCall.translationActive)}
      busy={Boolean(liveCall.busy && !liveCall.translationActive)}
      available={Boolean(liveCall.canStartTranslation && !disabled)} onOpen={()=>open('translate',liveCall.openTranslation)}/>
    <LiveVideoButton language={language}
      busy={Boolean(liveCall.busy && !liveCall.directActive)}
      configured={liveCall.callConfigured} available={Boolean(liveCall.canStartDirect && !disabled)} active={Boolean(liveCall.directActive)}
      onStart={()=>open('call',liveCall.startDirectCall)}/>
    {busyHint?<span className="call-entry-busy" role="status">{busyHint}</span>:null}
  </span>;
}
