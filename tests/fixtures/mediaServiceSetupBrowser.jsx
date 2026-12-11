import React,{useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import CallEntryButtons from '../../src/features/call/CallEntryButtons.jsx';
import ServiceSetup from '../../src/features/call/ServiceSetup.jsx';
import {createCallLauncher} from '../../src/features/call/callLauncher.js';
function Fixture(){
  const [setup,setSetup]=useState(null),[agent,setAgent]=useState('agent'),[readOnly,setReadOnly]=useState(false);
  const [available,setAvailable]=useState(false),[busy,setBusy]=useState(false);
  const [callAvailability,setCallAvailability]=useState({status:'unknown'});
  const startup=useRef({microphones:0,calls:0,prepares:0});
  Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:async()=>{startup.current.microphones++;return {};}}});
  const start=async()=>{startup.current.calls++;await navigator.mediaDevices.getUserMedia({audio:true});return {ok:true};};
  const language=new URLSearchParams(location.search).get('lang') || 'en';
  const scope={connection_id:'np',agent_id:agent,session_id:agent+'-session',context_generation:1};
  const launcher=createCallLauncher({call:{enabled:available,route:{call_ready:available,busy},
      prepareMedia:()=>startup.current.prepares++,startDirect:start},
    phone:{canStart:available,startCall:start},translation:{canStart:available,startCall:start},
    activeAgentId:agent,onOpenSetup:entrypoint=>setSetup({entrypoint,scope})});
  window.fixture={setReadOnly,setAvailable,setBusy,setCallAvailability,startup:startup.current,switchScope:()=>{setSetup(null);setAgent('other');},ready:true};
  return <><CallEntryButtons liveCall={launcher} agentId={agent} language={language}/>
    {setup?<ServiceSetup key={agent+setup.entrypoint} {...setup} language={language} readOnly={readOnly} busy={launcher.busy}
      availabilityState={setup.entrypoint==='call'?callAvailability:null}
      canStart={setup.entrypoint==='phone'?launcher.canStart:setup.entrypoint==='call'?launcher.canStartDirect:launcher.canStartTranslation}
      onStart={()=>setup.entrypoint==='phone'?launcher.startCall():setup.entrypoint==='call'?launcher.startDirectCall():false} onClose={()=>setSetup(null)}/>:null}</>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
