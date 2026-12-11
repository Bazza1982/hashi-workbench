/**
 * Default-off, read-only diagnostics log switch for HASHI Workbench.
 *
 * The problem this solves: when something goes wrong on another machine, an
 * operator or a diagnostics Agent must be able to read *all* Workbench logs
 * over the LAN without walking over to the box, pairing a device, or handing
 * out credentials. The only boundary is an explicit switch:
 *
 *   - closed on every server start;
 *   - the Workbench page flips it, from whichever entry served that page (this
 *     machine, the LAN address, the tunnel). Page provenance is the CSRF rule
 *     the rest of `/api` already uses, and that is all this asks for;
 *   - a caller that is not a Workbench page (a bare LAN client, a cross-site
 *     page, a non-browser tool) cannot flip it;
 *   - while it is open, the same page lists and reads the log files in full,
 *     read-only; a plain tab opened on the log address counts as the same page;
 *   - it closes itself after a TTL (60 minutes by default).
 *
 * Safety bottom line:
 *   - GET/HEAD only; nothing here writes, rotates or deletes;
 *   - every request path is resolved against a fixed whitelist of log roots
 *     and must stay inside the resolved root, so `..`, absolute paths and
 *     symlink/junction escapes are refused before a file is opened.
 */

import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import express from 'express';

import { isLocalWorkbenchRequest, isSameSiteRequest } from './local_workbench_request.js';
import {
  OPERATOR_LOGIN_METHOD,
  clearedOperatorSessionCookie,
  operatorSessionCookie,
  requestIsSecure,
} from './operator_session.js';


/** TTL used when the caller does not pass one. */
export const DEFAULT_TTL_SECONDS = 60 * 60;
export const MIN_TTL_SECONDS = 30;
export const MAX_TTL_SECONDS = 24 * 60 * 60;
export const CHUNK_SIZE = 64 * 1024;
export const MAX_LISTED_FILES = 5000;

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Self-update log files. `activity.jsonl` matches ACTIVITY_LOG_FILENAME in
// server/self_update_activity_log.js; kept as a literal so the diagnostics gate
// stays import-light and cannot drag the update machinery into a test.
const SELF_UPDATE_LOG_FILE = 'log.txt';
const SELF_UPDATE_ACTIVITY_LOG = 'activity.jsonl';
const RFC1918 = [
  [10, 0, 0, 0, 8],
  [172, 16, 0, 0, 12],
  [192, 168, 0, 0, 16],
];

function ipv4Octets(text) {
  if (net.isIPv4(text) !== true) return null;
  const parts = text.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return parts;
}

function inIpv4Range(octets, [a, b, c, d, bits]) {
  const address = ((octets[0] << 24) >>> 0) + (octets[1] << 16) + (octets[2] << 8) + octets[3];
  const base = ((a << 24) >>> 0) + (b << 16) + (c << 8) + d;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((address & mask) >>> 0) === ((base & mask) >>> 0);
}

/**
 * Classify a socket address as `loopback`, `lan`, `public` or `unknown`.
 * This only says where a request came from. It never grants a read: identity
 * does, and a loopback socket is what a portproxy relay produces. `unknown` is
 * refused outright.
 */
export function classifyClientAddress(value) {
  let text = String(value ?? '').trim().toLowerCase();
  if (!text) return 'unknown';
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1);
  if (text.startsWith('::ffff:')) text = text.slice(7);
  const zone = text.indexOf('%');
  if (zone >= 0) text = text.slice(0, zone);

  const octets = ipv4Octets(text);
  if (octets) {
    if (octets[0] === 127) return 'loopback';
    if (RFC1918.some((range) => inIpv4Range(octets, range))) return 'lan';
    return 'public';
  }
  if (net.isIPv6(text) === true) {
    if (text === '::1' || text === '0:0:0:0:0:0:0:1') return 'loopback';
    return 'public';
  }
  return 'unknown';
}

