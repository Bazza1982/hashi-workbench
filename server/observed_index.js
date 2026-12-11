import express from 'express';
import debugLogging from '../debug_log.cjs';
import { createHttpObservability } from './http_observability.js';
import { startRuntimeObservability } from './runtime_observability.js';

const { createWorkbenchDebugLogger } = debugLogging;
const debugLog = createWorkbenchDebugLogger('workbench-server-observability');
const nativeFetch = globalThis.fetch.bind(globalThis);
const httpObservability = createHttpObservability({ debugLog });

// Subsystems that are instantiated inside the legacy server index can discover
// the same sink/context without changing their public constructors. Tests that
// import those modules directly remain independent unless they explicitly pass one.
globalThis[Symbol.for('hashi.workbench.observability.log')] = debugLog;
globalThis[Symbol.for('hashi.workbench.observability.context')] = () => httpObservability.context();

// This must run before index.js creates express.json(). The wrapped parser owns
// the earliest request timestamp and propagates trace context through every
// downstream asynchronous route operation with AsyncLocalStorage.
httpObservability.patchExpressJson(express);

debugLog.record('observability.bootstrap.started', {
  node_version: process.version,
  pid: process.pid,
  content_logging_enabled: debugLog.contentLogging,
}, { durable: true });

await import('./index.js');

// index.js retains its business routes. Replace its historical fetch observer
// after module evaluation so future outbound traffic uses the non-blocking,
// trace-aware observer and never consumes streaming/unknown-length bodies just
// to log them. Gateway/discovery clients resolve global fetch at request time.
globalThis.fetch = httpObservability.observedFetch(nativeFetch);
const runtimeObservability = startRuntimeObservability({ debugLog });

debugLog.record('observability.bootstrap.ready', {
  global_fetch_observed: true,
  express_json_observed: true,
  runtime_health_observed: true,
  implicit_trace_context: true,
});

let stopping = false;
function stopObservability(reason) {
  if (stopping) return;
  stopping = true;
  runtimeObservability.stop();
  debugLog.record('observability.bootstrap.stopping', { reason }, { durable: true });
  debugLog.flushSync();
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.prependListener(signal, () => stopObservability(signal));
}
process.on('beforeExit', () => stopObservability('before_exit'));
process.on('exit', () => debugLog.flushSync());
