import crypto from 'node:crypto';
import express from 'express';

function cookieValue(req, name) {
  const source = String(req?.headers?.cookie || '');
  for (const part of source.split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) {
      try { return decodeURIComponent(value.join('=')); } catch { return ''; }
    }
  }
  return '';
}
function sessionCookieName(req) {
  // Cookies ignore ports. Namespacing by our listening port prevents another
  // Workbench on the same host from replacing this stream's bootstrap cookie.
  const port = Number(req.socket?.localPort);
  return Number.isSafeInteger(port) && port > 0 && port <= 65535
    ? `hashi_event_session_${port}` : 'hashi_event_session';
}
function constantTimeEqual(leftValue, rightValue) {
  const left = Buffer.from(String(leftValue || ''), 'utf8');
  const right = Buffer.from(String(rightValue || ''), 'utf8');
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function writeFrame(response, frame) {
  if (response.destroyed || response.writableEnded) return false;
  if (Number(response.writableLength || 0) + Buffer.byteLength(frame) > 256 * 1024) {
    response.destroy();
    return false;
  }
  response.write(frame);
  return true;
}

function writeEvent(response, event) {
  return writeFrame(response, `id: ${event.event_id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}

export function createWorkbenchEventRouter({
  events,
  sessionToken,
  heartbeatMs = 25_000,
  debugLog = null,
} = {}) {
  if (!events || typeof events.subscribe !== 'function') {
    throw new TypeError('createWorkbenchEventRouter requires an event publisher');
  }
  const expectedToken = String(sessionToken || '');
  if (expectedToken.length < 32) {
    throw new TypeError('createWorkbenchEventRouter requires a strong session token');
  }
  const log = debugLog || globalThis[Symbol.for('hashi.workbench.observability.log')] || null;

  const router = express.Router();
  router.get('/session', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Set-Cookie',
      `${sessionCookieName(req)}=${expectedToken}; HttpOnly; SameSite=Strict; Path=/api/workbench/events`,
    );
    return res.status(204).end();
  });
  router.get('/', (req, res) => {
    const connectionId = crypto.randomUUID();
    const started = process.hrtime.bigint();
    const correlationId = req.hashiCorrelationId;
    if (!constantTimeEqual(cookieValue(req, sessionCookieName(req)), expectedToken)) {
      log?.record?.('sse.connection.rejected', {
        connection_id: connectionId,
        reason: 'auth_required',
      }, { severity: 'warning', correlationId });
      return res.status(401).json({ ok: false, error_code: 'workbench_event_auth_required' });
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let delivered = 0;
    let heartbeats = 0;
    let heartbeat;
    let unsubscribe = () => {};
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      log?.record?.('sse.connection.closed', {
        connection_id: connectionId,
        delivered_count: delivered,
        heartbeat_count: heartbeats,
        duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
      }, { correlationId });
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    const lastEventId = String(req.get('last-event-id') || '');
    log?.record?.('sse.connection.opened', {
      connection_id: connectionId,
      heartbeat_ms: heartbeatMs,
      has_last_event_id: Boolean(lastEventId),
    }, { correlationId });

    if (lastEventId) {
      const replay = events.since(lastEventId);
      if (replay.reset_required) {
        const reset = events.publish({ type: events.resetEventType || 'canvas.events.reset' });
        if (!writeEvent(res, reset)) return undefined;
        delivered += 1;
        log?.record?.('sse.replay.reset_sent', {
          connection_id: connectionId,
          last_event_id: lastEventId,
          reset_event_id: reset.event_id,
          reset_event_type: reset.type,
        }, { severity: 'warning', correlationId });
      } else {
        for (const event of replay.events) {
          if (!writeEvent(res, event)) return undefined;
          delivered += 1;
        }
        log?.record?.('sse.replay.completed', {
          connection_id: connectionId,
          last_event_id: lastEventId,
          replay_count: replay.events.length,
        }, { correlationId });
      }
    }

    unsubscribe = events.subscribe((event) => {
      if (!writeEvent(res, event)) return;
      delivered += 1;
      log?.record?.('sse.event.delivered', {
        connection_id: connectionId,
        event_id: event.event_id,
        event_type: event.type,
        delivered_count: delivered,
        writable_length: Number(res.writableLength || 0),
        writable_need_drain: Boolean(res.writableNeedDrain),
      }, { correlationId });
    });
    heartbeat = setInterval(() => {
      heartbeats += 1;
      // Comment frames are invisible to browser EventSource. A named keepalive
      // lets clients distinguish a live stream from a half-open socket.
      const keepaliveOk = writeFrame(res,
        `event: workbench.keepalive\ndata: ${JSON.stringify({ ts: Date.now(), heartbeat: heartbeats })}\n\n`);
      const ok = writeFrame(res, ': heartbeat\n\n');
      log?.record?.('sse.heartbeat.sent', {
        connection_id: connectionId,
        heartbeat_count: heartbeats,
        keepalive_ok: keepaliveOk,
        write_ok: ok,
        writable_length: Number(res.writableLength || 0),
        writable_need_drain: Boolean(res.writableNeedDrain),
      }, { severity: ok ? 'info' : 'warning', correlationId });
    }, heartbeatMs);
    heartbeat.unref?.();
    return undefined;
  });

  return router;
}
