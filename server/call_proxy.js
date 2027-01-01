/** /call transport only. Existing provenance guard + Remote HMAC remain owners. */
import { operationFailureDetails } from '../shared/operation_failure_contract.js';
import { SLOW_REQUEST_MS, verboseLogsEnabled } from './log_diet.js';
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const COMMON = ['operation', 'connection_id', 'connection_key', 'client_id', 'agent_id', 'session_id', 'context_generation'];
const EXTRA = {
  route: [],
  context: [],
  start: ['generation', 'revision', 'call_id', 'allow_cloud', 'locale', 'video_requested', 'output_protocol'],
  turn: ['generation', 'call_id', 'turn_id', 'sequence', 'audio_b64', 'image_b64', 'captured_at', 'input_source', 'echo_reference_text'],
  snapshot: ['generation', 'call_id'], speech: ['generation', 'call_id', 'turn_id', 'segment', 'retry'],
  speech_commit: ['generation', 'call_id', 'turn_id', 'segment', 'output_protocol'],
  speech_status: ['generation', 'call_id', 'turn_id', 'segment'],
  interrupt: ['generation', 'call_id', 'turn_id'],
  filler: ['generation', 'call_id', 'slot', 'locale'],
  camera: ['generation', 'call_id', 'enabled'],
  observe: ['generation', 'call_id', 'frame_sequence', 'image_b64', 'captured_at'],
  end: ['generation', 'call_id'],
};
const PUBLIC = new Set(['ok', 'protocol', 'generation', 'busy', 'batch_stt', 'native_image', 'revision',
  'call_id', 'binding', 'phase', 'sequence', 'turn', 'rows', 'duration_seconds', 'billing', 'filler_locale',
  'ready', 'media_type', 'content_b64', 'filler', 'text', 'route', 'camera_available', 'call_ready', 'video_policy', 'camera',
  'output_protocols', 'output', 'presentation', 'skipped', 'tts', 'fallback_route',
  'retry_after_ms', 'wait_remaining_ms']);
