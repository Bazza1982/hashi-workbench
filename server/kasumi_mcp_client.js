const PROTOCOL_VERSION = '2024-11-05';

export class KasumiMcpError extends Error {
  constructor(message, { code = null, data = null, status = 502 } = {}) {
    super(message);
    this.name = 'KasumiMcpError';
    this.code = code;
    this.data = data;
    this.status = status;
  }
}

export function kasumiRpcEndpoint(baseUrl) {
  const raw = String(baseUrl || '').trim().replace(/\/+$/u, '');
  if (!raw) throw new KasumiMcpError('KASUMI_MCP_API is not configured');
  const parsed = new URL(raw);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new KasumiMcpError('KASUMI_MCP_API must use HTTP or HTTPS');
  }
  if (!parsed.pathname.endsWith('/rpc')) parsed.pathname = `${parsed.pathname}/rpc`.replace(/\/+/gu, '/');
  return parsed.toString().replace(/\/$/u, '');
}

function rpcMessage(payload, status) {
  return payload?.error?.data?.reason
    || payload?.error?.message
    || `Kasumi MCP request failed with status ${status}`;
}

function isSessionFailure(error) {
  return error?.status === 401
    || (error?.code === -32600 && /initialize|session/iu.test(error.message));
}

function parseJsonText(value) {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export class KasumiMcpClient {
  constructor({
    agentId = 'hashi-workbench',
    apiKey = '',
    baseUrl,
    fetchImpl = globalThis.fetch,
    log,
  }) {
    this.endpoint = kasumiRpcEndpoint(baseUrl);
    this.agentId = String(agentId || 'hashi-workbench').slice(0, 160);
    this.apiKey = String(apiKey || '');
    this.fetchImpl = fetchImpl;
    this.log = typeof log === 'function' ? log : () => undefined;
    this.initializing = null;
    this.nextId = 1;
    this.sessionId = null;
  }

  headers({ session = true } = {}) {
    return {
      'Content-Type': 'application/json',
      'X-Kasumi-Agent': this.agentId,
      ...(this.apiKey ? { 'X-Kasumi-Key': this.apiKey } : {}),
      ...(session && this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
    };
  }

  async post(body, { session = true } = {}) {
    const method = body?.method || 'unknown';
    const started = Date.now();
    this.log('kasumi.mcp.request.started', {
      endpoint: this.endpoint,
      method,
      session: Boolean(session && this.sessionId),
    });
    let response;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: this.headers({ session }),
        body: JSON.stringify(body),
      });
    } catch (error) {
      this.log('kasumi.mcp.request.failed', {
        duration_ms: Date.now() - started,
        exception_type: error?.constructor?.name || 'Error',
        method,
      });
      throw new KasumiMcpError(`Kasumi MCP transport failed: ${error?.message || error}`);
    }

    if (method === 'initialize') {
      this.sessionId = response.headers.get('mcp-session-id') || null;
    }
    if (response.status === 202 || response.status === 204) {
      this.log('kasumi.mcp.request.completed', {
        duration_ms: Date.now() - started,
        method,
        status: response.status,
      });
      return null;
    }

    const payload = await response.json().catch(() => null);
    this.log('kasumi.mcp.request.completed', {
      duration_ms: Date.now() - started,
      method,
      status: response.status,
    });
    if (!response.ok || payload?.error) {
      throw new KasumiMcpError(rpcMessage(payload, response.status), {
        code: payload?.error?.code ?? null,
        data: payload?.error?.data ?? null,
        status: response.ok ? 502 : response.status,
      });
    }
    return payload?.result ?? payload;
  }

  async initialize({ force = false } = {}) {
    if (this.sessionId && !force) return this.sessionId;
    if (this.initializing && !force) return this.initializing;
    if (force) this.sessionId = null;
    const operation = (async () => {
      const result = await this.post({
        jsonrpc: '2.0',
        id: this.nextId++,
        method: 'initialize',
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'hashi-workbench', version: '1.0.0' },
        },
      }, { session: false });
      if (!this.sessionId) {
        throw new KasumiMcpError('Kasumi MCP initialize did not return Mcp-Session-Id');
      }
      if (result?.protocolVersion && result.protocolVersion !== PROTOCOL_VERSION) {
        throw new KasumiMcpError(`Kasumi MCP protocol mismatch: ${result.protocolVersion}`);
      }
      await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' });
      return this.sessionId;
    })();
    this.initializing = operation;
    try {
      return await operation;
    } finally {
      if (this.initializing === operation) this.initializing = null;
    }
  }

  async request(method, params = {}, { retrySession = true } = {}) {
    await this.initialize();
    try {
      return await this.post({
        jsonrpc: '2.0',
        id: this.nextId++,
        method,
        params,
      });
    } catch (error) {
      if (!retrySession || !isSessionFailure(error)) throw error;
      this.log('kasumi.mcp.session.reinitializing', { method });
      await this.initialize({ force: true });
      return this.request(method, params, { retrySession: false });
    }
  }

  async readResource(uri) {
    const result = await this.request('resources/read', { uri });
    const content = Array.isArray(result?.contents) ? result.contents[0] : null;
    if (!content) throw new KasumiMcpError('Kasumi MCP resource returned no content');
    const value = typeof content.text === 'string' ? content.text : content.blob ?? null;
    return {
      kasumi_uri: content.uri || uri,
      mime_type: content.mimeType || 'application/json',
      content: typeof value === 'string' ? value : null,
      data: parseJsonText(value),
    };
  }

  async callTool(name, args = {}) {
    const result = await this.request('tools/call', { name, arguments: args });
    const first = Array.isArray(result?.content) ? result.content[0] : null;
    if (first?.type === 'text') return parseJsonText(first.text);
    return result;
  }
}

export function kasumiResourceCandidates(record) {
  const id = encodeURIComponent(String(record?.kasumi_id || '1'));
  if (record?.kasumi_module === 'wordo') {
    return [...new Set([
      `kasumi://wordo/document/${id}/raw`,
      'kasumi://wordo/document/1/raw',
      'kasumi://wordo/document/1/markdown',
    ])];
  }
  return [...new Set([
    `kasumi://nexcel/sheet/${id}/raw`,
    'kasumi://nexcel/sheet/1/raw',
    'kasumi://nexcel/sheet/1/columns',
  ])];
}

export async function readKasumiArtefact(client, record) {
  if (!client) throw new KasumiMcpError('KASUMI_MCP_API is not configured');
  let lastError = null;
  for (const uri of kasumiResourceCandidates(record)) {
    try {
      return await client.readResource(uri);
    } catch (error) {
      lastError = error;
      if (error?.code !== -32000 && error?.status !== 404) throw error;
    }
  }
  throw lastError || new KasumiMcpError('Kasumi MCP resource read failed');
}

export async function callKasumiTool(client, { record, toolName, arguments: toolArgs }) {
  if (!client) throw new KasumiMcpError('KASUMI_MCP_API is not configured');
  try {
    return await client.callTool(toolName, toolArgs || {});
  } catch (error) {
    error.tool = toolName;
    error.kasumi_id = record?.kasumi_id || null;
    error.kasumi_module = record?.kasumi_module || null;
    throw error;
  }
}
