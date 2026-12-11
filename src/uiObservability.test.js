import test from 'node:test';
import assert from 'node:assert/strict';
import { RequestPriorityScheduler } from './features/workbench-runtime/networkPriority.js';
import {
  fetchTelemetryMode,
  uiEventSummaryDescriptor,
  uiNetworkDetailEnabled,
} from './uiTelemetryPolicy.js';

test('fetch failure keeps the original exception and durably reports typed evidence without its message',async t=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{value:{location:new URL('https://workbench.invalid/')},configurable:true});
  t.after(()=>previous?Object.defineProperty(globalThis,'window',previous):delete globalThis.window);
  const journal=[],original=new TypeError('private host name and credential');
  const target={async fetch(input,init){
    if(input==='/api/chat/unread-state/telemetry'){
      const envelope=JSON.parse(init.body);journal.push(...envelope.events);
      return new Response(JSON.stringify({ok:true,persisted:true,accepted_count:envelope.events.length}),{headers:{'content-type':'application/json'}});
    }
    throw original;
  }};
  const {installUiFetchTracing,flushUiDiagnostics}=await import('./uiObservability.js?fetch-failure-test');
  assert.equal(installUiFetchTracing(target),true);
  await assert.rejects(target.fetch('/api/call/operation',{method:'POST'}),error=>error===original);
  assert.equal(await flushUiDiagnostics(),true);
  const failure=journal.find(x=>x.event==='network.fetch_failed');
  assert.equal(failure?.exception_type,'TypeError');assert.equal(failure?.path,'/api/call/operation');
  assert.equal(failure?.error_message,undefined);assert.ok(!JSON.stringify(journal).includes('private host name'));
});

test('the installed fetch tracer joins a consumed response and commit to the exact HTTP correlation', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: { location: new URL('https://workbench.invalid/') }, configurable: true });
  t.after(() => previous ? Object.defineProperty(globalThis, 'window', previous) : delete globalThis.window);
  // Exact correlation between a response body and its commit is per-request
  // detail, so this contract is asserted in the mode an operator debugging a
  // browser profile runs: the per-request network diagnostic switched on. Off
  // by default, a data-carrying poll is summarised instead (see the summary test).
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: (key) => (key === 'workbench-ui-network-diagnostics' ? 'on' : null) },
    configurable: true,
  });
  t.after(() => previousStorage
    ? Object.defineProperty(globalThis, 'localStorage', previousStorage)
    : delete globalThis.localStorage);
  const journal = [];
  let correlationId, nativeResponse;
  const target = { async fetch(input, init) {
    if (input === '/api/chat/unread-state/telemetry') {
      const envelope = JSON.parse(init.body); journal.push(...envelope.events);
      return Response.json({ ok: true, persisted: true, accepted_count: envelope.events.length });
    }
    correlationId = init.headers.get('X-HASHI-Correlation-Id');
    nativeResponse = Response.json({ messages: [{ content: 'private-body' }] });
    return nativeResponse;
  } };
  const { installUiFetchTracing, flushUiDiagnostics } = await import('./uiObservability.js?response-correlation-test');
  const { traceReceptionState, observeReceptionCommit } = await import('./features/workbench-runtime/refreshDiagnostics.js');
  installUiFetchTracing(target);
  const scheduler = new RequestPriorityScheduler(target.fetch);
  const response = await scheduler.background('/api/transcript/a?private-query');
  assert.equal(response, nativeResponse); assert.equal(response.bodyUsed, false);
  const payload = await response.json();
  observeReceptionCommit(traceReceptionState({}, payload, 'transcript'), false);
  assert.equal(await flushUiDiagnostics(), true);
  const body = journal.find(event => event.event === 'network.body_completed');
  const commit = journal.find(event => event.event === 'reception.state_committed');
  assert.equal(body?.correlation_id, correlationId);
  assert.match(body?.operation_id || '', /^network-/);
  assert.equal(body?.operation_id, commit?.operation_id);
  assert.equal(commit?.correlation_id, correlationId);
  assert.ok(!JSON.stringify(journal).includes('private-'));
});

