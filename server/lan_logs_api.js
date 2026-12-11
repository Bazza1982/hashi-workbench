/**
 * Long-lived, read-only, redacted LAN log API for HASHI Workbench.
 *
 * What this solves: an operator or a diagnostics Agent on another machine in the
 * same LAN has to be able to poll the running Workbench's structured logs to
 * find latent bugs, without walking over to the box, without a sign-in dance and
 * without a switch that closes itself after an hour.
 *
 * Deliberately different from `/api/diag/logs` (`diag_logs.js`):
 *
 *   - `/api/diag/logs` streams *raw* log files and is gated by an operator-held
 *     switch, because raw bytes may contain anything;
 *   - this route is always on (no TTL, no switch, GET/HEAD only) but it never
 *     emits a raw line: every record is parsed, filtered and redacted first.
 *
 * Boundaries kept:
 *   - loopback and RFC1918 clients only; a public or unknown socket is refused;
 *   - a request that arrived through a reverse proxy / portproxy (forwarding
 *     headers present) is refused, because it describes the proxy, not the
 *     client;
 *   - the source whitelist is the fixed pool of `*.jsonl` files in the
 *     observability root. `source` must name one of them exactly: no path
 *     separators, no `..`, no absolute paths, no symlink escapes.
 *
 * Redaction boundary (the whole point of this file):
 *   - replaced with `[REDACTED]`: user message / chat body / prompt text,
 *     tokens, API keys, cookies, authorization headers, passwords, secrets;
 *   - preserved untouched: timestamp, severity, event name, error code, stack
 *     trace, file path and line number, HTTP method/path/status, duration_ms,
 *     request/correlation/trace/session ids, component, pid, process state.
 */

import fs from 'node:fs';
import path from 'node:path';

import express from 'express';

import { classifyClientAddress } from './diag_logs.js';

export const LAN_LOGS_PATH = '/api/diagnostics/lan-logs';
export const DEFAULT_LIMIT = 200;
export const MAX_LIMIT = 1000;
/** How much of the tail of each file a single request may scan. */
export const MAX_SCAN_BYTES = 4 * 1024 * 1024;
export const MAX_SOURCES = 64;
export const REDACTED = '[REDACTED]';

const READ_SCOPES = new Set(['loopback', 'lan']);
const LEVELS = new Set(['all', 'debug', 'info', 'warn', 'warning', 'error']);

/**
 * Keys whose value is a credential. Matched on the normalised key (lowercase,
 * non-alphanumerics removed), either exactly or as a suffix, so `x-api-key`,
 * `X-Api-Key` and `apiKey` all land here.
 */
const SECRET_KEY_WORDS = [
  'apikey',
  'accesstoken',
  'refreshtoken',
  'bottoken',
  'token',
  'sharedtoken',
  'secret',
  'clientsecret',
  'password',
  'passwd',
  'authorization',
  'cookie',
  'setcookie',
  'credential',
  'credentials',
  'privatekey',
  'sessionkey',
  'signature',
  'pairingcode',
];

/**
 * Keys whose value is user-authored content: private messages, chat bodies,
 * prompts, drafts, clipboard and request/response payloads. Exact match only —
 * `error_message`, `message_id` and `body_capture` are diagnostics and must
 * survive, which is why this is not a suffix rule.
 */
const CONTENT_KEYS = new Set([
  'message',
  'messages',
  'msg',
  'text',
  'content',
  'contents',
  'body',
  'requestbody',
  'responsebody',
  'payload',
  'prompt',
  'prompts',
  'draft',
  'drafts',
  'clipboard',
  'transcript',
  'chat',
  'reply',
  'answer',
  'query',
  'completion',
  'userinput',
  'usertext',
  'inputtext',
  'outputtext',
  'rawcontent',
  'rawtext',
  'snippet',
  // An attachment turn carries the user's words in `caption`, and the chat
  // request logs it next to `text`: `debug_content` is `{text, caption,
  // media_type}`. Missing this key leaked the private body of every
  // attachment message while `text` was already covered.
  'caption',
  'captions',
]);