function normaliseRelativePath(value) {
  const raw = String(value ?? '');
  if (!raw.trim()) throw new DiagLogError('empty_path', 400);
  if (raw.includes('\0')) throw new DiagLogError('invalid_path', 400);
  const text = raw.replace(/\\/g, '/').trim();
  if (text.startsWith('/') || /^[a-zA-Z]:/.test(text)) {
    throw new DiagLogError('absolute_path', 400);
  }
  const parts = [];
  for (const part of text.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') throw new DiagLogError('parent_traversal', 400);
    parts.push(part);
  }
  if (!parts.length) throw new DiagLogError('empty_path', 400);
  return parts.join('/');
}

export class DiagLogError extends Error {
  constructor(reason, statusCode = 400) {
    super(reason);
    this.reason = reason;
    this.statusCode = statusCode;
  }
}

function isWithin(target, root) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * The directories this gate is allowed to serve.
 *
 * `observability` holds the JSONL streams written by debug_log.cjs, `process`
 * holds the launcher's stdout/stderr/bootstrap captures, and `supervisor`
 * exposes only the top-level `*.log` files next to them.
 */
export function defaultLogRoots({ env = process.env, repoRoot = REPO_ROOT } = {}) {
  const stateDir = env.HASHI_WORKBENCH_STATE_DIR
    ? path.resolve(env.HASHI_WORKBENCH_STATE_DIR)
    : path.join(repoRoot, 'state');
  const observabilityDir = env.HASHI_WORKBENCH_OBSERVABILITY_DIR
    ? path.resolve(env.HASHI_WORKBENCH_OBSERVABILITY_DIR)
    : path.join(stateDir, 'logs');
  const runtimeRoot = path.dirname(stateDir);
  const roots = [
    { label: 'observability', dir: observabilityDir, recursive: true, extensions: null },
    { label: 'process', dir: path.join(runtimeRoot, 'logs'), recursive: false, extensions: ['.log'] },
    { label: 'supervisor', dir: runtimeRoot, recursive: false, extensions: ['.log'] },
    // Self-update writes `log.txt` (deep operator trail) and `activity.jsonl`
    // in the same directory as config.json, lock files, progress state and the
    // git-askpass helper. Only the two log files are exposed, by name.
    {
      label: 'self-update',
      dir: path.join(stateDir, 'self-update'),
      recursive: false,
      extensions: null,
      allowNames: [SELF_UPDATE_LOG_FILE, SELF_UPDATE_ACTIVITY_LOG],
    },
  ];
  const seen = new Set();
  return roots.filter((root) => {
    const key = root.dir.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * In-memory switch. Intentionally not persisted: a restart always comes back
 * closed, which is the safe failure mode for an unauthenticated read path.
 */
export function createDiagLogsGate({
  roots = [],
  instanceId = '',
  defaultTtlSeconds = DEFAULT_TTL_SECONDS,
  now = () => Date.now(),
} = {}) {
  let enabled = false;
  let openedAt = null;
  let expiresAt = null;
  let ttlSeconds = null;
  let lastCloseReason = null;
  // Bumped on every open and every close, so a stream remembers the window it
  // was granted under: closing and re-opening cannot revive an old download.
  let generation = 0;

  const expire = () => {
    if (!enabled || expiresAt == null) return;
    if (now() >= expiresAt) {
      enabled = false;
      openedAt = null;
      expiresAt = null;
      ttlSeconds = null;
      lastCloseReason = 'ttl_expired';
      generation += 1;
    }
  };

  const status = () => {
    expire();
    return {
      enabled,
      instance_id: String(instanceId || ''),
      roots: roots.map((root) => ({ label: root.label, dir: root.dir })),
      opened_at: openedAt,
      expires_at: expiresAt,
      ttl_seconds: ttlSeconds,
      remaining_seconds: enabled && expiresAt != null ? Math.max(0, Math.round((expiresAt - now()) / 1000)) : null,
      default_ttl_seconds: defaultTtlSeconds,
      last_close_reason: lastCloseReason,
    };
  };

  return {
    roots,
    status,
    isOpen: () => {
      expire();
      return enabled;
    },
    /** Token identifying the window a download is starting under. */
    activeToken: () => {
      expire();
      return enabled ? generation : 0;
    },
    /** True only while the same uninterrupted window is still open. */
    tokenIsAlive: (token) => {
      expire();
      return Boolean(token) && enabled && generation === token;
    },
    open(requestedTtlSeconds = null) {
      const requested = requestedTtlSeconds == null ? defaultTtlSeconds : Number(requestedTtlSeconds);
      const ttl = Math.max(MIN_TTL_SECONDS, Math.min(MAX_TTL_SECONDS, Math.trunc(requested) || defaultTtlSeconds));
      const startedAt = now();
      enabled = true;
      openedAt = startedAt;
      expiresAt = startedAt + ttl * 1000;
      ttlSeconds = ttl;
      lastCloseReason = null;
      generation += 1;
      return status();
    },
    close(reason = 'manual') {
      const wasOpen = enabled;
      enabled = false;
      openedAt = null;
      expiresAt = null;
      ttlSeconds = null;
      generation += 1;
      if (wasOpen || lastCloseReason == null) lastCloseReason = reason;
      return status();
    },
  };
}

async function realPathOrNull(target) {
  try {
    return await fs.realpath(target);
  } catch {
    return null;
  }
}

async function listRootFiles(root) {
  const resolved = await realPathOrNull(root.dir);
  if (!resolved) return [];
  const files = [];
  const visit = async (dir) => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (root.recursive) await visit(absolute);
        continue;
      }
      if (!entry.isFile()) continue;
      if (root.extensions && !root.extensions.some((suffix) => entry.name.toLowerCase().endsWith(suffix))) {
        continue;
      }
      if (root.allowNames && !root.allowNames.includes(entry.name)) {
        continue;
      }
      let stat;
      try {
        stat = await fs.stat(absolute);
      } catch {
        continue;
      }
      files.push({
        root: root.label,
        path: path.relative(resolved, absolute).replace(/\\/g, '/'),
        size: stat.size,
        mtime: stat.mtimeMs / 1000,
      });
    }
  };
  await visit(resolved);
  return files;
}