test('an unrelated click does not turn background fetches into detailed interaction traces', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: { location: new URL('https://workbench.invalid/') }, configurable: true });
  t.after(() => previous ? Object.defineProperty(globalThis, 'window', previous) : delete globalThis.window);
  // This test is about tracing detail, which now requires the per-request
  // network diagnostic to be switched on for the browser profile.
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: (key) => (key === 'workbench-ui-network-diagnostics' ? 'on' : null) },
    configurable: true,
  });
  t.after(() => previousStorage
    ? Object.defineProperty(globalThis, 'localStorage', previousStorage)
    : delete globalThis.localStorage);
  const journal = [];
  const sent = new Map();
  const target = { async fetch(input, init) {
    if (input === '/api/chat/unread-state/telemetry') {
      const { events } = JSON.parse(init.body);
      journal.push(...events);
      return Response.json({ ok: true, persisted: true, accepted_count: events.length });
    }
    sent.set(input, init.headers);
    return Response.json({}, { status: input.endsWith('/activity') ? 503 : 200 });
  } };
  const { beginUiInteraction, flushUiDiagnostics, installUiFetchTracing } =
    await import('./uiObservability.js?background-interaction-test');
  installUiFetchTracing(target);
  const scheduler = new RequestPriorityScheduler(target.fetch);
  t.after(() => scheduler.dispose());
  const { interactionId } = beginUiInteraction('click');
  const poll = '/api/transcript/one/poll';
  const failing = '/api/agents/two/activity';
  const foreground = '/api/transcript/three';
  await (await scheduler.background(poll)).json();
  await (await scheduler.background(failing)).json();
  await (await scheduler.foreground(foreground)).json();
  assert.equal(await flushUiDiagnostics(), true);

  assert.equal(sent.get(poll).get('X-HASHI-Interaction-Id'), null);
  assert.ok(sent.get(poll).get('X-HASHI-Correlation-Id'));
  assert.equal(sent.get(foreground).get('X-HASHI-Interaction-Id'), interactionId);
  assert.equal(journal.some(row => row.path === poll && /^network\.fetch_/u.test(row.event)), false);
  const failure = journal.find(row => row.path === failing && row.event === 'network.fetch_completed');
  assert.equal(failure?.status, 503);
  assert.equal(failure?.correlation_id, sent.get(failing).get('X-HASHI-Correlation-Id'));
  assert.equal(failure?.interaction_id, null);
  assert.ok(journal.some(row => row.path === foreground && row.event === 'network.fetch_started'
    && row.interaction_id === interactionId));
});

test('routine queue summaries group the same polling route while slow waits keep exact request evidence', () => {
  const waiting = { priority: 'background', queue_wait_ms: 30, duration_ms: 30 };
  const first = uiEventSummaryDescriptor('network.queue_dispatched', {
    ...waiting, path: '/api/transcript/one/poll',
  });
  const second = uiEventSummaryDescriptor('network.queue_dispatched', {
    ...waiting, path: '/api/transcript/two/poll',
  });
  assert.equal(first?.dimensions.path, '/api/transcript/:agent/poll');
  assert.deepEqual(first, second);
  assert.equal(uiEventSummaryDescriptor('network.queue_dispatched', {
    ...waiting, path: '/api/transcript/one/poll', queue_wait_ms: 1800,
  }), null);
});

