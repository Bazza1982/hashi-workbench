import {reserveAudioFeedback,startAudioFeedbackCue,startAudioFeedbackLoop} from '../ui-experience/audioFeedback.js';
import {beginExclusiveAudio} from '../ui-experience/audioSessionPolicy.js';

export function createCallAudioFeedback({
  reserve = reserveAudioFeedback,
  startCue = startAudioFeedbackCue,
  startLoop = startAudioFeedbackLoop,
  beginExclusive = beginExclusiveAudio,
} = {}) {
  let epoch=0,dial,stopRing,prepared,callHold;
  const stops=new Set();
  // A live call owns the audio session for its whole lifetime, not only while
  // a ringback or cue is sounding. Workbench blips must never turn the call's
  // session mixable mid-call.
  const holdCallOutput=()=>{if(!callHold)callHold=beginExclusive();};
  const releaseCallOutput=()=>{callHold?.();callHold=null;};
  // The persistent hold follows the real call lifetime: an opened panel, a
  // failed start, a cancelled start or a finished call must hand the session
  // back, otherwise a later blip can never become mixable again. Per-cue holds
  // are untouched; they end with their own tone.
  const setCallActive=active=>{if(active)holdCallOutput();else releaseCallOutput();};
  const stopConnecting=()=>{epoch++;prepared?.stop();prepared=null;dial?.stop();dial=null;stopRing?.();stopRing=null;};
  const cue=async kind=>{
    const mine=epoch;
    const playback=await startCue(kind,{force:true});
    if(mine!==epoch){playback.stop();return;}
    stops.add(playback);
  };
  const yieldOutput=()=>{stopConnecting();for(const p of stops)p.stop();stops.clear();};
  return {
    prepare(){
      holdCallOutput();
      const mine=++epoch;
      prepared?.stop();prepared=null;
      void reserve({force:true,holdMs:2500}).then(reservation=>{
        if(mine!==epoch)reservation.stop();else prepared=reservation;
      });
    },
    connecting(){
      stopConnecting();for(const p of stops)p.stop();stops.clear();const mine=epoch;
      void (async()=>{
        const sound=await startCue('callDialing',{force:true});
        if(mine!==epoch){sound.stop();return;}dial=sound;
        const stop=await startLoop('callRingback',{force:true,initialDelaySeconds:.9});
        if(mine!==epoch)stop();else stopRing=stop;
      })().catch(()=>{}); // Optional feedback cannot reject the call.
    },
    stopConnecting,
    setCallActive,
    // Fence optional browser cues before another presenter receives audio ownership.
    yieldOutput,
    connected(){void cue('callConnected');},
    ended(){void cue('callEnded');},
    failed(error){
      const code=String(error?.code || error?.message || error || '');
      void cue(['call_busy','call_already_active','live_other_call_active'].includes(code)?'callBusy':'callFailure');
    },
    close(){yieldOutput();releaseCallOutput();},
  };
}