/** List every log file this gate is allowed to serve. */
export async function listLogFiles(gate, { maxFiles = MAX_LISTED_FILES } = {}) {
  const files = [];
  let truncated = false;
  for (const root of gate.roots) {
    for (const file of await listRootFiles(root)) {
      if (files.length >= maxFiles) {
        truncated = true;
        break;
      }
      files.push(file);
    }
    if (truncated) break;
  }
  return {
    file_count: files.length,
    total_bytes: files.reduce((total, file) => total + file.size, 0),
    truncated,
    max_files: maxFiles,
    files,
  };
}

/**
 * Resolve `<root label>/<relative path>` (or a bare relative path when it is
 * unambiguous) to an absolute file inside one of the declared roots.
 */
export async function resolveLogRequest(gate, requestPath) {
  const relative = normaliseRelativePath(requestPath);
  const segments = relative.split('/');
  const labelled = gate.roots.find((root) => root.label === segments[0]);
  const candidates = labelled
    ? [{ root: labelled, relative: segments.slice(1).join('/') }]
    : gate.roots.map((root) => ({ root, relative }));

  const matches = [];
  for (const candidate of candidates) {
    if (!candidate.relative) continue;
    const resolvedRoot = await realPathOrNull(candidate.root.dir);
    if (!resolvedRoot) continue;
    const direct = path.resolve(resolvedRoot, candidate.relative.split('/').join(path.sep));
    const resolved = await realPathOrNull(direct);
    if (!resolved) continue;
    if (!isWithin(resolved, resolvedRoot)) continue;
    let stat;
    try {
      stat = await fs.stat(resolved);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    if (candidate.root.extensions
      && !candidate.root.extensions.some((suffix) => resolved.toLowerCase().endsWith(suffix))) {
      continue;
    }
    if (candidate.root.allowNames && !candidate.root.allowNames.includes(path.basename(resolved))) {
      continue;
    }
    matches.push({
      root: candidate.root.label,
      label: relative,
      absolute: resolved,
      size: stat.size,
      mtime: stat.mtimeMs / 1000,
    });
  }
  if (matches.length > 1) throw new DiagLogError('ambiguous_path', 409);
  if (!matches.length) throw new DiagLogError('not_found', 404);
  return matches[0];
}

function parseNonNegativeInteger(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) throw new DiagLogError('invalid_integer', 400);
  return number;
}

