'use strict';
const CHANNELS=['workbench:media-policy','workbench:media-resume','workbench:media-quiesced'];
function installMediaLifecycle({ipcMain,powerMonitor,app,getWindow,origin,getMedia,
  schedule=setTimeout,cancel=clearTimeout}){
  let policy={version:1,desktop:true,blocked:false,resume_required:false,quitting:false,reason:'',revision:0};
  let allowedQuit=false,quitTimer=null,disposed=false;
  const trusted=event=>{
    const window=getWindow();if(!window||window.isDestroyed()||event.sender!==window.webContents||event.senderFrame?.parent)return false;
    try{return new URL(event.senderFrame?.url||event.sender.getURL()).origin===origin;}catch{return false;}
  };
  const publish=()=>{
    const window=getWindow();
    if(window&&!window.isDestroyed())window.webContents.send('workbench:media-policy-changed',{...policy});
  };
  const change=patch=>{policy={...policy,...patch,revision:policy.revision+1};publish();};
  const suspend=reason=>change({blocked:true,resume_required:true,reason});
  const unblock=()=>change({blocked:false}); // Unlock/resume never grants microphone activation.
  const listeners=[['lock-screen',()=>suspend('desktop_lock')],['unlock-screen',unblock],
    ['suspend',()=>suspend('system_suspend')],['resume',unblock]];
  for(const [name,callback]of listeners)powerMonitor.on(name,callback);
  const finish=()=>{
    if(disposed||allowedQuit)return;allowedQuit=true;if(quitTimer)cancel(quitTimer);quitTimer=null;app.quit();
  };
  ipcMain.handle(CHANNELS[0],event=>trusted(event)?{ok:true,policy:{...policy}}:{ok:false,error_code:'media_sender_forbidden'});
  ipcMain.handle(CHANNELS[1],event=>{
    if(!trusted(event))return {ok:false,error_code:'media_sender_forbidden'};
    if(policy.blocked||policy.quitting)return {ok:false,error_code:'desktop_input_suspended'};
    change({resume_required:false,reason:''});return {ok:true,policy:{...policy}};
  });
  ipcMain.handle(CHANNELS[2],event=>{
    if(!trusted(event))return {ok:false,error_code:'media_sender_forbidden'};
    if(policy.quitting&&getMedia?.()?.active!==true)finish();
    return {ok:true};
  });
  return {
    beforeQuit(event){
      if(allowedQuit||getMedia?.()?.active!==true)return true;
      event.preventDefault();
      if(!policy.quitting){
        change({quitting:true,blocked:true,resume_required:true,reason:'explicit_quit'});
        // Normal owners get time to confirm closure. Explicit Quit still releases the OS devices on timeout.
        quitTimer=schedule(finish,8000);
      }
      return false;
    },
    mediaChanged(){if(policy.quitting&&getMedia?.()?.active!==true)finish();},
    dispose(){disposed=true;if(quitTimer)cancel(quitTimer);for(const [name,callback]of listeners)powerMonitor.removeListener(name,callback);
      for(const channel of CHANNELS)ipcMain.removeHandler(channel);},
  };
}
module.exports={installMediaLifecycle};
