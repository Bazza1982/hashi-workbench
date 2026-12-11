function responseError(code, message) {
  return Object.assign(new Error(message), { code, status: 502 });
}

// Bounds decoded bytes, not just the declared (possibly compressed) wire size.
// Cancellation of a cloned/tee'd body must not wait for its other consumer.
export async function readBoundedResponse(response, { maxBytes, timeoutMs = 30_000 } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new TypeError('maxBytes must be a non-negative integer');
  const tooLarge = () => responseError('upstream_body_too_large', 'Upstream response exceeds size limit');
  if (Number(response.headers.get('content-length')) > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(responseError('upstream_body_timeout', 'Upstream response body timed out')), timeoutMs);
  });
  try {
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await Promise.race([reader.read(), deadline]);
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > maxBytes) throw tooLarge();
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}
