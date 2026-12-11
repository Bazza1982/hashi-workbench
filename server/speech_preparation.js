// Logical utterance preparation belongs to HASHI; Workbench only carries its context.
import { runSpeechTask } from './speech_tasks.js';
export function connectionKey(connection) {
  return JSON.stringify([connection?.id || '', connection?.remote_url || '', connection?.enabled !== false]);
}
export function postSpeech(prepared, connection, {registry,gateway,fetchImpl,signal}, route, body) {
  signal?.throwIfAborted();
  const current=registry.active();
  if (!current || prepared.connectionKey!==connectionKey(current)) {
    throw Object.assign(new Error('speech_connection_changed'),{code:'speech_connection_changed',status:409});
  }
  const requestSignal=Number.isFinite(gateway.timeoutMs)
    ? AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(gateway.timeoutMs)]) : signal;
  return gateway.request(route,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body),signal:requestSignal},connection.id,fetchImpl);
}
async function value(response) {
  const body=await response.json().catch(()=>null);
  if(!response.ok || body?.ok!==true)throw Object.assign(new Error('speech_preparation_failed'),{
    code:body?.code||'speech_preparation_failed',status:response.status>=400?response.status:502,
    errorMessage:body?.error,
  });
  return body;
}
export async function prepareLogicalSpeech(prepared,connection,dependencies) {
  if(prepared.performancePrepared)return prepared.speechSkipped;
  const voice=await value(await postSpeech(prepared,connection,dependencies,'/api/tui/voice',prepared.voiceBody));
  prepared.speechTaskProtocol=voice.speech_task_protocol;
  prepared.performanceRequested=voice.performance===true;
  await dependencies.onPreparation?.();
  if(prepared.reason==='voice_reply' && (voice.voice_reply_enabled!==true || voice.reply_content==='text_only')) {
    prepared.speechSkipped={ok:true,skipped:true,reason:'voice_reply_disabled'};
  } else {
    let context={enabled:false};
    if(voice.performance===true || voice.speech_reading_protocol==='speech-reading-selection-v1') {
      const result=prepared.speechTaskProtocol==='speech-tasks-v1'
        ? await speechTask(prepared, connection, dependencies, prepared.speechBody, 'prepare')
        : await value(await postSpeech(prepared,connection,dependencies,'/api/tui/speech',
          {...prepared.speechBody,operation:'prepare'}));
      context=result.performance_context;
      if(result.request_id!==prepared.speechBody.request_id || !context ||
        typeof context.enabled!=='boolean' || JSON.stringify(context).length>5000) {
        throw Object.assign(new Error('speech_preparation_invalid'),{code:'speech_preparation_invalid',status:502});
      }
    }
    prepared.speechBody.performance_context=context;
  }
  prepared.performancePrepared=true;
  await dependencies.onPreparation?.();
  return prepared.speechSkipped;
}

export function speechTask(prepared, connection, dependencies, body, phase='generate') {
  return runSpeechTask(body, phase, (route, payload, options) =>
    postSpeech(prepared, connection, options?.cancellation
      ? {...dependencies, signal: undefined} : dependencies, route, payload),
    {signal: dependencies.signal, attempts: prepared.taskAttempts ||= new Map(), retryFailed: dependencies.retryFailed});
}
