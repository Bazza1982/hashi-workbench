// Supervision REST client. The browser only ever talks to its own origin; the
// Workbench proxy binds the request to the HASHI instance the console names.

const BASE = '/api/v1/supervision';

export class SupervisionError extends Error {
  constructor(code, status) {
    super(code);
    this.name = 'SupervisionError';
    this.code = code;
    this.status = status;
  }
}

function instanceQuery(instance) {
  return `instance=${encodeURIComponent(instance || '')}`;
}

async function decode(response) {
  let payload = null;
  try {
    payload = await response.json();
  } catch (error) {
    payload = null;
  }
  if (!response.ok) {
    const code = (payload && typeof payload.error_code === 'string' && payload.error_code)
      || (response.status === 409 ? 'supervision_instance_unknown' : 'supervision_request_failed');
    throw new SupervisionError(code, response.status);
  }
  if (!payload || typeof payload !== 'object') throw new SupervisionError('supervision_response_invalid', response.status);
  return payload;
}

export async function readSupervision(instance, { signal } = {}) {
  const response = await fetch(`${BASE}?${instanceQuery(instance)}`, { signal, headers: { Accept: 'application/json' } });
  return decode(response);
}

export async function writeSupervision(instance, path, body, { signal, method = 'POST' } = {}) {
  const response = await fetch(`${BASE}${path}?${instanceQuery(instance)}`, {
    method,
    signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return decode(response);
}

// One switch write. The console sends the revision it read so HASHI can refuse
// a write built on a stale snapshot instead of silently overwriting a peer.
export function setSupervisionSwitch(instance, name, on, options = {}) {
  return writeSupervision(instance, '/switches', { [name]: on }, options);
}

export default readSupervision;
// Reports: one window of the summary HASHI already keeps. The proxy forwards
// the window untouched, so a refused bound keeps HASHI own wording.
export async function readSupervisionSummary(instance, windowSeconds, { signal } = {}) {
  const window = windowSeconds ? '&window=' + encodeURIComponent(String(windowSeconds)) : '';
  const response = await fetch(BASE + '/summary?' + instanceQuery(instance) + window, {
    signal,
    headers: { Accept: 'application/json' },
  });
  return decode(response);
}
