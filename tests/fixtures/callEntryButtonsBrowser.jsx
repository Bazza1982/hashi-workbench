// Real header entry buttons (real launcher, real CSS) for browser verification.
import React from 'react';
import { createRoot } from 'react-dom/client';
import CallEntryButtons from '../../src/features/call/CallEntryButtons.jsx';
import CallEntryNote from '../../src/features/call/CallEntryNote.jsx';
import { createCallLauncher } from '../../src/features/call/callLauncher.js';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/patterns/chat-panel.css';

const params=new URLSearchParams(location.search);
const scenario=params.get('scenario') || 'idle';
const disabled=params.get('disabled')==='1';
const actions=[];
window.__actions=actions;

const push=label=>()=>{actions.push(label);};
const wired=scenario!=='unwired';
const busy=scenario==='busy';
const capability={available:wired,protocol_version:'1.0'};

const call={enabled:wired,route:wired?{call_ready:true,busy}:null,
  prepareMedia:()=>actions.push('prepare-media'),startDirect:()=>actions.push('call-start')};
const phone={capability,canStart:wired,startCall:push('phone-start')};
const translation={capability,canStart:wired,startCall:push('translation-start')};
const launcher=createCallLauncher({call,phone,translation,activeAgentId:'arale',
  onOpenSetup:entry=>actions.push('settings:'+entry),
  onOpenTranslation:push('translation-direction')});

const root=createRoot(document.getElementById('root'));
// `scenario=composer` paints the real composer notice in the real composer field
// so its geometry can be measured where it is actually shown.
root.render(scenario==='composer'
  ? <div className="app theme-dark" style={{position:'fixed',inset:0}}>
    <section className="panel" style={{height:'100%'}}>
      <div className="composer-field" style={{marginBlockStart:'auto'}}>
        <CallEntryNote text="Another call or recording is using audio. Finish it, then start again."/>
        <textarea readOnly rows={2} defaultValue=""/>
      </div>
    </section>
  </div>
  : <div className="fixture-header">
    <span className="fixture-title">Hashi</span>
    <CallEntryButtons liveCall={launcher} agentId="arale" language="en" disabled={disabled}/>
  </div>);
window.fixture={ready:true,actions,scenario,disabled};
