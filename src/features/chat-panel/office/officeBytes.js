// Bytes for an office attachment preview. The ceiling is enforced at three
// points: the declared length (refuse before downloading), the bytes as they
// arrive (a chunked reply declares nothing, so the read stops and the body is
// cancelled at the limit), and an abort signal so closing or switching the
// viewer stops the transfer instead of only ignoring its result.
export const ATTACHMENT_OFFICE_MAX_BYTES = 20 * 1024 * 1024;

export class OfficePreviewError extends Error {
  constructor(code) {
    super(code);
    this.name = 'OfficePreviewError';
    this.code = code;
  }
}

function joinChunks(chunks, total) {
  const buffer = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return buffer.buffer;
}

async function readBounded(body, limit) {
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    let step;
    try {
      step = await reader.read();
    } catch {
      throw new OfficePreviewError('office_fetch_failed');
    }
    if (step.done) break;
    const chunk = step.value instanceof Uint8Array ? step.value : new Uint8Array(step.value || 0);
    total += chunk.byteLength;
    if (total > limit) {
      // Stop the download here: buffering the rest would cost the very memory
      // the ceiling exists to protect.
      try {
        await reader.cancel('office_too_large');
      } catch {
        /* cancellation is best effort */
      }
      throw new OfficePreviewError('office_too_large');
    }
    chunks.push(chunk);
  }
  return joinChunks(chunks, total);
}

export async function fetchOfficeBytes(sourceUrl, options = {}) {
  const limit = Number(options.limit) > 0 ? Number(options.limit) : ATTACHMENT_OFFICE_MAX_BYTES;
  const fetchImpl = options.fetchImpl || (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  const signal = options.signal || null;
  if (!fetchImpl) throw new OfficePreviewError('office_fetch_failed');
  let response;
  try {
    response = await fetchImpl(sourceUrl, signal ? { credentials: 'same-origin', signal } : { credentials: 'same-origin' });
  } catch (error) {
    if (error && error.name === 'AbortError') throw new OfficePreviewError('office_aborted');
    throw new OfficePreviewError('office_fetch_failed');
  }
  if (!response || !response.ok) throw new OfficePreviewError('office_fetch_failed');
  const declared = Number(response.headers && typeof response.headers.get === 'function'
    ? response.headers.get('content-length') : NaN);
  if (Number.isFinite(declared) && declared > limit) throw new OfficePreviewError('office_too_large');
  let buffer;
  if (response.body && typeof response.body.getReader === 'function') {
    buffer = await readBounded(response.body, limit);
  } else {
    try {
      buffer = await response.arrayBuffer();
    } catch (error) {
      if (error && error.name === 'AbortError') throw new OfficePreviewError('office_aborted');
      throw new OfficePreviewError('office_fetch_failed');
    }
    if (buffer && buffer.byteLength > limit) throw new OfficePreviewError('office_too_large');
  }
  if (!buffer || !Number.isFinite(buffer.byteLength) || buffer.byteLength === 0) {
    throw new OfficePreviewError('office_fetch_failed');
  }
  return buffer;
}
