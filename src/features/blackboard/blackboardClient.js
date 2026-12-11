// Workbench-side client for the Blackboard REST surface. The Workbench server
// proxies these paths to the active HASHI connection, so the browser only ever
// talks to its own origin (no new port, no new auth scheme).

const DEFAULT_TIMEOUT_MS = 15000;

// Every call names the HASHI instance the board was opened on. The Workbench
// server resolves that instance to its own connection, so a later connection
// switch can never redirect a read, a state report or a sentence.
function withInstance(url, instance) {
  const name = typeof instance === 'string' ? instance.trim() : '';
  if (!name) return url;
  const separator = url.includes('?') ? '&' : '?';
  return url + separator + 'instance=' + encodeURIComponent(name);
}

export class BlackboardError extends Error {
  constructor(code, message, { status = 0, detail = null } = {}) {
    super(message || code);
    this.name = 'BlackboardError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

function withTimeout(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (init && init.signal) {
    if (init.signal.aborted) controller.abort();
    else init.signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  return fetchImpl(url, { ...init, signal: controller.signal })
    .finally(() => clearTimeout(timer));
}

async function readJson(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function createBlackboardClient({
  fetchImpl = (...args) => globalThis.fetch(...args),
  basePath = '/api/v1/blackboards',
  manifestUrl = '/blackboard/libs/manifest.json',
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const call = async (url, init = {}) => {
    let response;
    try {
      response = await withTimeout(fetchImpl, url, init, timeoutMs);
    } catch (error) {
      if (error && error.name === 'AbortError') {
        throw new BlackboardError('blackboard_timeout', 'The Blackboard backend did not answer in time.');
      }
      throw new BlackboardError('blackboard_unreachable', 'The Workbench server is unreachable.');
    }
    const body = await readJson(response);
    if (!response.ok) {
      const code = (body && (body.error_code || body.code)) || `blackboard_http_${response.status}`;
      throw new BlackboardError(String(code), (body && body.message) || `Blackboard request failed (${response.status}).`, {
        status: response.status,
        detail: body,
      });
    }
    return body;
  };

  return {
    async remove(blackboardId, { instance = '' } = {}) {
      const id = String(blackboardId || '').trim();
      if (!id) throw new BlackboardError('blackboard_invalid_id', 'A Blackboard id is required.');
      const query = new URLSearchParams();
      if (instance) query.set('instance', instance);
      const suffix = query.toString() ? `?${query.toString()}` : '';
      return call(`${basePath}/${encodeURIComponent(id)}${suffix}`, { method: 'DELETE', headers: { Accept: 'application/json' } });
    },

    async list({ agent = '', sessionId = '', instance = '' } = {}) {
      const query = new URLSearchParams();
      if (agent) query.set('agent', agent);
      if (sessionId) query.set('session_id', sessionId);
      // A sweep names the instance it was confirmed on; the proxy re-resolves
      // the active connection per request, so the name is what keeps it honest.
      if (instance) query.set('instance', instance);
      const suffix = query.toString() ? `?${query.toString()}` : '';
      const body = await call(`${basePath}${suffix}`, { method: 'GET', headers: { Accept: 'application/json' } });
      const list = body && Array.isArray(body.blackboards) ? body.blackboards : [];
      return list
        .filter((entry) => entry && typeof entry === 'object' && entry.blackboard_id)
        .map((entry) => ({
          blackboardId: String(entry.blackboard_id),
          title: String(entry.title || ''),
          updatedAt: String(entry.updated_at || ''),
          agent: String(entry.agent || ''),
          instance: String(entry.instance || ''),
        }));
    },

    async read(blackboardId, { instance = '' } = {}) {
      if (!blackboardId) throw new BlackboardError('blackboard_missing_id', 'No Blackboard id was given.');
      const body = await call(withInstance(`${basePath}/${encodeURIComponent(blackboardId)}`, instance), {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const doc = body && (body.blackboard || body);
      if (!doc || typeof doc !== 'object' || !doc.blackboard_id) {
        throw new BlackboardError('blackboard_invalid', 'The Blackboard document is malformed.');
      }
      return {
        blackboardId: String(doc.blackboard_id),
        instance: String(doc.instance || ''),
        agent: String(doc.agent || ''),
        sessionId: String(doc.session_id || ''),
        title: String(doc.title || ''),
        version: Number(doc.version) || 0,
        html: typeof doc.html === 'string' ? doc.html : '',
        libraries: Array.isArray(doc.libraries) ? doc.libraries.map(String) : [],
        narration: doc.narration && typeof doc.narration === 'object' ? doc.narration : null,
        state: doc.state && typeof doc.state === 'object' ? doc.state : {},
        updatedAt: String(doc.updated_at || ''),
      };
    },

    async postState(blackboardId, snapshot, { instance = '' } = {}) {
      if (!blackboardId) return null;
      const report = snapshot && typeof snapshot === 'object'
        && (snapshot.state !== undefined || snapshot.events !== undefined);
      const body = report
        ? { state: snapshot.state === undefined ? null : snapshot.state, events: Array.isArray(snapshot.events) ? snapshot.events.slice(0, 20) : [] }
        : { state: snapshot, events: [] };
      return call(withInstance(`${basePath}/${encodeURIComponent(blackboardId)}/state`, instance), {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, instance }),
      });
    },

    /** Synthesised speech for one narration segment; a degraded answer is fine. */
    async synthesize(blackboardId, { text, language = '', voice = '', instance = '' } = {}) {
      const body = await call(`${withInstance(`${basePath}/${encodeURIComponent(blackboardId)}/tts`, instance)}`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, language, voice, instance }),
      }).catch((error) => {
        if (error instanceof BlackboardError) {
          throw new BlackboardError('tts_unavailable', error.message, { status: error.status });
        }
        throw error;
      });
      const payload = body || {};
      const audioUrl = typeof payload.audio_url === 'string' ? payload.audio_url : '';
      const audioBase64 = typeof payload.audio_base64 === 'string' ? payload.audio_base64 : '';
      if (!audioUrl && !audioBase64) {
        return { ok: false, degraded: true, reason: String(payload.reason || 'tts_unavailable') };
      }
      // HASHI answers with a URL relative to its own origin. The page plays it
      // from the Workbench origin, so it has to name the instance as well or the
      // proxy cannot tell which connection the audio belongs to.
      const playableUrl = audioUrl && /^https?:/iu.test(audioUrl)
        ? audioUrl
        : (audioUrl ? withInstance(audioUrl, instance) : '');
      return {
        ok: true,
        url: playableUrl || `data:${String(payload.mime || 'audio/mpeg')};base64,${audioBase64}`,
        durationMs: Number(payload.duration_ms) || 0,
        voice: String(payload.voice || voice || ''),
      };
    },

    /** Library manifest lives in the static directory, not in the bundle. */
    async libraries() {
      const response = await withTimeout(fetchImpl, manifestUrl, { headers: { Accept: 'application/json' } }, timeoutMs)
        .catch(() => null);
      if (!response || !response.ok) return { libraries: [] };
      const body = await readJson(response);
      return body && Array.isArray(body.libraries) ? body : { libraries: [] };
    },

    /**
     * Hand HASHI a picture the board took of itself. A board that cannot be
     * captured sends `screenshot: null` with the reason, so `observe()` can say
     * "no picture" honestly instead of returning a blank one.
     */
    async postScreenshot(blackboardId, { requestId = '', screenshot = null, reason = '', instance = '' } = {}) {
      const url = withInstance(
        `${basePath}/${encodeURIComponent(blackboardId)}/screenshot`,
        instance,
      );
      const body = await call(url, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ request_id: requestId, screenshot, reason }),
      });
      return body && typeof body === 'object' ? body : { ok: false, error_code: 'blackboard_empty_response' };
    },