export function computeStartOffset(size, { offset = null, tail = null } = {}) {
  if (offset != null && tail != null) throw new DiagLogError('conflicting_range', 400);
  if (offset != null) return Math.min(offset, size);
  if (tail != null) {
    if (tail <= 0) throw new DiagLogError('invalid_tail', 400);
    return Math.max(0, size - tail);
  }
  return 0;
}

/**
 * Yield the requested slice incrementally so a multi-gigabyte log never lands
 * in memory. `lines` counts complete lines from the start of the slice.
 */
export async function* readLogChunks(
  absolutePath,
  { start = 0, end = null, lines = null, maxBytes = null, chunkSize = CHUNK_SIZE, shouldContinue = null } = {},
) {
  if (lines != null && lines <= 0) throw new DiagLogError('invalid_lines', 400);
  if (maxBytes != null && maxBytes <= 0) throw new DiagLogError('invalid_max_bytes', 400);
  let remaining = maxBytes;
  let seenLines = 0;
  let revoked = false;
  const begin = Math.max(0, start);
  // A response that declared Content-Length must stop there. Reading to EOF
  // instead let a log that grew mid-transfer push extra bytes past the declared
  // length (10 bytes declared, 22 delivered).
  const stop = end == null ? null : Math.trunc(end);
  if (stop != null && stop < begin) return;
  const stream = createReadStream(absolutePath, {
    start: begin,
    ...(stop == null ? {} : { end: stop }),
    highWaterMark: chunkSize,
  });
  try {
    for await (const chunk of stream) {
      // Re-checked per chunk so closing the switch (or letting the TTL expire)
      // aborts a download that is already in progress.
      if (shouldContinue && !shouldContinue()) {
        revoked = true;
        break;
      }
      let piece = chunk;
      if (remaining != null) {
        if (remaining <= 0) return;
        if (piece.length > remaining) piece = piece.subarray(0, remaining);
        remaining -= piece.length;
      }
      if (lines != null) {
        let cut = -1;
        for (let index = 0; index < piece.length; index += 1) {
          if (piece[index] === 0x0a) {
            seenLines += 1;
            if (seenLines >= lines) {
              cut = index + 1;
              break;
            }
          }
        }
        if (cut >= 0) {
          yield piece.subarray(0, cut);
          return;
        }
      }
      yield piece;
      if (remaining === 0) return;
    }
  } finally {
    stream.destroy();
  }
  if (revoked) throw new DiagLogError('gate_closed', 403);
}

/** Read a slice into memory. Convenience for tests and small files. */
export async function readLogSlice(absolutePath, options = {}) {
  const stat = await fs.stat(absolutePath);
  const start = computeStartOffset(stat.size, options);
  const chunks = [];
  for await (const chunk of readLogChunks(absolutePath, { ...options, start })) chunks.push(chunk);
  return { start, body: Buffer.concat(chunks) };
}

/**
 * Parse a read request and resolve the file, so every way of reading a log
 * obeys the same ranges and limits: the published listener (where a verified
 * operator reads) and the loopback control listener (where this machine reads
 * without signing in) share this. Throws `DiagLogError` with the status the
 * caller should be given.
 */
