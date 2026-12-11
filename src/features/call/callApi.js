import { callDuration, callErrorFacts, callNow, noCallDiagnostics } from './callDiagnostics.js';
import { createBrowserUuid } from '../../browserId.js';
import { operationFailureDetails } from '../../../shared/operation_failure_contract.js';

const SAFE_TOKEN=/^[A-Za-z0-9_.:-]{1,120}$/;
const DEFAULT_REQUEST_DEADLINE_MS=30000;
const OBSERVATION_REQUEST_DEADLINE_MS=6500;
const SNAPSHOT_REQUEST_DEADLINE_MS=6500;

export function callRequestDeadline(operation) {
  // A captured frame becomes invalid after eight seconds at the HASHI
  // boundary. Yield early enough to capture a newer frame instead of holding
  // the camera loop behind a request that can only finish stale.
  if(operation==='observe')return OBSERVATION_REQUEST_DEADLINE_MS;
  if(operation==='snapshot')return SNAPSHOT_REQUEST_DEADLINE_MS;
  return DEFAULT_REQUEST_DEADLINE_MS;
}

function networkCauseFacts(error){
  const cause=error?.cause;
  if(!cause || typeof cause!=='object')return{};
  const type=String(cause.name || cause.constructor?.name || 'Error');
  const code=String(cause.code || '');
  const syscall=String(cause.syscall || '');
  return{
    cause_type:SAFE_TOKEN.test(type)?type:'Error',
    ...(SAFE_TOKEN.test(code)?{cause_code:code}:{}),
    ...(Number.isSafeInteger(cause.errno)?{cause_errno:cause.errno}:{}),
    ...(SAFE_TOKEN.test(syscall)?{cause_syscall:syscall}:{}),
  };
}

export function callRouteErrorIsUnavailable(error) {
  return Number(error?.status) === 409
    && String(error?.message || error || '') === 'call_target_unavailable';
}

export function createCallApi(fetchImpl = globalThis.fetch,{diagnostics=noCallDiagnostics,
  makeId=createBrowserUuid}={}) {
  return async body => {
    const requestId=makeId(),record=diagnostics.capture(),started=callNow();
    const abort = new AbortController();let abortOrigin='none',terminal=false,transportPhase='request';
    const terminalEvent=(event,facts={})=>{
      if(terminal)return;terminal=true;
      record(event,{request_id:requestId,operation:body.operation,transport_phase:transportPhase,
        duration_ms:callDuration(started),...facts});
    };
    const timer = setTimeout(() => {
      abortOrigin='deadline';
      record('transport.abort_requested',{request_id:requestId,operation:body.operation,
        transport_phase:transportPhase,abort_origin:abortOrigin,duration_ms:callDuration(started)});
      abort.abort();
    }, callRequestDeadline(body.operation));
    let status,correlationId;
    record('transport.request_started',{request_id:requestId,operation:body.operation});
    try {
      const response = await fetchImpl('/api/call/operation', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json',
          'X-Hashi-Correlation-ID':requestId,'X-Hashi-Trace-ID':requestId },
        body: JSON.stringify(body), signal: abort.signal,
        keepalive:body.operation==='end' || (body.operation==='camera' && body.enabled===false),
      });
      transportPhase='headers';
      status=response.status;correlationId=response.headers.get('x-hashi-correlation-id');
      record('transport.response_headers',{request_id:requestId,operation:body.operation,status,
        server_correlation_id:correlationId,duration_ms:callDuration(started)});
      if (!(response.headers.get('content-type') || '').includes('application/json')) throw new Error('call_response_invalid');
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let size = 0, text = '';
      transportPhase='body';
      record('transport.response_body_started',{request_id:requestId,operation:body.operation,status});
      try {
        for (;;) {
          const { done, value } = await reader.read(); if (done) break;
          size += value.byteLength;
          if (size > 6 * 1024 * 1024) { await reader.cancel(); throw new Error('call_response_limit'); }
          text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
      } finally { reader.releaseLock(); }
      record('transport.response_body_completed',{request_id:requestId,operation:body.operation,status,
        response_bytes:size,duration_ms:callDuration(started)});
      const value = JSON.parse(text);
      if (!response.ok || value?.ok !== true) throw Object.assign(new Error(value?.error_code || 'call_failed'),
        { failureDetail:operationFailureDetails(value) });
      terminalEvent('transport.request_completed',{status,server_correlation_id:correlationId,
        response_bytes:size,abort_origin:abortOrigin});
      Object.defineProperty(value,'transportDiagnostics',{value:{status,correlation_id:correlationId,request_id:requestId}});
      return value;
    } catch(error) {
      // These facts stay outside the public call payload and never include bodies.
      error.status=status;error.correlation_id=correlationId;error.request_id=requestId;
      if(abort.signal.aborted)error.diagnostic_code='call_request_timeout';
      const routeUnavailable = body.operation === 'route' && !abort.signal.aborted && callRouteErrorIsUnavailable(error);
      terminalEvent(routeUnavailable ? 'transport.route_unavailable' : 'transport.request_failed',{status,server_correlation_id:correlationId,
        abort_origin:abortOrigin,...networkCauseFacts(error),...callErrorFacts(error)});
      throw error;
    } finally { clearTimeout(timer); }
  };
}
export function callScope(connectionId, agentId, session) {
  const sid = session?.session_id || session?.sessionId;
  const generation = session?.context_generation ?? session?.contextGeneration;
  if (!connectionId || !agentId || !sid || !Number.isSafeInteger(generation) || generation < 1) return null;
  return { connection_id: connectionId, agent_id: agentId, session_id: sid, context_generation: generation };
}
