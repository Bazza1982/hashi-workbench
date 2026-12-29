import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import { readBoundedResponse } from './bounded_response.js';
import { containsPrivateUpstreamContent } from './request_privacy_policy.js';
import { shouldRecordUpstreamCompletion } from './log_diet.js';

function bounded(value, maximum = 160) {
  return String(value || '').slice(0, maximum);
}

function severityForStatus(status) {
  return status >= 500 ? 'error' : status >= 400 ? 'warning' : 'info';
}

function diagnosticTarget(value) {
  try { return bounded(new URL(String(value), 'http://relative.invalid').pathname, 240); }
  catch { return bounded(String(value).split(/[?#]/u, 1)[0], 240); }
}

function networkCauseFacts(error) {
  const cause = error?.cause;
  if (!cause || typeof cause !== 'object') return {};
  const token = value => /^[A-Za-z0-9_.:-]{1,120}$/u.test(String(value || ''))
    ? String(value) : undefined;
  const errno = Number.isSafeInteger(cause.errno) ? cause.errno : undefined;
  const causeCode = token(cause.code);
  return {
    cause_type: token(cause.name || cause.constructor?.name) || 'Error',
    cause_code: causeCode,
    cause_errno: errno,
    cause_syscall: token(cause.syscall),
    // Undici reports an idle keep-alive socket closed by the peer as
    // UND_ERR_SOCKET. It is a transport/pool recycle, not an upstream verdict.
    transport_class: causeCode === 'UND_ERR_SOCKET'
      ? 'socket_recycled_without_response'
      : causeCode ? 'network_error' : 'unknown',
    retryable_transport: causeCode === 'UND_ERR_SOCKET',
  };
}

function tracedFetchArguments(input, init, {
  correlationId,
  traceId,
  spanId,
  interactionId,
}) {
  const headers = new Headers(init?.headers || input?.headers || {});
  headers.set('X-HASHI-Correlation-Id', correlationId);
  headers.set('X-HASHI-Trace-Id', traceId);
  headers.set('X-HASHI-Span-Id', spanId);
  if (interactionId) headers.set('X-HASHI-Interaction-Id', interactionId);
  if (typeof Request !== 'undefined' && input instanceof Request) {
    return [new Request(input, { ...(init || {}), headers }), undefined];
  }
  return [input, { ...(init || {}), headers }];
}

/**
 * Server-wide request context that can be installed before server/index.js is evaluated.
 * It deliberately wraps only Express JSON parsing and global outbound fetch; route semantics stay owned by index.js.
 */
export function createHttpObservability({ debugLog } = {}) {
  if (!debugLog?.record) throw new TypeError('createHttpObservability requires debugLog');
  const contextStore = new AsyncLocalStorage();
  let restoreJson = null;

  function context() { return contextStore.getStore() || null; }

  function patchExpressJson(expressModule) {
    if (restoreJson) return restoreJson;
    const originalJson = expressModule.json.bind(expressModule);
    expressModule.json = (...args) => {
      const parser = originalJson(...args);
      return (req, res, next) => {
        const correlationId = bounded(req.get?.('x-hashi-correlation-id') || crypto.randomUUID());
        const traceId = bounded(req.get?.('x-hashi-trace-id') || correlationId);
        const parentSpanId = bounded(req.get?.('x-hashi-span-id') || '');
        const spanId = crypto.randomUUID();
        const interactionId = bounded(req.get?.('x-hashi-interaction-id') || '');
        const started = process.hrtime.bigint();
        req.headers['x-hashi-correlation-id'] = correlationId;
        req.headers['x-hashi-trace-id'] = traceId;
        req.headers['x-hashi-interaction-id'] = interactionId;
        res.setHeader('x-hashi-correlation-id', correlationId);
        res.setHeader('x-hashi-trace-id', traceId);
        const ctx = { correlationId, traceId, spanId, parentSpanId, interactionId, started };
        if (req.method !== 'GET') debugLog.record('http.ingress.received', {
          method: req.method,
          path: req.path || req.url?.split('?')[0] || '',
          content_type: req.get?.('content-type') || '',
          content_length: Number(req.get?.('content-length') || 0),
          user_agent: req.get?.('user-agent') || '',
        }, { correlationId, traceId, spanId, parentSpanId, interactionId });
        contextStore.run(ctx, () => parser(req, res, (error) => {
          const parseDuration = Number(process.hrtime.bigint() - started) / 1e6;
          if (error) {
            debugLog.record('http.ingress.parse_failed', {
              method: req.method,
              path: req.path || req.url?.split('?')[0] || '',
              status: Number(error?.status || 400),
              exception_type: error?.constructor?.name || 'Error',
              error_code: bounded(error?.type || error?.code || 'request_parse_failed', 120),
              parse_duration_ms: parseDuration,
            }, {
              severity: severityForStatus(Number(error?.status || 400)),
              correlationId, traceId, spanId, parentSpanId, interactionId,
            });
            return next(error);
          }
          if (req.method !== 'GET') debugLog.record('http.ingress.parsed', {
            method: req.method,
            path: req.path || req.url?.split('?')[0] || '',
            parse_duration_ms: parseDuration,
            body_key_count: req.body && typeof req.body === 'object' && !Array.isArray(req.body)
              ? Object.keys(req.body).length : 0,
            query_key_count: Object.keys(req.query || {}).length,
          }, { correlationId, traceId, spanId, parentSpanId, interactionId });
          return next();
        }));
      };
    };
    restoreJson = () => {
      expressModule.json = originalJson;
      restoreJson = null;
    };
    return restoreJson;
  }

  function observedFetch(nativeFetch) {
    return async function tracedFetch(input, init = {}) {
      const ctx = context();
      const correlationId = ctx?.correlationId || crypto.randomUUID();
      const traceId = ctx?.traceId || correlationId;
      const parentSpanId = ctx?.spanId || null;
      const spanId = crypto.randomUUID();
      const started = process.hrtime.bigint();
      const target = typeof input === 'string' || input instanceof URL ? String(input) : String(input?.url || '');
      const targetPath = diagnosticTarget(target);
      const method = String(init?.method || input?.method || 'GET').toUpperCase();
      const privateContent = containsPrivateUpstreamContent(target);
      if (method !== 'GET') debugLog.record('upstream.request.started', { method, target: targetPath }, {
        correlationId, traceId, spanId, parentSpanId, interactionId: ctx?.interactionId,
        content: privateContent ? undefined : { headers: init?.headers, body: init?.body },
      });
      try {
        const args = tracedFetchArguments(input, init, {
          correlationId,
          traceId,
          spanId,
          interactionId: ctx?.interactionId,
        });
        const response = await nativeFetch(...args);
        const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
        // Log diet: a healthy fast GET is routine and stays out of the journal
        // unless verbose logging is on. Failures, slow calls and writes keep it.
        if (shouldRecordUpstreamCompletion({ method, status: response.status, durationMs })) {
          const contentType = String(response.headers.get('content-type') || '');
          const contentLength = Number(response.headers.get('content-length') || 0);
          let responseBody;
          const captureSafe = debugLog.contentLogging
            && !privateContent
            && !/text\/event-stream/i.test(contentType)
            && /json|text|javascript|xml/i.test(contentType)
            && contentLength > 0 && contentLength <= 1_048_576;
          if (captureSafe) {
            try { responseBody = (await readBoundedResponse(response.clone(), { maxBytes: 1_048_576, timeoutMs: 1000 })).toString('utf8'); }
            catch (error) {
              debugLog.record('upstream.response_capture_failed', {
                method, target: targetPath, status: response.status,
                exception_type: error?.constructor?.name || 'Error',
              }, { severity: 'warning', correlationId, traceId, spanId, parentSpanId });
            }
          }
          debugLog.record('upstream.request.completed', {
            method, target: targetPath, status: response.status, ok: response.ok,
            content_type: contentType,
            content_length: contentLength || null,
            body_capture: captureSafe ? (responseBody === undefined ? 'failed' : 'captured')
              : privateContent ? 'skipped_private'
                : debugLog.contentLogging ? 'skipped_stream_unknown_or_size' : 'disabled',
            duration_ms: durationMs,
          }, {
            correlationId, traceId, spanId, parentSpanId, interactionId: ctx?.interactionId,
            content: responseBody === undefined ? undefined : { response_body: responseBody },
          });
        }
        return response;
      } catch (error) {
        const causeFacts = networkCauseFacts(error);
        const overviewCancelled = init?.signal?.aborted && init.signal.reason?.code === 'AGENT_OVERVIEW_CLIENT_CLOSED';
        debugLog.record(overviewCancelled ? 'upstream.request.cancelled' : 'upstream.request.failed', {
          method, target: targetPath,
          exception_type: error?.constructor?.name || 'Error',
          abort_origin: init?.signal?.aborted ? 'caller_signal'
            : ['AbortError', 'TimeoutError'].includes(error?.name) || error?.cause?.name === 'TimeoutError'
              ? 'deadline_or_transport' : 'none',
          ...causeFacts,
          duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
        }, {
          severity: overviewCancelled ? 'info'
            : causeFacts.transport_class === 'socket_recycled_without_response' ? 'warning' : 'error',
          correlationId, traceId, spanId, parentSpanId,
          interactionId: ctx?.interactionId,
        });
        throw error;
      }
    };
  }

  return { context, patchExpressJson, observedFetch };
}