    /**
     * Ask for one picture of a board that is open right now. The request waits
     * until the page showing that board claims it; a caller that gets
     * `board_not_open` knows the board was closed rather than losing the ask.
     */
    async requestCapture(blackboardId, { instance = '' } = {}) {
      const url = withInstance(`${basePath}/${encodeURIComponent(blackboardId)}/capture-requests`, instance);
      const body = await call(url, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ instance }),
      });
      return body && typeof body === 'object' ? body : { ok: false, error_code: 'blackboard_empty_response' };
    },

    /** The mounted page asks what it should capture next; '' means nothing. */
    async claimCaptureRequest(blackboardId, { instance = '' } = {}) {
      const url = withInstance(`${basePath}/${encodeURIComponent(blackboardId)}/capture-requests`, instance);
      const body = await call(url, { method: 'GET', headers: { Accept: 'application/json' } });
      return body && typeof body === 'object' ? body : { ok: false, request_id: '' };
    },

    /** Read a pending capture request back, waiting for the board to answer. */
    async readCaptureRequest(blackboardId, requestId, { instance = '', wait = true } = {}) {
      const query = new URLSearchParams({ instance });
      if (wait) query.set('wait', '1');
      const url = `${basePath}/${encodeURIComponent(blackboardId)}/capture-requests/${encodeURIComponent(requestId)}?${query.toString()}`;
      const body = await call(url, { method: 'GET', headers: { Accept: 'application/json' } });
      return body && typeof body === 'object' ? body : { ok: false, status: 'unknown' };
    },
    async librarySource(url) {
      const response = await withTimeout(fetchImpl, url, { headers: { Accept: 'text/javascript' } }, timeoutMs)
        .catch(() => null);
      if (!response || !response.ok) return null;
      return response.text();
    },
  };
}