test('a successful poll that carries data is summarised, not written one row per request', () => {
  const base = { priority: 'background', status: 200, duration_ms: 24, path: '/api/chat/events' };
  const withItems = uiEventSummaryDescriptor('network.body_completed', { ...base, has_payload_items: true });
  const empty = uiEventSummaryDescriptor('network.body_completed', { ...base, has_payload_items: false });

  assert.equal(withItems?.event, 'network.body_completed_summary');
  assert.equal(withItems?.dimensions.payload, 'items', 'the payload fact survives as a dimension');
  assert.equal(empty?.dimensions.payload, 'empty');
  assert.equal(withItems?.dimensions.path, '/api/chat/events');
  assert.equal(withItems?.durationMs, 24);

  // Exceptional polls stay exact per-request evidence.
  assert.equal(uiEventSummaryDescriptor('network.body_completed', {
    ...base, duration_ms: 1800, has_payload_items: true,
  }), null);
  assert.equal(uiEventSummaryDescriptor('network.body_completed', {
    ...base, status: 503, has_payload_items: true,
  }), null);

  // An operator who switched the network diagnostic on still gets the row.
  assert.equal(uiEventSummaryDescriptor('network.body_completed', {
    ...base, has_payload_items: true,
  }, { networkDetail: true }), null);
  // ...but an empty poll is summarised even then.
  assert.equal(uiEventSummaryDescriptor('network.body_completed', {
    ...base, has_payload_items: false,
  }, { networkDetail: true })?.dimensions.payload, 'empty');
});

test('routine per-request network detail is opt-in; failures and slow requests stay visible', () => {
  assert.equal(fetchTelemetryMode({ status: 200, durationMs: 40, interactionId: 'interaction-1' }), 'summary');
  assert.equal(fetchTelemetryMode({
    status: 200, durationMs: 40, interactionId: 'interaction-1', networkDetail: true,
  }), 'detail');
  assert.equal(fetchTelemetryMode({ status: 200, durationMs: 40 }), 'summary');
  assert.equal(fetchTelemetryMode({ status: 503, durationMs: 40, interactionId: 'interaction-1' }), 'detail');
  assert.equal(fetchTelemetryMode({ status: 200, durationMs: 1_500 }), 'detail');
  assert.equal(fetchTelemetryMode({ failed: true }), 'detail');
  assert.equal(uiNetworkDetailEnabled({}), false);
  assert.equal(uiNetworkDetailEnabled({
    localStorage: { getItem: (key) => (key === 'workbench-ui-network-diagnostics' ? 'on' : null) },
  }), true);
});

test('a production page writes no per-request network detail, only failures', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: { location: new URL('https://workbench.invalid/') }, configurable: true });
  t.after(() => previous ? Object.defineProperty(globalThis, 'window', previous) : delete globalThis.window);
  const journal = [];
  const target = { async fetch(input, init) {
    if (input === '/api/chat/unread-state/telemetry') {
      const { events } = JSON.parse(init.body);
      journal.push(...events);
      return Response.json({ ok: true, persisted: true, accepted_count: events.length });
    }
    return Response.json({}, { status: input.endsWith('/activity') ? 503 : 200 });
  } };
  const { beginUiInteraction, flushUiDiagnostics, installUiFetchTracing } =
    await import('./uiObservability.js?network-detail-default-off-test');
  installUiFetchTracing(target);
  const { interactionId } = beginUiInteraction('click');
  const routine = '/api/agents/one/overview';
  const failing = '/api/agents/two/activity';
  await target.fetch(routine);
  await target.fetch(failing);
  assert.equal(await flushUiDiagnostics(), true);

  assert.equal(journal.some(row => row.event === 'network.fetch_started'), false);
  assert.equal(journal.some(row => row.path === routine && row.event === 'network.fetch_completed'), false);
  const failure = journal.find(row => row.path === failing && row.event === 'network.fetch_completed');
  assert.equal(failure?.status, 503);
  assert.equal(failure?.interaction_id, interactionId);
});
test('a fast live-call route probe is collapsed per phase instead of five raw rows per probe', () => {
  const summary = uiEventSummaryDescriptor('call.transport.response_headers',
    { operation: 'route', status: 200, duration_ms: 12 });
  assert.equal(summary?.event, 'call.transport.route_probe_summary');
  assert.deepEqual(summary?.dimensions, { phase: 'response_headers', operation: 'route' });

  // A failed, slow or per-request-diagnosed probe keeps its individual row.
  assert.equal(uiEventSummaryDescriptor('call.transport.response_headers',
    { operation: 'route', status: 503, duration_ms: 12 }), null);
  // No status at all is a transport failure, not a success: it must not be
  // read as 0 and folded into an info-level bucket.
  assert.equal(uiEventSummaryDescriptor('call.transport.response_headers',
    { operation: 'route', duration_ms: 12 }), null);
  assert.equal(uiEventSummaryDescriptor('call.transport.request_failed',
    { operation: 'route', error_code: 'call_browser_failed', duration_ms: 12 }), null);
  // A 200 the caller rejected is still a failure of the probe.
  assert.equal(uiEventSummaryDescriptor('call.transport.request_failed',
    { operation: 'route', status: 200, error_code: 'call_response_invalid', duration_ms: 12 }), null);
  assert.equal(uiEventSummaryDescriptor('call.transport.abort_requested',
    { operation: 'route', status: 0, duration_ms: 6_500 }), null);
  assert.equal(uiEventSummaryDescriptor('call.transport.response_headers',
    { operation: 'route', status: 200, duration_ms: 5000 }), null);
  assert.equal(uiEventSummaryDescriptor('call.transport.response_headers',
    { operation: 'route', status: 200, duration_ms: 12 }, { networkDetail: true }), null);
  assert.equal(uiEventSummaryDescriptor('call.transport.response_headers',
    { operation: 'observe', status: 200, duration_ms: 12 }), null);
});

