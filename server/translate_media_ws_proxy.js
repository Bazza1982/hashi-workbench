/** Authenticated WebSocket audio media proxy for /api/translate/media.
 * Relays binary PCM16 frames between the browser and HASHI's
 * /workbench/v1/proxy/api/v1/translate/calls/{call_id}/media endpoint.
 */
import WebSocket, { WebSocketServer } from 'ws';
import { buildHashiAuthHeaders } from './hashi_gateway_auth.js';

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const MAX_FRAME_BYTES = 262144;

function writeHttpRejection(socket, status, errorCode) {
  if (socket.destroyed) return;
  const body = JSON.stringify({ ok: false, error_code: errorCode });
  const reason = status === 400 ? 'Bad Request'
    : status === 401 ? 'Unauthorized'
    : status === 403 ? 'Forbidden'
    : status === 404 ? 'Not Found'
    : status === 409 ? 'Conflict'
    : status === 429 ? 'Too Many Requests'
    : status === 503 ? 'Service Unavailable'
    : 'Bad Gateway';
  try {
    socket.write(
      `HTTP/1.1 ${status} ${reason}\r\n`
      + 'Content-Type: application/json; charset=utf-8\r\n'
      + 'Cache-Control: no-store\r\n'
      + `Content-Length: ${Buffer.byteLength(body)}\r\n`
      + 'Connection: close\r\n\r\n'
      + body,
    );
  } catch { /* socket already closed */ }
  try { socket.destroy(); } catch { /* ignore */ }
}

function parseMediaQuery(url) {
  const params = url.searchParams;
  const single = (name) => {
    const all = params.getAll(name);
    if (all.length !== 1) return null;
    return all[0];
  };
  const connectionId = single('connection_id');
  const connectionKey = single('connection_key');
  const callId = single('call_id');
  const instanceId = single('instance_id');
  const instanceGeneration = single('instance_generation');
  const agentId = single('agent_id');
  const sessionId = single('session_id');
  const contextGenRaw = single('context_generation');

  for (const val of [connectionId, callId, instanceId, instanceGeneration, agentId, sessionId]) {
    if (typeof val !== 'string' || !ID.test(val)) return { error: 'live_id_invalid', status: 400 };
  }
  if (typeof connectionKey !== 'string' || !connectionKey || connectionKey.length > 256) {
    return { error: 'live_connection_key_invalid', status: 400 };
  }
  const contextGeneration = Number(contextGenRaw);
  if (!Number.isSafeInteger(contextGeneration) || contextGeneration < 1) {
    return { error: 'live_generation_invalid', status: 400 };
  }
  return {
    connectionId,
    connectionKey,
    callId,
    scopeParams: new URLSearchParams({
      instance_id: instanceId,
      instance_generation: instanceGeneration,
      agent_id: agentId,
      session_id: sessionId,
      context_generation: String(contextGeneration),
    }),
  };
}