function normalisedKey(value) {
  return String(value ?? '').replace(/[^a-z0-9]/giu, '').toLowerCase();
}

function isSecretKey(key) {
  const normalised = normalisedKey(key);
  if (!normalised) return false;
  return SECRET_KEY_WORDS.some((word) => normalised === word || normalised.endsWith(word));
}

function isContentKey(key) {
  return CONTENT_KEYS.has(normalisedKey(key));
}

/**
 * Scrub credential-shaped substrings out of free text. This catches the cases a
 * key rule cannot: a token pasted into a URL, a key inside an error message.
 */
export function scrubText(value) {
  return String(value)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/giu, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/gu, '[REDACTED_API_KEY]')
    .replace(/\bghp_[A-Za-z0-9]{20,}\b/gu, '[REDACTED_TOKEN]')
    .replace(/\b\d{6,12}:[A-Za-z0-9_-]{24,}\b/gu, '[REDACTED_BOT_TOKEN]')
    .replace(
      /([?&](?:access_token|refresh_token|token|api_key|key|secret|signature)=)[^&#\s]+/giu,
      '$1[REDACTED]',
    );
}

/**
 * Redact one parsed log record. Never mutates the input; always returns a new
 * structure so a caller cannot accidentally reuse the raw object.
 */
export function redactRecord(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'string') return scrubText(value);
  if (typeof value !== 'object') return scrubText(String(value));
  if (depth >= 8) return '[DEPTH_LIMIT]';
  if (Array.isArray(value)) return value.map((item) => redactRecord(item, depth + 1));
  const output = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (isSecretKey(key) || isContentKey(key)) {
      // Keep the key so the record still says *what* was dropped, but never the
      // value. `null`/empty stays honest about "there was nothing here".
      output[key] = child === null || child === undefined || child === '' ? child : REDACTED;
      continue;
    }
    output[key] = redactRecord(child, depth + 1);
  }
  return output;
}

function timestampOf(record) {
  const raw = record?.at ?? record?.ts ?? record?.time ?? record?.timestamp;
  if (raw == null) return null;
  const parsed = typeof raw === 'number' ? raw : Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : null;
}

function severityOf(record) {
  return String(record?.severity ?? record?.level ?? '').trim().toLowerCase();
}

function levelMatches(severity, wanted) {
  if (wanted === 'all') return true;
  if (wanted === 'warn' || wanted === 'warning') {
    return severity === 'warn' || severity === 'warning';
  }
  if (wanted === 'error') {
    return severity === 'error' || severity === 'critical' || severity === 'fatal';
  }
  return severity === wanted;
}

