import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { once } from 'node:events';

import { createChatUnreadRouter } from './chat_unread_store.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import debugLogging from '../debug_log.cjs';
import { createCallDiagnostics, callErrorFacts } from '../src/features/call/callDiagnostics.js';
import { createCallJsonErrorHandler } from './call_proxy.js';

function stubStore() {
  return { sync() { return { schema_version: 2, revision: 0, scopes: [] }; } };
}

// These cases verify the writer/evidence path with every event recorded; the
// default log diet filter is covered separately in log_diet.test.js.
function withVerboseLogs(t) {
  const previous = process.env.HASHI_WORKBENCH_VERBOSE_LOGS;
  process.env.HASHI_WORKBENCH_VERBOSE_LOGS = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.HASHI_WORKBENCH_VERBOSE_LOGS;
    else process.env.HASHI_WORKBENCH_VERBOSE_LOGS = previous;
  });
}

test('call evidence survives the real telemetry writer without content logging or relabelling late callbacks',async t=>{
  withVerboseLogs(t);
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'call-telemetry-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const prior=process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING;
  process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING='0';
  t.after(()=>{if(prior===undefined)delete process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING;else process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING=prior;});
  const filePath=path.join(directory,'call.jsonl');
  const logger=debugLogging.createWorkbenchDebugLogger('call-telemetry-test',{filePath});
  const events=[];
  const diagnostics=createCallDiagnostics({makeId:()=> 'media-1',emit:(event,details)=>events.push({event,...details})});
  diagnostics.bind({call_id:'old-call',client_id:'client-1',generation:'generation-1',session_id:'session-1'});
  const oldCamera=diagnostics.capture();
  diagnostics.bind({call_id:'new-call',client_id:'client-1',generation:'generation-2',session_id:'session-2'});
  oldCamera('camera.open_failed',callErrorFacts(new DOMException('private device name and credential','NotReadableError')));
  diagnostics.capture()('input.summary',{rms_ratio:.003,peak_ratio:.02,clipping_ratio:0,
    speech_probability_max:.91,sample_rate_hz:48000,audio_frame_count:156,echo_cancellation:true});
  const origin=await withServer(t,logger);
  const response=await fetch(`${origin}/api/chat/unread-state/telemetry`,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({events}),
  });
  assert.equal(response.status,200);const acknowledgement=await response.json();
  assert.equal(acknowledgement.persisted,true);assert.equal(acknowledgement.accepted_count,2);
  const raw=fs.readFileSync(filePath,'utf8');const rows=raw.trim().split('\n').map(JSON.parse);
  assert.equal(rows[0].details.call_id,'old-call');assert.equal(rows[0].details.function_generation_id,'generation-1');
  assert.equal(rows[1].details.call_id,'new-call');assert.equal(rows[1].details.function_generation_id,'generation-2');
  assert.equal(rows[0].details.error_type,'NotReadableError');
  assert.equal(rows[1].details.rms_ratio,.003);assert.equal(rows[1].details.peak_ratio,.02);
  assert.equal(rows[1].details.speech_probability_max,.91);assert.equal(rows[1].details.sample_rate_hz,48000);
  assert.ok(rows.every(row=>row.debug_content===undefined));assert.ok(!raw.includes('private device name'));
});

test('call JSON rejection is observable before the proxy without logging its body',async t=>{
  const rows=[],app=express();
  app.post('/api/call/operation',express.json({limit:'128b'}),()=>assert.fail('invalid JSON reached call admission'),
    createCallJsonErrorHandler({debugLog:{record(event,details){rows.push({event,...details});}}}));
  const server=http.createServer(app);server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin=`http://127.0.0.1:${server.address().port}`;
  for(const [body,status,type] of [['{"text":"private payload"',400,'entity.parse.failed'],[JSON.stringify({text:'private payload'.repeat(20)}),413,'entity.too.large']]){
    const response=await fetch(`${origin}/api/call/operation`,{method:'POST',headers:{'content-type':'application/json'},body});
    assert.equal(response.status,status);assert.equal((await response.json()).error_code,'call_body_invalid');
    assert.equal(rows.at(-1).status,status);assert.equal(rows.at(-1).error_type,type);
  }
  assert.equal(rows.length,2);assert.ok(!JSON.stringify(rows).includes('private payload'));
});