export async function openLogForRead(gate, requestedPath, query = {}) {
  const offset = parseNonNegativeInteger(query.offset);
  const tail = parseNonNegativeInteger(query.tail);
  const lines = parseNonNegativeInteger(query.lines);
  const maxBytes = parseNonNegativeInteger(query.max_bytes);
  if (query.tail != null && Number(query.tail) === 0) {
    throw new DiagLogError('invalid_tail', 400);
  }
  if (lines === 0) throw new DiagLogError('invalid_lines', 400);
  if (maxBytes === 0) throw new DiagLogError('invalid_max_bytes', 400);

  const resolved = await resolveLogRequest(gate, requestedPath);
  const start = computeStartOffset(resolved.size, { offset, tail });
  const available = resolved.size - start;
  const length = maxBytes != null ? Math.min(maxBytes, available) : available;
  const state = gate.status();
  return {
    resolved,
    start,
    length,
    lines,
    maxBytes,
    headers: {
      'Cache-Control': 'no-store',
      'X-Diag-Log-Root': resolved.root,
      'X-Diag-Log-Path': resolved.label,
      'X-Diag-Log-Size': String(resolved.size),
      'X-Diag-Log-Start': String(start),
      'X-Diag-Log-Instance': state.instance_id,
      'X-Diag-Gate-Expires-At': String(state.expires_at ?? 0),
    },
  };
}

// Addresses the gate talks to at all. Being in this set grants nothing: it only
// says the caller is on this machine or the local network rather than the open
// internet. What a caller may *do* is decided by identity below.
const SCOPE_ALLOWED = new Set(['loopback', 'lan']);

// Any of these means the request was relayed by the reverse proxy, so the
// socket address describes the proxy (usually 127.0.0.1) rather than the real
// caller. Such a request must never inherit the proxy host's local rights.
const FORWARDED_HEADERS = [
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
];

function headerValue(request, name) {
  if (typeof request.get === 'function') return request.get(name);
  return request.headers?.[name];
}

export function isProxiedRequest(request) {
  return FORWARDED_HEADERS.some((name) => String(headerValue(request, name) ?? '').trim() !== '');
}

/**
 * The LAN sign-in is a direct HTTPS caller: its socket identifies the client
 * for throttling, and a relayed address or forwarding header cannot do so.
 *
 * This is the identity door the group settings reuse. The diagnostics switch
 * itself does not ask for it any more (it only reads logs); the machine-wide
 * writes do, and this is how a new browser on the LAN gets in.
 */
export function operatorLoginClient(request) {
  if (!requestIsSecure(request) || isProxiedRequest(request)) return '';
  const address = String(request.socket?.remoteAddress || '').replace(/^::ffff:/iu, '');
  return classifyClientAddress(address) === 'lan' ? address : '';
}

/**
 * Decide what one request may do.
 *
 * One rule, on the server and on the page: the switch belongs to the Workbench
 * page itself.
 *
 *   - flipping it needs page provenance (`isLocalWorkbenchRequest`, the same
 *     CSRF rule every other `/api` route uses), from whichever entry served the
 *     page: this machine, the LAN address, or the tunnel;
 *   - reading the logs while it is on needs page provenance too, or a plain
 *     top-level navigation started from this Workbench (opening the log address
 *     in a tab), which is same-site without being same-origin.
 *
 * Nothing else is asked. Earlier revisions gated this on a verified operator
 * identity plus a second, unpublished loopback handle; that grew "one switch"
 * into a small security protocol and left the switch unusable exactly when the
 * machine was in trouble. The default-off, one-hour window is the boundary:
 * while it is open the logs are readable, and then it shuts itself.
 */
