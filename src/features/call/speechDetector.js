/** Local acoustic worker: no text, cloud call or Agent decision. */
export function createSpeechDetector({onFrame,onError,onDiagnostic=()=>{},captureDiagnostic}) {
  const maxInFlight=3,maxBuffered=128;
  let worker,ready,timer,resolveReady,rejectReady,loaded=false;
  let activeToken=null,pending=0;
  let workerSequence=0,started=0,reportedFailure=false,posted=[],buffered=[];
  let backpressureStarted=0,backpressurePeak=0;
  let warmRecord,activeRecord;
  const record=(event,details={},sink=activeRecord || warmRecord || onDiagnostic)=>{try{sink(`detector.${event}`,{worker_sequence:workerSequence,
    ...(activeToken===null?{}:{mic_session_sequence:activeToken}),...details});}catch{}};
  const fail=(reason='worker_error',error)=>{
    if(!reportedFailure){reportedFailure=true;record('failed',{reason,pending_count:pending,worker_state:loaded?'loaded':'initializing',
      error_type:['Error','TypeError','RangeError'].includes(error?.name)?error.name:'Error'});}
    const failedToken=activeToken;
    clearTimeout(timer);rejectReady?.(Error('call_input_unavailable'));
    // Failed initialization must not poison every later explicit retry. Fence
    // late messages before disposing the old worker and clearing its promise.
    const failedWorker=worker;worker=null;ready=null;loaded=false;
    activeToken=null;pending=0;posted=[];buffered=[];backpressureStarted=0;backpressurePeak=0;failedWorker?.terminate();
    onError(Error('call_input_unavailable'),failedToken);
  };
  const postFrame=(audio,token)=>{
    pending++;posted.push(performance.now());worker.postMessage({type:'frame',audio,token},[audio.buffer]);
  };
  const flushBuffered=()=>{
    while(worker && loaded && activeToken!==null && pending<maxInFlight && buffered.length){
      const next=buffered.shift();
      if(next.token===activeToken)postFrame(next.audio,next.token);
    }
    if(backpressureStarted && pending<maxInFlight && !buffered.length){
      record('backpressure_recovered',{duration_ms:Math.round(performance.now()-backpressureStarted),
        pending_count:pending,buffered_peak:backpressurePeak});
      backpressureStarted=0;backpressurePeak=0;
    }
  };
  return {
    prepare() {
      if(ready){
        if(!loaded){
          const waitingRecord=captureDiagnostic?.() || onDiagnostic,waitingStart=performance.now();
          record('prepare_joined',{worker_state:'initializing'},waitingRecord);
          void ready.then(()=>record('prepare_wait_completed',{duration_ms:Math.round(performance.now()-waitingStart)},waitingRecord),
            ()=>record('prepare_wait_failed',{duration_ms:Math.round(performance.now()-waitingStart)},waitingRecord));
        }
        return ready;
      }
      warmRecord=captureDiagnostic?.() || onDiagnostic;
      started=performance.now();workerSequence++;reportedFailure=false;record('prepare_started');
      ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
      const preparing=ready;
      try {
        worker=new Worker(new URL('./speechDetectorWorker.js',import.meta.url),{type:'module'});
        const instance=worker;
        worker.onmessage=({data})=>{
          if(worker!==instance)return;
          if(data.type==='ready'){loaded=true;clearTimeout(timer);record('ready',{duration_ms:Math.round(performance.now()-started)});resolveReady();}
          else if(data.type==='diagnostic' && ['runtime_loading','model_loading','warming'].includes(data.phase))record('initialization_state',{worker_state:data.phase,duration_ms:Math.round(performance.now()-started)});
          else if(data.type==='frame' && data.token===activeToken){pending=Math.max(0,pending-1);const sent=posted.shift();onFrame({...data,roundtrip_ms:sent===undefined?0:performance.now()-sent});flushBuffered();}
          else if(data.type==='error' && (data.token===undefined || data.token===activeToken))fail(data.phase==='warmup'?'initialization_failed':'inference_failed');
        };
        worker.onerror=event=>{if(worker===instance)fail('worker_load_failed',event?.error);};
        worker.onmessageerror=()=>{if(worker===instance)record('message_failed',{reason:'worker_message_deserialization_failed',pending_count:pending});};
        // A cold browser can queue these local assets behind initial UI
        // requests. Bound startup separately from the realtime frame queue.
        timer=setTimeout(()=>{if(worker===instance)fail('initialization_timeout');},45000);
      }catch(error){fail('worker_creation_failed',error);}
      return preparing;
    },
    start(token){activeToken=token;activeRecord=captureDiagnostic?.() || onDiagnostic;reportedFailure=false;pending=0;posted=[];buffered=[];backpressureStarted=0;backpressurePeak=0;record('session_started',{mic_session_sequence:token});worker?.postMessage({type:'reset',token});},
    process(audio,token) {
      if(token!==activeToken)return;
      if(!loaded){fail('not_ready');return;}
      // Browser scheduling can briefly deliver several AudioWorklet messages
      // before already-completed worker replies. Preserve those frames in a
      // bounded queue instead of treating ordinary jitter as microphone loss.
      if(pending>=maxInFlight){
        if(!backpressureStarted){backpressureStarted=performance.now();record('backpressure_started',{pending_count:pending});}
        if(buffered.length>=maxBuffered){
          record('backpressure_saturated',{pending_count:pending,buffered_count:buffered.length,max_buffered:maxBuffered});
          fail('queue_stalled');
          return;
        }
        buffered.push({audio,token});backpressurePeak=Math.max(backpressurePeak,buffered.length);
        return;
      }
      postFrame(audio,token);
    },
    stop(){activeToken=null;activeRecord=null;pending=0;posted=[];buffered=[];backpressureStarted=0;backpressurePeak=0;},
    close(){if(worker)record('closed',{pending_count:pending,buffered_count:buffered.length,worker_state:loaded?'loaded':'initializing'});clearTimeout(timer);rejectReady?.(Error('call_ended'));worker?.terminate();worker=null;ready=null;loaded=false;activeToken=null;pending=0;posted=[];buffered=[];backpressureStarted=0;backpressurePeak=0;},
  };
}
