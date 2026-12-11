'use strict';
// Bounded wire probe: real AP HTTP transport, fixture renderer/call owners. No microphone.
const {installPresenceBridge}=require('./presence_bridge.cjs');
const {createInterface}=require('node:readline');
(async()=>{
  const {createPresenceIntentController,presenceMediaSnapshot}=await import('../src/features/workbench-runtime/presenceIntentController.js');
  const handlers=new Map();
  const target={instance_id:'TEST',agent_id:'agent',session_id:'ses_probe',context_generation:2,route_revision:1};
  const scope={connection_id:'probe',...target,call_id:'call_probe'};
  const state={hashi:{active_connection:'probe',connections:[{id:'probe',enabled:true,authenticated_instance_id:'TEST'}]},
    activeAgentId:'agent',states:{agent:{sessionId:'ses_probe',contextGeneration:2}},offline:false,selecting:false,
    call:{active:false},phone:{activeCall:false,boundScope:null},launcher:{canStart:true,canStartDirect:true}};
  state.launcher.startCall=async()=>{state.phone.activeCall=true;state.phone.boundScope=scope;state.phone.projection={scope,phase:'active'};return {ok:true};};
  state.phone.endCall=async()=>{state.phone.activeCall=false;state.phone.projection={scope,phase:'ended'};};
  const machine=createPresenceIntentController({getSnapshot:()=>state,selectConnection:async()=>true,selectSession:async()=>{},
    openAgent:()=>{},readContext:async()=>target});
  let bridge;
  const event={sender:null,senderFrame:{url:'http://127.0.0.1:5185/'}};
  const web={getURL:()=>event.senderFrame.url,send:(_channel,intent)=>{
    void machine.handle(intent).then(async receipt=>{
      await handlers.get('workbench:presence-state')(event,{instances:['TEST'],media:presenceMediaSnapshot(state)});
      const result=await handlers.get('workbench:presence-complete')(event,receipt);
      if(!result.ok)throw new Error('wire_receipt_rejected');
    }).catch(()=>{process.exitCode=1;bridge.dispose();});
  }};
  event.sender=web;
  bridge=installPresenceBridge({ipcMain:{handle:(k,v)=>handlers.set(k,v),removeHandler:k=>handlers.delete(k)},
    getWindow:()=>({isDestroyed:()=>false,webContents:web}),origin:'http://127.0.0.1:5185',showWindow:()=>{}});
  await handlers.get('workbench:presence-state')(event,{instances:['TEST'],media:null});
  const input=createInterface({input:process.stdin});
  input.once('line',()=>{bridge.dispose();machine.dispose();input.close();process.stdin.pause();});
})().catch(()=>{process.exitCode=1;});
