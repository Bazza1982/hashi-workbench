import { DemoError, MAX_RESPONSE_BYTES, upstreamError } from '../../../shared/demo_protocol.js';

export function createDemoClient(fetchImpl = globalThis.fetch.bind(globalThis)) {
  return async (path, { method = 'GET', body, rawBody, csrf, signal } = {}) => {
    const headers = { Accept: 'application/json' };
    if (method !== 'GET') {
      headers['Content-Type'] = rawBody === undefined ? 'application/json' : 'application/octet-stream'; headers['X-Hashi-Demo-Client'] = 'browser-v1';
      if (csrf) headers['X-Hashi-Demo-CSRF'] = csrf;
    }
    try {
      const timeout = AbortSignal.timeout(30000);
      const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const response = await fetchImpl('/api/demo' + path, { method, headers, credentials: 'same-origin',
        cache: 'no-store', redirect: 'error', signal: requestSignal,
        ...(rawBody !== undefined ? { body: rawBody } : body === undefined ? {} : { body: JSON.stringify(body) }) });
      const reader = response.body.getReader(); let size = 0, text = '';
      const decoder = new TextDecoder('utf-8', { fatal: true });
      try {
        while (true) { const { value, done } = await reader.read(); if (done) break;
          size += value.byteLength; if (size > MAX_RESPONSE_BYTES) throw new DemoError('demo_protocol_mismatch');
          text += decoder.decode(value, { stream: true }); }
        text += decoder.decode();
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      const data = JSON.parse(text);
      if (!response.ok || data?.ok !== true) throw upstreamError(data, response.status, response.headers.get('Retry-After'));
      return data;
    } catch (error) {
      if (signal?.aborted) throw error;
      throw error instanceof DemoError ? error : new DemoError('demo_unavailable');
    }
  };
}
