import { DemoError, MAX_RESPONSE_BYTES, projectConfig, projectResponse, upstreamError } from '../../shared/demo_protocol.js';

/** Fixed-origin, fixed-route client. Never consumes normal Workbench configuration. */
export class HashiDemoClient {
  constructor(config, { fetchImpl = globalThis.fetch } = {}) {
    this.config = config; this.fetch = fetchImpl; this.cached = null; this.checking = null;
  }
  async raw(route, { visitor, csrf, body, rawBody, signal } = {}) {
    const headers = { Accept: 'application/json', 'X-Hashi-Demo-Service-Token': this.config.token };
    if (visitor) headers['X-Hashi-Demo-Visitor'] = visitor;
    if (csrf) headers['X-Hashi-Demo-CSRF'] = csrf;
    if (rawBody !== undefined) headers['Content-Type'] = 'application/octet-stream';
    else if (body !== undefined) headers['Content-Type'] = 'application/json';
    let response;
    try {
      const timeout = AbortSignal.timeout(this.config.upstreamTimeoutMs);
      response = await this.fetch(this.config.apiOrigin + route.path, {
        method: route.method, headers, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        ...(rawBody !== undefined ? { body: rawBody } : body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!/^application\/json(?:;|$)/i.test(response.headers.get('content-type') || '')) throw new DemoError();
      if (Number(response.headers.get('content-length') || 0) > MAX_RESPONSE_BYTES) {
        await response.body?.cancel(); throw new DemoError('demo_protocol_mismatch');
      }
      const chunks = []; let size = 0;
      for await (const chunk of response.body || []) {
        size += chunk.byteLength;
        if (size > MAX_RESPONSE_BYTES) throw new DemoError('demo_protocol_mismatch');
        chunks.push(chunk);
      }
      const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
      if (!response.ok || data?.ok !== true) throw upstreamError(data, response.status, response.headers.get('retry-after'));
      return { status: response.status, data };
    } catch (error) {
      if (error instanceof DemoError) throw error;
      // Request URLs, headers, provider text and exception stacks never escape this boundary.
      throw new DemoError('demo_unavailable');
    }
  }
  async capabilities() {
    if (this.cached && this.cached.until > Date.now()) return this.cached.value;
    if (!this.checking) this.checking = this.raw({ name: 'config', path: '/api/demo/config', method: 'GET' })
      .then(({ data }) => { const value = projectConfig(data); this.cached = { value, until: Date.now() + 5000 }; return value; })
      .finally(() => { this.checking = null; });
    return this.checking;
  }
  async request(route, options) {
    const capabilities = await this.capabilities();
    if (route.name === 'config') return { status: 200, data: capabilities };
    const result = await this.raw(route, options);
    const statuses = { bootstrap: [200, 201], me: [200], sessions: [200], createSession: [200, 201],
      snapshot: [200], events: [200], stageAttachment: [201], uploadAttachment: [200],
      commitAttachment: [200], run: [202], cancel: [200], end: [202] };
    if (!statuses[route.name]?.includes(result.status)) throw new DemoError('demo_protocol_mismatch');
    const data = projectResponse(route.name, result.data, { textDeltas: capabilities.capabilities.text_deltas });
    if (route.sessionId && data.session_id !== route.sessionId) throw new DemoError('demo_protocol_mismatch');
    if (route.runId && data.run_id !== route.runId) throw new DemoError('demo_protocol_mismatch');
    if (route.attachmentId && data.attachment.attachment_id !== route.attachmentId) throw new DemoError('demo_protocol_mismatch');
    return { status: result.status, data,
      visitorToken: route.name === 'bootstrap' ? result.data.visitor_token : undefined };
  }
}