test('poller pause and resume churn is summarised while the poll outcome stays individual', () => {
  const paused = uiEventSummaryDescriptor('refresh.poll_paused',
    { poller: 'display', receive_in_background: false, hidden: true, in_flight: false });
  assert.equal(paused?.event, 'refresh.poll_paused_summary');
  assert.deepEqual(paused?.dimensions,
    { poller: 'display', receive_in_background: false, hidden: true, in_flight: false });

  const resumed = uiEventSummaryDescriptor('refresh.poll_resumed',
    { poller: 'reception', receive_in_background: true, hidden: false, in_flight: true });
  assert.equal(resumed?.event, 'refresh.poll_resumed_summary');

  assert.equal(uiEventSummaryDescriptor('refresh.poll_completed',
    { path: '/api/agents/:agent/overview', status: 200, duration_ms: 10, hidden: false })?.event,
  'refresh.poll_completed_summary');
});


test('a failed route probe keeps its error row instead of being folded into the routine bucket', async () => {
  const journal = [];
  const target = { async fetch(input, init) {
    if (input === '/api/chat/unread-state/telemetry') {
      const { events } = JSON.parse(init.body);
      journal.push(...events);
      return Response.json({ ok: true, persisted: true, accepted_count: events.length });
    }
    return Response.json({}, { status: 200 });
  } };
  const observability = await import('./uiObservability.js?route-probe-failure-detail-test');
  observability.installUiFetchTracing(target);
  const { createCallDiagnostics } = await import('./features/call/callDiagnostics.js');
  const { createCallApi } = await import('./features/call/callApi.js');
  const routeCall = fetchImpl => createCallApi(fetchImpl,
    { diagnostics: createCallDiagnostics({ emit: observability.emitDebugUiEvent }) });

  // The producer has no HTTP status at all when the connection never opened.
  await assert.rejects(routeCall(async () => { throw new TypeError('Failed to fetch'); })({ operation: 'route' }));
  // A real 200 whose body the caller then rejects is not a successful probe either.
  await assert.rejects(routeCall(async () => new Response('<html>not json</html>',
    { status: 200, headers: { 'content-type': 'text/html' } }))({ operation: 'route' }));

  assert.equal(await observability.flushUiDiagnostics(), true);

  assert.deepEqual(journal.filter(row => row.event === 'call.transport.route_probe_summary'), [],
    'a failed probe is never folded away');
  const failures = journal.filter(row => row.event === 'call.transport.request_failed');
  assert.equal(failures.length, 2);
  for (const failure of failures) {
    assert.equal(failure.severity, 'error');
    assert.equal(failure.operation, 'route');
    assert.ok(String(failure.request_id || '').length > 0);
  }
  assert.deepEqual(failures.map(row => row.status), [undefined, 200]);
  assert.deepEqual(failures.map(row => row.error_code), ['call_browser_failed', 'call_response_invalid']);
});