export function requestAdmission(
  request,
  {
    clientScope = scopeFromRequest,
    workbenchPage = isLocalWorkbenchRequest,
    sameSite = isSameSiteRequest,
  } = {},
) {
  const scope = clientScope(request);
  const proxied = isProxiedRequest(request);
  const page = workbenchPage(request) === true;
  return {
    scope,
    proxied,
    page,
    // A relayed request is never the Workbench page (`isLocalWorkbenchRequest`
    // refuses a foreign Origin/Referer and a forwarded Host), so page
    // provenance already answers the cross-site question.
    can_toggle: page,
    can_read: page || sameSite(request) === true,
  };
}

/** Where the request really came from: the socket, never a header. */
function scopeFromRequest(request) {
  const address = String(request.socket?.remoteAddress || '').replace(/^::ffff:/iu, '');
  return classifyClientAddress(address);
}

/**
 * Why one read is refused, or `null` when it is allowed.
 *
 * A shut window is a 404: nothing here exists until the operator opens it. A
 * client outside the private network never gets in, and a client that is not
 * the Workbench page (and not a tab it opened) is refused with the reason the
 * page would need to show.
 */
function denyFor(gate, admission) {
  if (!gate.isOpen()) {
    return { status: 404, body: { ok: false, error: 'diagnostics_disabled' } };
  }
  if (admission.can_read === true) return null;
  if (!SCOPE_ALLOWED.has(admission.scope)) {
    return { status: 403, body: { ok: false, error: 'lan_required', client_scope: admission.scope } };
  }
  return {
    status: 403,
    body: { ok: false, error: 'workbench_page_required', client_scope: admission.scope },
  };
}

function authorityOf(request) {
  const forwarded = String(headerValue(request, 'x-forwarded-host') ?? '').split(',')[0].trim();
  return forwarded || String(headerValue(request, 'host') ?? '').trim();
}

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1']);

function hostnameOfAuthority(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw.startsWith('[')) return raw.slice(1, raw.indexOf(']'));
  return raw.split(':')[0];
}

function portOfAuthority(authority) {
  const match = /:(\d{1,5})$/u.exec(String(authority || '').trim());
  if (!match) return null;
  const port = Number(match[1]);
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null;
}

/**
 * Where the log gate can actually be reached from, in the terms the operator
 * needs — and, explicitly, which of those addresses can do what.
 *
 * Three different things used to be collapsed into one "current address":
 *
 *   * the address this page is on (loopback, a LAN address, or the tunnel);
 *   * whether logs can be read from it (identity decides, not address: a
 *     verified operator reads from any entry, and nothing else does);
 *   * LAN candidates — the host's own interface table. Those are candidates
 *     only: nothing here can prove a portproxy, reverse proxy or firewall rule
 *     actually publishes them, so the panel must not present them as working.
 */
export function diagAccessInfo(request, admission = {}) {
  const authority = authorityOf(request);
  const proto = String(headerValue(request, 'x-forwarded-proto') ?? '').split(',')[0].trim().toLowerCase()
    || (request.socket?.encrypted ? 'https' : 'http');
  const port = portOfAuthority(authority) ?? (Number(request.socket?.localPort) || null);
  const origin = authority ? `${proto}://${authority}` : (port ? `${proto}://localhost:${port}` : '');
  return {
    current_origin: origin,
    logs_path: '/api/diag/logs',
    can_read_logs: admission.can_read === true,
  };
}

/**
 * Mount `/gate` and `/logs` on an Express router.
 *
 * `clientScope`, `workbenchPage` and `sameSite` are injectable so tests can
 * exercise both branches; in production the scope always comes from the real
 * socket address (never a header) and page provenance from
 * `isLocalWorkbenchRequest`, the rule the rest of `/api` uses.
 */
