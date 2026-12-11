import { Readable } from 'node:stream';
import { FileShareError } from './fileshare_store.js';
import { fileLibraryConnectionBinding } from './fileshare_library_source.js';
import { fileShareMediaType } from '../shared/fileshare_contract.js';

/** Streams an indexed attachment from the instance that actually holds the bytes. */
export function createRemoteSource({ registry, gateway } = {}) {
  const unavailable = (status, message) => new FileShareError('fileshare_source_unavailable',
    message || 'The other instance did not return this file.', status);

  function originOf(record) {
    const origin = (record.origins || [])[0];
    if (!origin || !origin.connection_id || !origin.agent_id || !origin.message_id || !origin.attachment_id) {
      throw unavailable(404, 'This entry has no origin on another instance.');
    }
    return origin;
  }

  // Trims an origin stream that answered a ranged request with the whole file.
  function slice(stream, start, end) {
    return Readable.from((async function* () {
      let offset = 0;
      try {
        for await (const chunk of stream) {
          const from = Math.max(0, start - offset), to = Math.min(chunk.length, end - offset + 1);
          offset += chunk.length;
          if (to > from) yield chunk.subarray(from, to);
          if (offset > end) return;
        }
      } finally { stream.destroy(); }
    })());
  }

  // Resolving the origin proves the row still points at the instance that holds the bytes. A caller that
  // answers from local metadata alone (a 304 for a matching validator) has to run this first: rebinding a
  // connection leaves the indexed metadata, and therefore the ETag, untouched while the bytes move.
  async function locate(record) {
    const origin = originOf(record);
    const connection = registry.get(origin.connection_id);
    if (!connection) throw unavailable(404);
    // The gateway refuses a disabled connection (hashi_connections.request), so proving the origin has to
    // carry that condition too: disabling leaves the binding and the instance intact while the bytes become
    // unreachable, and a caller answering from local metadata alone would keep replying 304.
    if (connection.enabled === false) throw unavailable(503, 'The instance that holds this file is disabled.');
    const binding = fileLibraryConnectionBinding(registry, connection);
    if (origin.binding !== binding) throw unavailable(409, 'The instance that holds this file has changed.');
    // A HashiConnectionRegistry record keeps id, display_name and remote_url only: it has no instance name,
    // so comparing the origin against connection.instance compared it against '' and refused every remote
    // file. Ask the instance itself instead, and use a record-supplied name only as a fallback.
    const expected = await verifiedInstanceOf(connection);
    // The connection binding only proves which configuration row was used: it cannot say which instance
    // answered. Serving bytes without that proof would keep handing out a file after the origin was
    // rebound, so an unverifiable origin is refused with a retryable status instead of being waved through.
    if (!expected) {
      throw new FileShareError('fileshare_source_unverified',
        'The instance that holds this file could not be confirmed yet. Try again shortly.', 503);
    }
    if (String(origin.instance_id || '').toLowerCase() !== String(expected).toLowerCase()) {
      throw unavailable(409, 'The instance that holds this file has changed.');
    }
    return { origin, connection };
  }

  /** The instance id that can vouch for this connection, or null when nothing can. */
  async function verifiedInstanceOf(connection) {
    if (typeof gateway?.verifiedInstanceId === 'function') {
      const verified = await gateway.verifiedInstanceId(connection.id).catch(() => null);
      if (verified) return verified;
    }
    return connection.instance || null;
  }

  async function open(record, { signal, range, download } = {}) {
    const { origin, connection } = await locate(record);
    // A direct download or a ZIP asks the origin for its download bound: the inline one caps
    // inlineable types (HASHI: 25 MiB), so a larger attachment would fail mid-stream.
    const route = '/api/transcript/' + encodeURIComponent(origin.agent_id) + '/attachments/'
      + encodeURIComponent(origin.message_id) + '/' + encodeURIComponent(origin.attachment_id)
      + (download ? '?download=1' : '');
    // Seeking media needs byte ranges: ask the origin for exactly the window we advertise.
    const init = range ? { signal, headers: { range: 'bytes=' + range.start + '-' + range.end } } : { signal };
    const response = await gateway.request(route, init, connection.id);
    if (response.status !== 206 && !response.ok) {
      await response.body?.cancel().catch(() => {});
      throw unavailable(response.status === 404 ? 404 : 502);
    }
    if (!response.body) throw unavailable(502);
    const contentType = response.headers.get('content-type') || fileShareMediaType(record.name);
    // The origin's disposition is part of its policy: a file it forces to download must stay a download.
    const disposition = response.headers.get('content-disposition') || '';
    const upstream = Readable.fromWeb(response.body);
    if (!range) {
      return { stream: upstream, size: Number(response.headers.get('content-length') || record.size || 0), contentType, disposition };
    }
    const size = range.end - range.start + 1;
    // An origin that ignored the range still gets trimmed, so the bytes match Content-Range.
    return { stream: response.status === 206 ? upstream : slice(upstream, range.start, range.end), size, contentType, disposition };
  }

  async function buffer(record, { limit = Infinity, signal } = {}) {
    const { stream, size } = await open(record, { signal });
    if (size > limit) throw new FileShareError('fileshare_content_limit', 'This file is too large to index.', 413);
    const chunks = []; let total = 0;
    for await (const chunk of stream) {
      total += chunk.length;
      if (total > limit) throw new FileShareError('fileshare_content_limit', 'This file is too large to index.', 413);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  return { open, buffer, locate };
}