/** Parse `since`: an ISO timestamp, epoch milliseconds, or "last N minutes". */
export function parseSince(value, now = Date.now()) {
  if (value == null || String(value).trim() === '') return null;
  const text = String(value).trim();
  if (/^\d+$/u.test(text)) {
    const number = Number(text);
    // Bare integers are read as "minutes ago"; anything big enough to be an
    // epoch timestamp is read as one, so both habits work.
    if (number > 1_000_000_000_000) return number;
    if (number > 100_000_000) return number * 1000;
    return now - number * 60_000;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export class LanLogsError extends Error {
  constructor(code, statusCode = 400, detail = null) {
    super(code);
    this.code = code;
    this.statusCode = statusCode;
    this.detail = detail;
  }
}

/**
 * The fixed pool of sources: `*.jsonl` files directly inside the observability
 * root. Rotated backups (`foo.jsonl.1`) and log files elsewhere are not part of
 * it, so `source` can never walk out of the directory.
 */
export async function listSources(rootDir, { maxSources = MAX_SOURCES } = {}) {
  let entries;
  try {
    entries = await fs.promises.readdir(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const sources = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!entry.name.toLowerCase().endsWith('.jsonl')) continue;
    const filePath = path.join(rootDir, entry.name);
    let stat;
    try {
      stat = await fs.promises.stat(filePath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    sources.push({
      name: entry.name.slice(0, -'.jsonl'.length),
      file: entry.name,
      path: filePath,
      bytes: stat.size,
      modified_at: new Date(stat.mtimeMs).toISOString(),
    });
    if (sources.length >= maxSources) break;
  }
  sources.sort((left, right) => left.name.localeCompare(right.name));
  return sources;
}

export function resolveSource(sources, requested) {
  const text = String(requested ?? '').trim();
  if (!text) return null;
  // A source is a name, never a path. Refuse separators before any lookup.
  if (/[\\/]/u.test(text) || text.includes('..') || path.isAbsolute(text)) {
    throw new LanLogsError('invalid_source', 400, { source: text.slice(0, 120) });
  }
  const wanted = text.toLowerCase().endsWith('.jsonl') ? text.slice(0, -'.jsonl'.length) : text;
  const match = sources.find((source) => source.name.toLowerCase() === wanted.toLowerCase());
  if (!match) {
    throw new LanLogsError('unknown_source', 400, {
      source: text.slice(0, 120),
      available: sources.map((source) => source.name),
    });
  }
  return match;
}

/**
 * Read the tail of one file and return its complete lines. The first fragment of
 * a windowed read is dropped: it is almost always half a record.
 */
export async function readTailLines(filePath, { maxBytes = MAX_SCAN_BYTES } = {}) {
  const stat = await fs.promises.stat(filePath);
  const size = stat.size;
  const start = Math.max(0, size - maxBytes);
  const length = size - start;
  if (length <= 0) {
    return { lines: [], windowed: start > 0, bytes_read: 0, bytes: size };
  }
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, start);
    const text = buffer.toString('utf8');
    let lines = text.split('\n');
    if (start > 0) lines = lines.slice(1);
    return {
      lines: lines.filter((line) => line.trim() !== ''),
      windowed: start > 0,
      bytes_read: length,
      bytes: size,
    };
  } finally {
    await handle.close();
  }
}

export function parseLimit(value) {
  if (value == null || String(value).trim() === '') return DEFAULT_LIMIT;
  const number = Number(String(value).trim());
  if (!Number.isInteger(number) || number < 1) {
    throw new LanLogsError('invalid_limit', 400);
  }
  return Math.min(number, MAX_LIMIT);
}

export function parseLevel(value) {
  const text = String(value ?? 'all').trim().toLowerCase() || 'all';
  if (!LEVELS.has(text)) throw new LanLogsError('invalid_level', 400);
  return text;
}

/**
 * Query redacted entries.
 *
 * `sources` is the already-resolved whitelist. When `source` is omitted every
 * source is read and the results are merged newest-first, which is what a
 * polling diagnostics Agent actually wants.
 */
export async function queryLanLogs(
  sources,
  {
    source = null,
    level = 'all',
    since = null,
    limit = DEFAULT_LIMIT,
    maxScanBytes = MAX_SCAN_BYTES,
    now = Date.now(),
  } = {},
) {
  const wanted = parseLevel(level);
  const capped = typeof limit === 'number' && Number.isInteger(limit) && limit > 0
    ? Math.min(limit, MAX_LIMIT)
    : parseLimit(limit);
  const sinceMs = parseSince(since, now);
  if (Number.isNaN(sinceMs)) throw new LanLogsError('invalid_since', 400);
  const selected = source
    ? [resolveSource(sources, source)]
    : sources;

  const entries = [];
  let scannedFiles = 0;
  let scannedBytes = 0;
  let malformed = 0;
  let truncated = false;

  for (const item of selected) {
    if (!item) continue;
    let tail;
    try {
      tail = await readTailLines(item.path, { maxBytes: maxScanBytes });
    } catch {
      // A file the server cannot read is skipped, not fatal: another source may
      // still answer, and the response says how much was actually scanned.
      truncated = true;
      continue;
    }
    scannedFiles += 1;
    scannedBytes += tail.bytes_read;
    if (tail.windowed) truncated = true;
    for (const line of tail.lines) {
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        malformed += 1;
        continue;
      }
      if (!record || typeof record !== 'object') {
        malformed += 1;
        continue;
      }
      if (!levelMatches(severityOf(record), wanted)) continue;
      const at = timestampOf(record);
      if (sinceMs != null && at != null && at < sinceMs) continue;
      entries.push({
        at_ms: at,
        source: item.name,
        record: redactRecord(record),
      });
    }
  }

  entries.sort((left, right) => {
    if (left.at_ms == null && right.at_ms == null) return 0;
    if (left.at_ms == null) return 1;
    if (right.at_ms == null) return -1;
    return right.at_ms - left.at_ms;
  });

  const overLimit = entries.length > capped;
  const page = entries.slice(0, capped).map((entry) => ({
    log_source: entry.source,
    ...entry.record,
  }));

  return {
    ok: true,
    generated_at: new Date(now).toISOString(),
    sources: sources.map((item) => ({
      name: item.name,
      file: item.file,
      bytes: item.bytes,
      modified_at: item.modified_at,
    })),
    entries: page,
    truncated: truncated || overLimit,
    scanned: {
      files: scannedFiles,
      bytes: scannedBytes,
      malformed_lines: malformed,
      matched: entries.length,
      limit: capped,
    },
  };
}

/**
 * Decide what this request may do. Identity is geography here, and geography is
 * the socket - never a header, a Host value or a self-declared claim.
 */
export function lanLogsAdmission(request, { clientScope = classifyClientAddress } = {}) {
  const scope = clientScope(request.socket?.remoteAddress);
  const forwardedHeaders = [
    'forwarded',
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-real-ip',
    'cf-connecting-ip',
    'cf-ray',
    'true-client-ip',
  ];
  const proxied = forwardedHeaders.some((name) => {
    const value = typeof request.get === 'function' ? request.get(name) : request.headers?.[name];
    return String(value ?? '').trim() !== '';
  });
  return {
    scope,
    proxied,
    allowed: !proxied && READ_SCOPES.has(scope),
  };
}

/**
 * Mount `GET|HEAD /lan-logs` on an Express router.
 *
 * There is no switch and no TTL by design: the route is always available to the
 * LAN, and what keeps it safe is that it cannot read a raw file and cannot be
 * reached from outside the LAN.
 */
export function createLanLogsRouter({
  rootDir,
  instanceId = '',
  clientScope = classifyClientAddress,
  maxScanBytes = MAX_SCAN_BYTES,
  now = () => Date.now(),
  logger = null,
} = {}) {
  const router = express.Router();

  router.get('/lan-logs', async (request, response) => {
    const admission = lanLogsAdmission(request, { clientScope });
    if (admission.proxied) {
      response.status(403).json({
        ok: false,
        error: 'proxy_not_allowed',
        client_scope: admission.scope,
      });
      return;
    }
    if (!READ_SCOPES.has(admission.scope)) {
      response.status(403).json({
        ok: false,
        error: 'lan_required',
        client_scope: admission.scope,
      });
      return;
    }
    try {
      const sources = await listSources(rootDir);
      const payload = await queryLanLogs(sources, {
        source: request.query.source,
        level: request.query.level,
        since: request.query.since,
        limit: request.query.limit,
        maxScanBytes,
        now: now(),
      });
      response.set('Cache-Control', 'no-store');
      response.json({
        ...payload,
        instance_id: String(instanceId || ''),
        client_scope: admission.scope,
        path: LAN_LOGS_PATH,
      });
    } catch (error) {
      if (error instanceof LanLogsError) {
        response.status(error.statusCode).json({
          ok: false,
          error: error.code,
          ...(error.detail ? { detail: error.detail } : {}),
        });
        return;
      }
      try {
        logger?.record?.('lan_logs.query_failed', {
          exception_type: error?.constructor?.name || 'Error',
          error_code: String(error?.code || 'lan_logs_query_failed').slice(0, 120),
        }, { severity: 'error' });
      } catch {
        // Logging must never turn a readable response into a crash.
      }
      response.status(500).json({
        ok: false,
        error: 'log_read_failed',
        exception_type: error?.constructor?.name || 'Error',
      });
    }
  });

  return router;
}