export function createDiagLogsRouter({
  gate,
  clientScope = scopeFromRequest,
  workbenchPage = isLocalWorkbenchRequest,
  sameSite = isSameSiteRequest,
  accessInfo = diagAccessInfo,
  operatorSessions = null,
} = {}) {
  if (!gate) throw new TypeError('createDiagLogsRouter requires a gate');
  const router = express.Router();

  const admit = async (request) =>
    requestAdmission(request, { clientScope, workbenchPage, sameSite });

  const gateResponseBody = (request, admission, extra = {}) => ({
    ok: true,
    client_scope: admission.scope,
    proxied: admission.proxied,
    can_toggle: admission.can_toggle,
    can_read: admission.can_read,
    access: accessInfo(request, admission),
    ...gate.status(),
    ...extra,
  });

  router.get('/gate', async (request, response) => {
    const admission = await admit(request);
    // The page always learns the state, even while the window is shut. This read
    // grants nothing else: flipping the switch is all it is good for, and the
    // machine-wide write paths ask for a verified identity of their own.
    if (admission.page) {
      return response.json(gateResponseBody(request, admission));
    }
    if (!gate.isOpen()) {
      return response.status(404).json({ ok: false, error: 'diagnostics_disabled' });
    }
    if (!SCOPE_ALLOWED.has(admission.scope)) {
      return response.status(403).json({
        ok: false,
        error: 'lan_required',
        client_scope: admission.scope,
        enabled: true,
      });
    }
    return response.json(gateResponseBody(request, admission));
  });

  /**
   * Flip the switch from the Workbench page itself.
   *
   * One check: page provenance, the same rule the rest of `/api` uses. Any
   * entry that serves the page can flip it, and nothing else can.
   */
  router.post('/gate', express.json({ limit: '16kb' }), async (request, response) => {
    const admission = await admit(request);
    if (!admission.page) {
      return response.status(403).json({
        ok: false,
        error: 'workbench_page_required',
        client_scope: admission.scope,
        proxied: admission.proxied,
        enabled: gate.isOpen(),
        can_toggle: false,
      });
    }
    if (!SCOPE_ALLOWED.has(admission.scope)) {
      return response.status(403).json({
        ok: false,
        error: 'lan_required',
        client_scope: admission.scope,
        enabled: gate.isOpen(),
        can_toggle: false,
      });
    }
    const body = request.body ?? {};
    if (typeof body.enabled !== 'boolean') {
      return response.status(400).json({ ok: false, error: 'invalid_enabled' });
    }
    if (body.ttl_seconds != null) {
      const ttl = Number(body.ttl_seconds);
      if (!Number.isFinite(ttl) || ttl <= 0) {
        return response.status(400).json({ ok: false, error: 'invalid_ttl' });
      }
    }
    const extra = body.enabled
      ? gate.open(body.ttl_seconds == null ? null : Number(body.ttl_seconds))
      : gate.close('manual');
    return response.json(gateResponseBody(request, admission, extra));
  });

  // Check transport and source before reading a passphrase. Access signs the
  // tunnel's operator separately, so that route never needs this form.
  const requireLanHttps = (request, response, next) => {
    if (!operatorLoginClient(request)) {
      return response.status(403).json({ ok: false, error: 'operator_login_https_required' });
    }
    if (workbenchPage(request) !== true) {
      return response.status(403).json({ ok: false, error: 'workbench_page_required' });
    }
    return next();
  };

  router.post('/session', requireLanHttps, express.json({ limit: '4kb' }), (request, response) => {
    const client = operatorLoginClient(request);
    if (!operatorSessions?.configured) {
      // Nothing to sign in to: the tunnel entry is the only verifiable route
      // this deployment has, and the panel says so instead of asking for a
      // secret that does not exist.
      return response.status(409).json({ ok: false, error: 'operator_login_unavailable' });
    }
    const lockedMs = operatorSessions.lockedForMs(client);
    if (lockedMs > 0) {
      const retryAfter = Math.ceil(lockedMs / 1000);
      response.set('Retry-After', String(retryAfter));
      return response.status(429).json({
        ok: false,
        error: 'operator_login_locked_out',
        retry_after_seconds: retryAfter,
      });
    }
    const candidate = typeof request.body?.secret === 'string' ? request.body.secret : '';
    if (!candidate) return response.status(400).json({ ok: false, error: 'operator_login_required' });
    if (!operatorSessions.verifyCredential(candidate)) {
      operatorSessions.registerFailure(client);
      return response.status(401).json({ ok: false, error: 'operator_login_rejected' });
    }
    operatorSessions.resetFailures(client);
    const issued = operatorSessions.issue();
    response.set(
      'Set-Cookie',
      operatorSessionCookie(issued.token, {
        maxAgeSeconds: operatorSessions.ttlSeconds,
      }),
    );
    return response.json({
      ok: true,
      operator: {
        authenticated: true,
        method: OPERATOR_LOGIN_METHOD,
        subject: issued.subject,
        email: '',
        reason: '',
      },
    });
  });

  /** Sign out of the LAN entry; the tunnel entry is unaffected. */
  router.delete('/session', requireLanHttps, (request, response) => {
    response.set('Set-Cookie', clearedOperatorSessionCookie());
    return response.json({ ok: true });
  });

  router.get('/logs', async (request, response) => {
    const admission = await admit(request);
    const denied = denyFor(gate, admission);
    if (denied) return response.status(denied.status).json(denied.body);
    const state = gate.status();
    const listing = await listLogFiles(gate);
    return response.json({
      ok: true,
      client_scope: admission.scope,
      instance_id: state.instance_id,
      gate_expires_at: state.expires_at,
      gate_remaining_seconds: state.remaining_seconds,
      ...listing,
    });
  });

  router.get('/logs/*', async (request, response) => {
    const admission = await admit(request);
    const denied = denyFor(gate, admission);
    if (denied) return response.status(denied.status).json(denied.body);

    // Pin the download to the switch window that admitted it, captured before
    // the first `await`. Binding it after the asynchronous file lookup let a
    // request already in flight across a close+reopen inherit the *new* window,
    // so it survived the close it should have died with.
    const window = gate.activeToken();

    const requested = request.params[0] ?? '';
    try {
      // Ranges, limits and the resolved file come from the same helper the
      // loopback control listener uses, so this machine reading at home and a
      // signed-in operator reading remotely see identical behaviour.
      const opened = await openLogForRead(gate, requested, request.query);
      // Re-check before anything is promised to the caller: the lookup above
      // may have taken long enough for the switch to close and re-open.
      if (!gate.tokenIsAlive(window)) {
        return response.status(404).json({ ok: false, error: 'diagnostics_disabled' });
      }
      response.set(opened.headers);

      response.set('Content-Type', 'text/plain; charset=utf-8');
      if (opened.lines == null) response.set('Content-Length', String(opened.length));
      if (request.method === 'HEAD' || opened.length === 0) return response.end();
      // Every body goes through the same chunked reader so a mid-download
      // revocation behaves identically with and without a line cap: the reader
      // raises `gate_closed`, the error handler drops the socket, and the
      // caller sees a failed transfer instead of a silently truncated file.
      //
      // `window` pins the download to the switch window it was granted under,
      // and `end` pins it to the byte count already promised in Content-Length.
      const body = readLogChunks(opened.resolved.absolute, {
        start: opened.start,
        end: opened.lines == null ? opened.start + opened.length - 1 : null,
        lines: opened.lines,
        maxBytes: opened.maxBytes,
        chunkSize: CHUNK_SIZE,
        shouldContinue: () => gate.tokenIsAlive(window),
      });
      const stream = Readable.from(body);
      stream.on('error', () => response.destroy());
      stream.pipe(response);
      return undefined;
    } catch (error) {
      if (error instanceof DiagLogError) {
        return response.status(error.statusCode).json({ ok: false, error: error.reason });
      }
      return response.status(500).json({ ok: false, error: 'read_failed' });
    }
  });

  return router;
}