const fail = (code, status = 400) => { throw Object.assign(new Error(code), { code, status }); };
const SAFE_TOKEN=/^[A-Za-z0-9_.:-]{1,120}$/;
function networkCauseFacts(error){
  const cause=error?.cause;
  if(!cause || typeof cause!=='object')return{};
  const type=String(cause.name || cause.constructor?.name || 'Error');
  const code=String(cause.code || '');
  const syscall=String(cause.syscall || '');
  return {cause_type:SAFE_TOKEN.test(type)?type:'Error',
    ...(SAFE_TOKEN.test(code)?{cause_code:code}:{}),
    ...(Number.isSafeInteger(cause.errno)?{cause_errno:cause.errno}:{}),
    ...(SAFE_TOKEN.test(syscall)?{cause_syscall:syscall}:{})};
}
export function createCallJsonErrorHandler({debugLog} = {}) {
  return (error,req,res,next) => {
    if(!['entity.too.large','entity.parse.failed'].includes(error?.type))return next(error);
    const status=error.type==='entity.too.large'?413:400;
    try {debugLog?.record('call.proxy.parse_failed',{status,error_code:'call_body_invalid',error_type:error.type},
      {correlationId:req.hashiCorrelationId,severity:'warning'});}catch{}
    return res.set('Cache-Control','no-store').status(status).json({ok:false,error_code:'call_body_invalid'});
  };
}
export function callEnabled(env = process.env) {
  if (env.HASHI_WORKBENCH_CALL && env.HASHI_WORKBENCH_CALL !== '1') return false;
  return true;
}
export function createCallAvailability({registry, enabled}) {
  return (req, res) => {
    let connection;
    const id = req.query?.connection_id;
    if (id !== undefined && (typeof id !== 'string' || !ID.test(id))) {
      return res.set('Cache-Control', 'no-store, private').status(400)
        .json({enabled: false, error_code: 'call_invalid_identifier'});
    }
    try { connection = id === undefined ? registry.active() : registry.get(id); } catch {}
    return res.set('Cache-Control', 'no-store, private')
      .json({enabled: Boolean(connection?.enabled && enabled(connection.id))});
  };
}
export function prepareCallOperation(body) {
  if (!body || !Object.hasOwn(EXTRA, body.operation)) fail('call_invalid_operation');
  const allowed = new Set([...COMMON, ...EXTRA[body.operation]]);
  if (Object.keys(body).some(k => !allowed.has(k))) fail('call_unknown_field');
  for (const key of ['connection_id', 'client_id', 'agent_id', 'session_id']) {
    if (typeof body[key] !== 'string' || !ID.test(body[key])) fail('call_invalid_identifier');
  }
  if (!Number.isSafeInteger(body.context_generation) || body.context_generation < 1) fail('call_invalid_number');
  if (!['context', 'route'].includes(body.operation) && (typeof body.connection_key !== 'string' || body.connection_key.length > 256)) fail('call_connection_changed', 409);
  return Object.fromEntries(Object.entries(body).filter(([k]) => !['connection_id', 'connection_key'].includes(k)));
}
export async function boundedCallJson(response,{onStart=()=>{},onComplete=()=>{}}={}) {
  if (!(response.headers.get('content-type') || '').includes('application/json')) fail('call_upstream_invalid', 502);
  const reader = response.body.getReader(); let size = 0; const parts = [];
  onStart();
  try {
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > 6 * 1024 * 1024) { await reader.cancel(); fail('call_upstream_limit', 502); }
      parts.push(value);
    }
    const value=JSON.parse(Buffer.concat(parts).toString('utf8'));
    onComplete(size);
    return value;
  } finally { reader.releaseLock(); }
}
export function createCallProxy({ registry, gateway, connectionKeyFor, enabled = true, debugLog }) {
  return async (req, res) => {
    const started=performance.now();let upstreamStatus,transportPhase='validation',responseProducer='workbench_proxy';
    // Facts the folded outcome row still owes the operator: the upstream
    // correlation id and the response size used to ride only on the verbose
    // process rows, so a failed 502 receipt lost both.
    let upstreamCorrelationId,responseBytes;
    // Only validated scalar identifiers and operation facts; never log the body.
    const operation=Object.hasOwn(EXTRA,req.body?.operation || '')?req.body.operation:'invalid';
    const facts={operation};
    for(const key of ['connection_id','client_id','agent_id','session_id','call_id','turn_id','generation']) {
      if(typeof req.body?.[key]==='string' && ID.test(req.body[key]))facts[key]=req.body[key];
    }
    for(const key of ['context_generation','sequence','frame_sequence','segment']) {
      if(Number.isSafeInteger(req.body?.[key]))facts[key]=req.body[key];
    }
    if(operation==='camera' && typeof req.body.enabled==='boolean')facts.camera_enabled_state=req.body.enabled?'on':'off';
    const reply = (status, value) => {
      const routeUnavailable = operation === 'route' && status === 409 && value.error_code === 'call_target_unavailable';
      const durationMs = Math.round(performance.now()-started);
      // Quiet only for a healthy, fast read route. A slow request, a non-2xx
      // and every other operation keep their outcome row.
      if(status>=400 || durationMs>=SLOW_REQUEST_MS || !['route','snapshot','observe','speech','filler'].includes(operation)) {
        try {debugLog?.record('call.proxy.completed',{...facts,status,upstream_status:upstreamStatus,
          duration_ms:durationMs,server_phase:value.phase,
          transport_phase:transportPhase,response_producer:responseProducer,
          ...(upstreamCorrelationId?{upstream_correlation_id:upstreamCorrelationId}:{}),
          ...(Number.isFinite(responseBytes)?{response_bytes:responseBytes}:{}),
          error_code:/^call_[a-z0-9_]{1,100}$/.test(value.error_code || '')?value.error_code:undefined},
        {correlationId:req.hashiCorrelationId,severity:status>=400 && !routeUnavailable?'warning':'info'});}catch{}
      }
      return res.status(status).set('Cache-Control', 'no-store, private').json(value);
    };
    try {
      if (!(typeof enabled === 'function' ? enabled(req.body?.connection_id) : enabled) && req.body?.operation !== 'end') {
        return reply(503, { ok: false, error_code: 'call_disabled' });
      }
      if (req.headers['sec-fetch-site'] === 'cross-site' || !(req.headers['content-type'] || '').startsWith('application/json')) fail('call_provenance_rejected', 403);
      const payload = prepareCallOperation(req.body);
      const connection = registry.get(req.body.connection_id);
      if (!connection.enabled) fail('call_connection_unavailable', 503);
      const key = connectionKeyFor(connection, gateway.fromInstance);
      if (!['context', 'route'].includes(req.body.operation) && req.body.connection_key !== key) fail('call_connection_changed', 409);
      transportPhase='upstream_request';
      // Log diet: the four upstream_* process rows fold into the single
      // call.proxy.completed / call.proxy.upstream_failed outcome record unless
      // verbose logging is on.
      const verboseLogs = verboseLogsEnabled();
      if (verboseLogs) try {debugLog?.record('call.proxy.upstream_started',{...facts,transport_phase:transportPhase},
        {correlationId:req.hashiCorrelationId});}catch{}
      const readonly = ['context', 'route'].includes(payload.operation);
      const query = new URLSearchParams(Object.entries(payload)
        .filter(([key]) => key !== 'operation').map(([key, value]) => [key, String(value)]));
      const path = readonly ? '/api/v1/call/' + payload.operation + '?' + query : '/api/v1/call/operation';
      const upstreamOptions = {
        method: readonly ? 'GET' : 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json',
          'X-Hashi-Correlation-ID':req.hashiCorrelationId,
          'X-Hashi-Trace-ID':req.headers['x-hashi-trace-id'] || req.hashiCorrelationId,
          ...(req.headers['x-hashi-span-id']?{'X-Hashi-Span-ID':req.headers['x-hashi-span-id']}:{}) },
        ...(readonly ? {} : { body: JSON.stringify(payload) }),
      };
      let upstream = await gateway.request(path, upstreamOptions, connection.id);
      if (readonly && [404, 405].includes(upstream.status)
          && !(upstream.headers.get('content-type') || '').includes('application/json')) {
        await upstream.body?.cancel();
        upstream = await gateway.request('/api/v1/call/operation', {
          ...upstreamOptions, method: 'POST', body: JSON.stringify(payload),
        }, connection.id);
      }
      transportPhase='upstream_headers';upstreamStatus=upstream.status;
      upstreamCorrelationId=upstream.headers.get('x-hashi-correlation-id') || undefined;
      if (verboseLogs) try {debugLog?.record('call.proxy.upstream_headers',{...facts,transport_phase:transportPhase,
        upstream_status:upstreamStatus,upstream_correlation_id:upstreamCorrelationId},
      {correlationId:req.hashiCorrelationId,severity:upstream.ok?'info':'warning'});}catch{}
      const value = await boundedCallJson(upstream,{onStart:()=>{
        transportPhase='upstream_body';
        if (verboseLogs) try{debugLog?.record('call.proxy.upstream_body_started',{...facts,transport_phase:transportPhase,
          upstream_status:upstreamStatus},{correlationId:req.hashiCorrelationId});}catch{}
      },onComplete:size=>{
        responseBytes=size;
        if (verboseLogs) try{debugLog?.record('call.proxy.upstream_body_completed',{...facts,transport_phase:transportPhase,
          upstream_status:upstreamStatus,response_bytes:size},{correlationId:req.hashiCorrelationId});}catch{}
      }});
      if (!upstream.ok || value.ok !== true) {
        responseProducer='upstream';
        const code = /^call_[a-z0-9_]{1,100}$/.test(value?.error_code || '') ? value.error_code : 'call_upstream_failed';
        return reply(upstream.status >= 400 ? upstream.status : 502, { ok: false, error_code: code, ...operationFailureDetails(value) });
      }
      responseProducer='upstream';transportPhase='response';
      return reply(200, { ...Object.fromEntries(Object.entries(value).filter(([k]) => PUBLIC.has(k))),
        connection_id: connection.id, connection_key: key });
    } catch (error) {
      responseProducer='workbench_proxy';
      try{debugLog?.record('call.proxy.upstream_failed',{...facts,transport_phase:transportPhase,
        upstream_status:upstreamStatus,
        ...(upstreamCorrelationId?{upstream_correlation_id:upstreamCorrelationId}:{}),
        ...(Number.isFinite(responseBytes)?{response_bytes:responseBytes}:{}),
        abort_origin:error?.code==='hashi_gateway_timeout'?'deadline':'none',
        exception_type:error?.constructor?.name || 'Error',...networkCauseFacts(error)},
      {correlationId:req.hashiCorrelationId,severity:'error'});}catch{}
      const code=/^call_[a-z0-9_]{1,100}$/.test(error?.code || '')?error.code:'call_connection_lost';
      return reply(error.status || 502, { ok: false, error_code: code });
    }
  };
}
