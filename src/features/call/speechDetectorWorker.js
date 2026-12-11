import runtimeUrl from './vad/ort.wasm.min.mjs?url';
import moduleUrl from './vad/ort-wasm-simd-threaded.mjs?url';
import binaryUrl from './vad/ort-wasm-simd-threaded.wasm?url';
import runtimeLicense from './vad/ORT_LICENSE?url';
import modelLicense from './vad/SILERO_LICENSE?url';
import thirdPartyNotices from './vad/ORT_THIRD_PARTY_NOTICES?url';

let ort,session,state,previous=new Float32Array(64),sampleRate;
function reset() {
  state?.dispose();state=new ort.Tensor('float32',new Float32Array(256),[2,1,128]);
  previous.fill(0);
}
async function classify(audio) {
  const values=new Float32Array(576);values.set(previous);values.set(audio,64);
  const input=new ort.Tensor('float32',values,[1,576]);
  const output=await session.run({input,state,sr:sampleRate});
  input.dispose();state.dispose();state=output.stateN;
  previous.set(audio.subarray(448));
  const probability=output.output.data[0];output.output.dispose();
  if(!Number.isFinite(probability))throw Error('invalid_speech_probability');
  return probability;
}
const initialized=(async()=>{
  self.postMessage({type:'diagnostic',phase:'runtime_loading'});
  ort=await import(/* @vite-ignore */ runtimeUrl);
  ort.env.wasm.numThreads=1;ort.env.wasm.proxy=false;
  ort.env.wasm.wasmPaths={mjs:moduleUrl,wasm:binaryUrl};
  self.postMessage({type:'diagnostic',phase:'model_loading'});
  session=await ort.InferenceSession.create(new URL('./vad/silero_vad_v5.onnx',import.meta.url).href,{executionProviders:['wasm']});
  sampleRate=new ort.Tensor('int64',BigInt64Array.from([16000n]),[]);
  self.postMessage({type:'diagnostic',phase:'warming'});
  reset();await classify(new Float32Array(512));reset();
  self.postMessage({type:'ready',notices:[runtimeLicense,modelLicense,thirdPartyNotices]});
})();
initialized.catch(()=>self.postMessage({type:'error',phase:'warmup'}));
// The recurrent state and resets must follow capture order, including hangup.
let lane=initialized;
self.onmessage=({data})=>{
  lane=lane.then(async()=>{
    if(data.type==='reset'){reset();return;}
    if(data.type!=='frame' || data.audio.length!==512)throw Error('invalid_speech_frame');
    const started=performance.now(),probability=await classify(data.audio);
    self.postMessage({type:'frame',audio:data.audio,probability,token:data.token,inference_ms:performance.now()-started},[data.audio.buffer]);
  }).catch(()=>self.postMessage({type:'error',phase:'inference',token:data.token}));
};