async function withServer(t, debugLog) {
  const app = express();
  app.use(express.json());
  app.use('/api/chat/unread-state', createChatUnreadRouter({ store: stubStore(), debugLog }));
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('renderer telemetry ACK means every accepted event was durably recorded', async (t) => {
  withVerboseLogs(t);
  const rows = [];
  const debugLog = {
    diagnosticMetadata(value) {
      return { client_sequence: value.client_sequence, duration_ms: value.duration_ms };
    },
    async recordAsync(event, details, options) {
      rows.push({ event, details, options });
      return { event };
    },
    record() {},
    health() { return { queue_depth: 0, write_failures: 0 }; },
  };
  const origin = await withServer(t, debugLog);
  const response = await fetch(`${origin}/api/chat/unread-state/telemetry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hashi-correlation-id': 'transport-corr' },
    body: JSON.stringify({
      schema_version: 2,
      renderer_session_id: 'renderer-1',
      events: [
        { event: 'network.fetch_completed', event_id: 'ui-1', client_sequence: 1,
          trace_id: 'trace-1', interaction_id: 'interaction-1', page: '/', duration_ms: 12, status: 200 },
        { event: 'error.javascript', event_id: 'ui-2', client_sequence: 2,
          trace_id: 'trace-2', severity: 'error', page: '/', exception_type: 'TypeError', line: 9 },
      ],
    }),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.persisted, true);
  assert.equal(body.accepted_count, 2);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].event, 'ui.network.fetch_completed');
  assert.equal(rows[0].options.eventId, 'ui-1');
  assert.equal(rows[0].options.traceId, 'trace-1');
  assert.equal(rows[0].options.interactionId, 'interaction-1');
  assert.equal(rows[0].details.duration_ms, 12);
  assert.equal(rows[1].options.severity, 'error');
});

test('renderer telemetry returns 503 instead of false success when persistence fails', async (t) => {
  withVerboseLogs(t);
  const debugLog = {
    diagnosticMetadata() { return {}; },
    async recordAsync() { throw new Error('disk full'); },
    record() {},
    health() { return { write_failures: 1 }; },
  };
  const origin = await withServer(t, debugLog);
  const response = await fetch(`${origin}/api/chat/unread-state/telemetry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ events: [{ event: 'interaction.click', event_id: 'ui-1', page: '/' }] }),
  });
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.persisted, false);
  assert.equal(body.error_code, 'ui_telemetry_persist_failed');
});

test('renderer telemetry rejects malformed or oversized batches before persistence', async (t) => {
  let calls = 0;
  const debugLog = {
    diagnosticMetadata() { return {}; },
    async recordAsync() { calls += 1; },
    record() {},
    health() { return {}; },
  };
  const origin = await withServer(t, debugLog);
  for (const payload of [
    { events: [] },
    { events: [{ event: 'bad event name' }] },
    { events: Array.from({ length: 101 }, () => ({ event: 'interaction.click' })) },
  ]) {
    const response = await fetch(`${origin}/api/chat/unread-state/telemetry`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    assert.equal(response.status, 400);
  }
  assert.equal(calls, 0);
});

test('refresh poll diagnostics keep poller, hidden, frozen and in-flight fields', async (t) => {
  withVerboseLogs(t);
  const rows = [];
  const debugLog = {
    diagnosticMetadata(value) { return { client_sequence: value.client_sequence }; },
    async recordAsync(event, details) { rows.push({ event, details }); return { event }; },
    record() {},
    health() { return { queue_depth: 0, write_failures: 0 }; },
  };
  const origin = await withServer(t, debugLog);
  const response = await fetch(`${origin}/api/chat/unread-state/telemetry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ schema_version: 2, renderer_session_id: 'renderer-poll', events: [{
      event: 'refresh.poll_paused', event_id: 'ui-poll', poller: 'transcript',
      poller_id: 'poll-3', hidden: true, page_hidden: false, frozen: true, in_flight: true,
      resumed: false, duration_ms: 123, scheduled_delay_ms: 15000,
    }] }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).persisted, true);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].details.poller, 'transcript');
  assert.equal(rows[0].details.poller_id, 'poll-3');
  assert.equal(rows[0].details.hidden, true);
  assert.equal(rows[0].details.page_hidden, false);
  assert.equal(rows[0].details.frozen, true);
  assert.equal(rows[0].details.in_flight, true);
  assert.equal(rows[0].details.scheduled_delay_ms, 15000);
});

test('input latency segments and long-task attribution survive the real telemetry writer', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'input-latency-telemetry-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const prior = process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING;
  process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING = '0';
  t.after(() => {
    if (prior === undefined) delete process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING;
    else process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING = prior;
  });
  const filePath = path.join(directory, 'input-latency.jsonl');
  const logger = debugLogging.createWorkbenchDebugLogger('input-latency-test', { filePath });
  const origin = await withServer(t, logger);
  const response = await fetch(`${origin}/api/chat/unread-state/telemetry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      schema_version: 2,
      renderer_session_id: 'renderer-latency',
      events: [
        { event: 'performance.input_latency', event_id: 'ui-latency-1', tag: 'textarea',
          element_id: 'composer-input', class_name: 'chat-composer__input', input_type: 'textarea',
          value_length: 12, composing: false, start_ms: 1200, duration_ms: 1180,
          queue_wait_ms: 860, handling_ms: 40, presentation_wait_ms: 280,
          timing_source: 'event_timing', presentation_source: 'event_timing_duration',
          unknown_segment_count: 0, keydown_to_input_ms: 55, probe_phase: 'input_event',
          recent_event_names: ['network.fetch_summary@-40ms'], interaction_id: 'interaction-typing' },
        { event: 'performance.long_task', event_id: 'ui-longtask-1', duration_ms: 340, start_ms: 900,
          entry_type: 'longtask', attribution_status: 'reported', attribution_count: 2,
          attribution_names: ['script:chat-panel-9f.js', 'div:composer-input'] },
        { event: 'performance.long_animation_frame', event_id: 'ui-loaf-1', duration_ms: 420,
          blocking_duration_ms: 380, pre_render_ms: 100, render_delay_ms: 200,
          style_layout_paint_ms: 120, render_phase_status: 'reported', unknown_render_phase_count: 0,
          script_count: 4, attribution_status: 'reported',
          script_sources: ['chat-panel.js'], script_functions: ['onComposerInput'],
          script_invoker_types: ['event-listener'], forced_style_layout_ms: 12 },
      ],
    }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).persisted, true);
  const raw = fs.readFileSync(filePath, 'utf8');
  const rows = raw.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(rows.length, 3);
  const latency = rows.find((row) => row.event === 'ui.performance.input_latency');
  assert.equal(latency.details.queue_wait_ms, 860);
  assert.equal(latency.details.handling_ms, 40);
  assert.equal(latency.details.presentation_wait_ms, 280);
  assert.equal(latency.details.duration_ms, 1180);
  assert.equal(latency.details.timing_source, 'event_timing');
  assert.equal(latency.details.keydown_to_input_ms, 55);
  assert.equal(latency.details.value_length, 12);
  assert.deepEqual(latency.details.recent_event_names, ['network.fetch_summary@-40ms']);
  assert.equal(latency.interaction_id, 'interaction-typing');
  const longTask = rows.find((row) => row.event === 'ui.performance.long_task');
  assert.equal(longTask.details.attribution_status, 'reported');
  assert.deepEqual(longTask.details.attribution_names, ['script:chat-panel-9f.js', 'div:composer-input']);
  const frame = rows.find((row) => row.event === 'ui.performance.long_animation_frame');
  assert.equal(frame.details.blocking_duration_ms, 380);
  assert.equal(frame.details.pre_render_ms, 100);
  assert.equal(frame.details.render_delay_ms, 200);
  assert.equal(frame.details.style_layout_paint_ms, 120);
  assert.equal(frame.details.render_phase_status, 'reported');
  assert.equal(frame.details.unknown_render_phase_count, 0);
  assert.deepEqual(frame.details.script_functions, ['onComposerInput']);
  assert.ok(rows.every((row) => row.debug_content === undefined));
});