export function attachTranslateMediaWsProxy({
  server,
  registry,
  gateway,
  connectionKeyFor,
  featureEnabled = true,
  upstreamResolver = null,
}) {
  if (!server || typeof server.on !== 'function') throw new TypeError('server is required');
  if (typeof connectionKeyFor !== 'function') throw new TypeError('connectionKeyFor is required');

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  const activeSockets = new Set();

  const onUpgrade = (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      return;
    }
    if (url.pathname !== '/api/translate/media') return;

    const enabled = typeof featureEnabled === 'function' ? Boolean(featureEnabled()) : Boolean(featureEnabled);
    if (!enabled) return writeHttpRejection(socket, 503, 'live_not_enabled');

    if (String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') {
      return writeHttpRejection(socket, 403, 'live_provenance_rejected');
    }
    const originHeader = String(req.headers.origin || '').trim();
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const expectedProto = `${String(req.headers['x-forwarded-proto'] || (req.socket?.encrypted ? 'https' : 'http')).split(',')[0].trim().toLowerCase()}:`;
    if (!originHeader || !rawHost || !['http:', 'https:'].includes(expectedProto)) {
      return writeHttpRejection(socket, 403, 'live_provenance_rejected');
    }
    let originUrl;
    let expectedUrl;
    try {
      originUrl = new URL(originHeader);
      expectedUrl = new URL(`${expectedProto}//${rawHost}`);
    } catch {
      return writeHttpRejection(socket, 403, 'live_provenance_rejected');
    }
    if (originUrl.origin !== expectedUrl.origin) {
      return writeHttpRejection(socket, 403, 'live_provenance_rejected');
    }

    const parsed = parseMediaQuery(url);
    if (parsed.error) return writeHttpRejection(socket, parsed.status, parsed.error);

    let connection;
    try {
      connection = registry.get(parsed.connectionId);
    } catch {
      return writeHttpRejection(socket, 404, 'live_connection_not_found');
    }
    if (!connection?.enabled || !connection.remote_url) {
      return writeHttpRejection(socket, 503, 'live_connection_unavailable');
    }
    const expectedKey = connectionKeyFor(connection, gateway.fromInstance);
    if (expectedKey !== parsed.connectionKey) {
      return writeHttpRejection(socket, 409, 'live_connection_changed');
    }

    let upstreamUrl;
    let upstreamHeaders;
    if (typeof upstreamResolver === 'function') {
      const resolved = upstreamResolver({ connection, parsed, gateway });
      if (!resolved?.url) return writeHttpRejection(socket, 503, 'live_media_upstream_unavailable');
      upstreamUrl = resolved.url;
      upstreamHeaders = resolved.headers || {};
    } else {
      const token = registry.sharedToken?.();
      if (!token) return writeHttpRejection(socket, 503, 'hashi_shared_token_missing');
      const targetPath = `/workbench/v1/proxy/api/v1/translate/calls/${encodeURIComponent(parsed.callId)}/media?${parsed.scopeParams.toString()}`;
      const base = new URL(connection.remote_url);
      base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
      upstreamUrl = `${base.origin}${targetPath}`;
      upstreamHeaders = buildHashiAuthHeaders({
        sharedToken: token,
        method: 'GET',
        target: targetPath,
        fromInstance: gateway.fromInstance,
        body: Buffer.alloc(0),
      });
    }

    let settled = false;
    const upstream = new WebSocket(upstreamUrl, {
      headers: upstreamHeaders,
      maxPayload: MAX_FRAME_BYTES,
      handshakeTimeout: 10_000,
    });

    const cleanupBeforeUpgrade = (status, code) => {
      if (settled) return;
      settled = true;
      try { upstream.terminate(); } catch { /* ignore */ }
      writeHttpRejection(socket, status, code);
    };

    socket.once('close', () => {
      if (!settled) {
        settled = true;
        try { upstream.terminate(); } catch { /* ignore */ }
      }
    });

    upstream.once('unexpected-response', (_upReq, upRes) => {
      const rawStatus = Number(upRes?.statusCode) || 502;
      const status = [400, 401, 403, 404, 409, 429, 503].includes(rawStatus) ? rawStatus : 502;
      try { upRes.resume(); } catch { /* ignore */ }
      cleanupBeforeUpgrade(status, 'live_media_upstream_rejected');
    });

    upstream.once('error', () => {
      cleanupBeforeUpgrade(502, 'live_media_upstream_unavailable');
    });

    upstream.once('open', () => {
      if (settled || socket.destroyed) {
        try { upstream.close(); } catch { /* ignore */ }
        return;
      }
      settled = true;
      wss.handleUpgrade(req, socket, head, (clientWs) => {
        activeSockets.add(clientWs);
        activeSockets.add(upstream);

        const closeBoth = (code = 1000) => {
          const safeCode = (Number.isInteger(code) && code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 && code !== 1015) ? code : 1000;
          if (clientWs.readyState === WebSocket.OPEN) {
            try { clientWs.close(safeCode); } catch { /* ignore */ }
          } else if (clientWs.readyState === WebSocket.CONNECTING) {
            try { clientWs.terminate(); } catch { /* ignore */ }
          }
          if (upstream.readyState === WebSocket.OPEN) {
            try { upstream.close(safeCode); } catch { /* ignore */ }
          } else if (upstream.readyState === WebSocket.CONNECTING) {
            try { upstream.terminate(); } catch { /* ignore */ }
          }
        };

        clientWs.on('message', (data, isBinary) => {
          if (upstream.readyState === WebSocket.OPEN) {
            try { upstream.send(data, { binary: isBinary }); } catch { closeBoth(1011); }
          }
        });
        upstream.on('message', (data, isBinary) => {
          if (clientWs.readyState === WebSocket.OPEN) {
            try { clientWs.send(data, { binary: isBinary }); } catch { closeBoth(1011); }
          }
        });

        clientWs.on('close', (code) => {
          activeSockets.delete(clientWs);
          closeBoth(code);
        });
        upstream.on('close', (code) => {
          activeSockets.delete(upstream);
          closeBoth(code);
        });
        clientWs.on('error', () => closeBoth(1011));
        upstream.on('error', () => closeBoth(1011));
      });
    });
  };

  server.on('upgrade', onUpgrade);

  return {
    close() {
      server.off('upgrade', onUpgrade);
      for (const ws of activeSockets) {
        try { ws.terminate(); } catch { /* ignore */ }
      }
      activeSockets.clear();
      try { wss.close(); } catch { /* ignore */ }
    },
  };
}
