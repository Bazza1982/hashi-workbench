'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {installMediaLifecycle}=require('./media_lifecycle.cjs');
function fixture(){
 const handlers=new Map(),powerMonitor=new EventEmitter(),messages=[];
 const wc={send:(...x)=>messages.push(x),getURL:()=> 'http://127.0.0.1:5185/'};
 let active=true,quits=0,timer;
 const bridge=installMediaLifecycle({ipcMain:{handle:(k,v)=>handlers.set(k,v),removeHandler:k=>handlers.delete(k)},
  powerMonitor,app:{quit:()=>quits++},getWindow:()=>({isDestroyed:()=>false,webContents:wc}),
  origin:'http://127.0.0.1:5185',getMedia:()=>({active}),schedule:f=>(timer=f,1),cancel:()=>{timer=null;}});
 const sender={sender:wc,senderFrame:{url:'http://127.0.0.1:5185/',parent:null}};
 return {bridge,powerMonitor,handlers,sender,messages,setActive:v=>active=v,quits:()=>quits,timer:()=>timer};
}
test('lock/suspend latch capture; unlock never grants input and only trusted explicit resume clears it',()=>{
 const f=fixture(),read=()=>f.handlers.get('workbench:media-policy')(f.sender).policy;
 f.powerMonitor.emit('lock-screen');assert.equal(read().blocked,true);
 assert.equal(f.handlers.get('workbench:media-resume')(f.sender).ok,false);
 f.powerMonitor.emit('unlock-screen');assert.equal(read().blocked,false);assert.equal(read().resume_required,true);
 assert.equal(f.handlers.get('workbench:media-resume')({}).ok,false);
 assert.equal(read().resume_required,true);
 assert.equal(f.handlers.get('workbench:media-resume')(f.sender).ok,true);
 assert.equal(read().resume_required,false);
 f.powerMonitor.emit('suspend');f.powerMonitor.emit('resume');assert.equal(read().resume_required,true);
 f.bridge.dispose();assert.equal(f.handlers.size,0);assert.equal(f.powerMonitor.listenerCount('suspend'),0);
});
test('explicit Quit waits for actual owner release; a forged quiescence cannot claim it',()=>{
 const f=fixture();let prevented=0;
 assert.equal(f.bridge.beforeQuit({preventDefault:()=>prevented++}),false);assert.equal(prevented,1);
 assert.equal(f.quits(),0);f.handlers.get('workbench:media-quiesced')({});assert.equal(f.quits(),0);
 f.handlers.get('workbench:media-quiesced')(f.sender);assert.equal(f.quits(),0);
 f.setActive(false);f.bridge.mediaChanged();assert.equal(f.quits(),1);
 assert.equal(f.bridge.beforeQuit({preventDefault:()=>assert.fail()}),true);f.bridge.dispose();
});