test('ime incident probe strings survive the real telemetry writer without truncation', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ime-incident-telemetry-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const prior = process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING;
  process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING = '0';
  t.after(() => {
    if (prior === undefined) delete process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING;
    else process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING = prior;
  });
  const filePath = path.join(directory, 'ime-incident.jsonl');
  const logger = debugLogging.createWorkbenchDebugLogger('ime-incident-test', { filePath });
  const origin = await withServer(t, logger);
  const trail = Array.from({ length: 28 }, (_, index) => (
    `-${4000 - index * 100}ms composition_update f=1 v=12 c=3 s=4:4 fs=composing`)).join('; ');
  assert.ok(trail.length > 500, 'the probe trail is longer than the 160 character diagnostic budget');
  const snapshot = 'ios=1 pwa=1 fs=content ta=320x42@618 sh=84 st=0 vv=390x500@3 ih=664 sel=1:2 active=same renders=4 muts=2';
  const response = await fetch(`${origin}/api/chat/unread-state/telemetry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      schema_version: 2,
      renderer_session_id: 'renderer-ime',
      events: [{
        event: 'ime.incident', event_id: 'ui-ime-1', incident_kind: 'composition_stalled',
        ime_event: 'composition_update', field_state: 'composing', mount: 'node_1',
        step_count: 37, value_length: 12, confirmed_length: 3,
        ime_trail: trail, ime_snapshot: snapshot,
      }],
    }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).persisted, true);
  const rows = fs.readFileSync(filePath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].event, 'ui.ime.incident');
  assert.equal(rows[0].details.incident_kind, 'composition_stalled');
  assert.equal(rows[0].details.ime_trail, trail);
  assert.equal(rows[0].details.ime_snapshot, snapshot);
  assert.equal(rows[0].diagnostics.ime_trail, trail);
  assert.equal(rows[0].diagnostics.ime_snapshot, snapshot);
  assert.ok(rows[0].debug_content === undefined);
});
