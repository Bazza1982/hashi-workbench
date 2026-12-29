"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const SECRET_WORDS = [
  "apikey", "accesstoken", "refreshtoken", "bottoken", "token", "sharedtoken",
  "secret", "password", "authorization", "cookie", "credential", "sessionkey",
  "privatekey", "pairing", "qrcode", "qrdata", "qrimage", "sdp", "sdpanswer", "sdpoffer",
];
const BINARY_WORDS = new Set([
  "audio", "video", "media", "blob", "buffer", "filedata", "imagedata",
]);
const TRANSIENT_WRITE_CODES = new Set([
  "EBUSY", "EPERM", "EACCES", "EAGAIN", "EMFILE", "ENFILE",
]);
const DIAGNOSTIC_DENY = new Set([
  "text", "content", "body", "prompt", "value", "stack", "reason_object",
  "response_body", "request_body", "debug_content",
]);
const DIAGNOSTIC_EXPLICIT = new Set([
  "page", "tag", "element_id", "class_name", "accessible_label", "label", "role",
  "input_type", "test_id", "exception_type", "error_message", "script_name", "event", "at",
  "decision", "entry_type", "event_type", "worker_state", "controller_state", "scope",
  "cache_key", "latest_key", "config_source", "approval_source", "body_capture",
  "operation", "outcome", "sync_scheduled",
  "incident_kind", "ime_event", "field_state", "mount",
  "ime_trail", "ime_snapshot",
  "selection_start", "selection_end", "confirmed_length",
  "sample_rate_hz", "rms_ratio", "peak_ratio", "clipping_ratio",
  "speech_probability_min", "speech_probability_max", "speech_probability_mean",
  "echo_cancellation", "noise_suppression", "auto_gain_control",
]);

// The two IME incident probe strings are compact enum/number lists. Keep them
// whole (up to 2000 chars) so the incident can be read back from the JSONL,
// instead of the 160-char diagnostic budget the telemetry router applies.
const DIAGNOSTIC_LONG_TEXT = new Map([["ime_trail", 2000], ["ime_snapshot", 2000]]);

function normalizedKey(value) {
  return String(value || "").replace(/[^a-z0-9]/gi, "").toLowerCase();
}

function secretKey(value) {
  const key = normalizedKey(value);
  return key === "key" || SECRET_WORDS.some((word) => key === word || key.endsWith(word));
}

function binaryKey(value) {
  return BINARY_WORDS.has(normalizedKey(value));
}

function binaryValue(value) {
  return Buffer.isBuffer(value)
    || ArrayBuffer.isView(value)
    || value instanceof ArrayBuffer;
}

function cleanString(value, maximum = 32000) {
  let output = String(value)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "[REDACTED_API_KEY]")
    .replace(/\b\d{6,12}:[A-Za-z0-9_-]{24,}\b/g, "[REDACTED_BOT_TOKEN]")
    .replace(/([?&](?:access_token|refresh_token|token|key|secret|signature)=)[^&#\s]+/gi, "$1[REDACTED]");
  if (output.length > maximum) output = `${output.slice(0, maximum)}…[truncated ${output.length - maximum} chars]`;
  return output;
}

function safeError(value, depth, seen) {
  const output = {
    name: cleanString(value?.name || value?.constructor?.name || "Error", 120),
    message: cleanString(value?.message || "", 4000),
  };
  if (value?.code != null) output.code = cleanString(value.code, 240);
  if (value?.status != null && Number.isFinite(Number(value.status))) output.status = Number(value.status);
  if (value?.stack) output.stack = cleanString(value.stack, 16000);
  if (value?.cause !== undefined && depth < 4) output.cause = safe(value.cause, depth + 1, seen);
  return output;
}

function safeString(value, depth, seen) {
  const cleaned = cleanString(value);
  const trimmed = cleaned.trim();
  if (trimmed.length >= 2 && trimmed.length <= 32000
      && ((trimmed.startsWith("{") && trimmed.endsWith("}"))
        || (trimmed.startsWith("[") && trimmed.endsWith("]")))) {
    try {
      const parsed = JSON.parse(trimmed);
      return JSON.stringify(safe(parsed, depth + 1, seen));
    } catch {
      // Ordinary prose can begin with braces; keep it as prose when parsing fails.
    }
  }
  return cleaned;
}

function safe(value, depth = 0, seen = new WeakSet()) {
  if (value == null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") return safeString(value, depth, seen);
  if (binaryValue(value)) {
    return { binary_redacted: true, byte_length: Number(value.byteLength || value.length || 0) };
  }
  if (value instanceof Error) return safeError(value, depth, seen);
  if (typeof Headers !== "undefined" && value instanceof Headers) {
    return safe(Object.fromEntries(value.entries()), depth + 1, seen);
  }
  if (typeof URLSearchParams !== "undefined" && value instanceof URLSearchParams) {
    return safe(Object.fromEntries(value.entries()), depth + 1, seen);
  }
  if (typeof value !== "object") return cleanString(String(value), 2000);
  if (depth >= 5) return "[DEPTH_LIMIT]";
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  if (Array.isArray(value)) {
    const output = value.slice(0, 200).map((entry) => safe(entry, depth + 1, seen));
    if (value.length > 200) output.push(`[TRUNCATED ${value.length - 200} ITEMS]`);
    return output;
  }
  const output = {};
  const entries = Object.entries(value);
  for (const [rawKey, child] of entries.slice(0, 200)) {
    const key = String(rawKey).slice(0, 160);
    if (secretKey(key)) output[key] = "[REDACTED]";
    else if (binaryKey(key) && binaryValue(child)) {
      output[key] = { binary_redacted: true, byte_length: Number(child.byteLength || child.length || 0) };
    } else output[key] = safe(child, depth + 1, seen);
  }
  if (entries.length > 200) output._truncated_fields = entries.length - 200;
  return output;
}

function diagnosticMetadata(value, depth = 0) {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > 2) return {};
  const output = {};
  for (const [key, child] of Object.entries(value).slice(0, 200)) {
    const normalized = String(key).toLowerCase();
    if (DIAGNOSTIC_DENY.has(normalized) || secretKey(key)) continue;
    const scalar = child == null || ["string", "number", "boolean"].includes(typeof child);
    const permitted = scalar && (
      /(^|_)(id|count|ms|status|state|phase|reason|source|method|path|mode|type|code|sequence|revision|offset|cursor|bytes|characters|length|attempt|online|degraded|queued|cached|visible|focused|working|ok|line|column|persisted|controlled|installing|waiting|active|repeat|composing|prevented|rotated|session)$/i.test(key)
      || DIAGNOSTIC_EXPLICIT.has(normalized)
    );
    if (permitted) {
      const longTextLimit = DIAGNOSTIC_LONG_TEXT.get(normalized);
      output[key] = typeof longTextLimit === "number" && typeof child === "string"
        ? cleanString(child, longTextLimit)
        : safe(child);
    } else if (child && typeof child === "object" && !Array.isArray(child)) {
      const nested = diagnosticMetadata(child, depth + 1);
      if (Object.keys(nested).length) output[key] = nested;
    }
  }
  return output;
}

function defaultLogPath(component) {
  const configured = process.env.HASHI_WORKBENCH_OBSERVABILITY_DIR;
  if (configured) return path.join(path.resolve(configured), `${component}.jsonl`);
  const stateDir = process.env.HASHI_WORKBENCH_STATE_DIR;
  if (stateDir) return path.join(path.resolve(stateDir), "logs", `${component}.jsonl`);
  return path.join(__dirname, "state", "logs", `${component}.jsonl`);
}

const LOG_MAX_BYTES_DEFAULT = 10 * 1024 * 1024;
const LOG_BACKUPS_DEFAULT = 4;

function configuredPositive(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(minimum, Math.min(Math.floor(parsed), maximum)) : fallback;
}

// HASHI_WORKBENCH_VERBOSE_LOGS=1 restores the full-volume diagnostics that the
// default log diet silences (healthy fast requests, routine UI telemetry).
function verboseLogsEnabled(env = process.env) {
  return /^(?:1|true|on|yes)$/i.test(String(env?.HASHI_WORKBENCH_VERBOSE_LOGS || "").trim());
}

function retentionOptions(options = {}) {
  return {
    maximumBytes: configuredPositive(options.maximumBytes ?? process.env.HASHI_WORKBENCH_LOG_MAX_BYTES,
      LOG_MAX_BYTES_DEFAULT, 1024 * 1024, 256 * 1024 * 1024),
    backups: configuredPositive(options.backups ?? process.env.HASHI_WORKBENCH_LOG_BACKUPS, LOG_BACKUPS_DEFAULT, 2, 48),
    retentionMs: configuredPositive(options.retentionHours ?? process.env.HASHI_WORKBENCH_LOG_RETENTION_HOURS,
      72, 24, 168) * 60 * 60 * 1000,
  };
}

function rotate(filePath, maximumBytes, backups, retentionMs) {
  try {
    const cutoff = Date.now() - retentionMs;
    for (let number = 1; number <= backups; number += 1) {
      const candidate = `${filePath}.${number}`;
      if (fs.existsSync(candidate) && fs.statSync(candidate).mtimeMs < cutoff) fs.rmSync(candidate, { force: true });
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).size < maximumBytes) return;
    for (let number = backups; number >= 1; number -= 1) {
      const source = number === 1 ? filePath : `${filePath}.${number - 1}`;
      const target = `${filePath}.${number}`;
      if (!fs.existsSync(source)) continue;
      fs.rmSync(target, { force: true });
      fs.renameSync(source, target);
    }
  } catch (error) {
    console.error("[workbench-observability] log rotation failed", cleanString(error?.message || error, 500));
  }
}

async function fileStatOrNull(filePath) {
  try { return await fs.promises.stat(filePath); }
  catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

// Routine logging must never block the Node event loop while Windows checks,
// removes and renames a full backup chain. Synchronous rotation remains only
// for explicitly durable records and shutdown flushing.
async function rotateAsync(filePath, maximumBytes, backups, retentionMs, { force = false } = {}) {
  let currentSize = null;
  try {
    const cutoff = Date.now() - retentionMs;
    for (let number = 1; number <= backups; number += 1) {
      const candidate = `${filePath}.${number}`;
      const stat = await fileStatOrNull(candidate);
      if (stat && stat.mtimeMs < cutoff) await fs.promises.rm(candidate, { force: true });
    }
    const current = await fileStatOrNull(filePath);
    currentSize = current?.size || 0;
    if (!current || (!force && currentSize < maximumBytes)) {
      return { rotated: false, size: currentSize, failed: false };
    }
    for (let number = backups; number >= 1; number -= 1) {
      const source = number === 1 ? filePath : `${filePath}.${number - 1}`;
      const target = `${filePath}.${number}`;
      if (!await fileStatOrNull(source)) continue;
      await fs.promises.rm(target, { force: true });
      await fs.promises.rename(source, target);
    }
    return { rotated: true, size: 0, failed: false };
  } catch (error) {
    console.error("[workbench-observability] log rotation failed", cleanString(error?.message || error, 500));
    return { rotated: false, size: currentSize, failed: true };
  }
}

function inferredSeverity(event, explicit) {
  if (explicit) return explicit;
  const name = String(event || "").toLowerCase();
  if (/(uncaught|unhandled|\.error|\.failed$|_failed$|process_gone|fatal)/.test(name)) return "error";
  if (/(unavailable|rejected|degraded|offline|dropped|timeout|warning)/.test(name)) return "warning";
  return "info";
}

function inheritedContext() {
  try {
    const getter = globalThis[Symbol.for("hashi.workbench.observability.context")];
    return typeof getter === "function" ? getter() : null;
  } catch {
    return null;
  }
}

function createWorkbenchDebugLogger(component, options = {}) {
  const filePath = path.resolve(options.filePath || defaultLogPath(component));
  const contentLogging = process.env.HASHI_WORKBENCH_DEBUG_RUNTIME === "1"
    && process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING === "1";
  const runId = process.env.HASHI_WORKBENCH_RUN_ID || crypto.randomUUID();
  const started = process.hrtime.bigint();
  const maximumQueue = Math.max(100, Math.min(Number(options.maximumQueue || 10000), 100000));
  const batchSize = Math.max(1, Math.min(Number(options.batchSize || 128), 1024));
  const maximumWriteRetries = Math.max(0, Math.min(Number(options.maximumWriteRetries ?? 6), 50));
  const retryDelayMs = Math.max(1, Math.min(Number(options.retryDelayMs || 40), 5000));
  const maximumRetryDelayMs = Math.max(retryDelayMs, Math.min(Number(options.maximumRetryDelayMs || 2000), 30000));
  const retention = retentionOptions(options);
  let sequence = 0;
  let pending = [];
  let writing = false;
  let scheduled = false;
  let dropped = 0;
  let writeFailures = 0;
  let writeRetries = 0;
  let recoveredWrites = 0;
  let consecutiveWriteFailures = 0;
  let lastWriteCode = "";
  let lastWriteError = "";
  let estimatedFileBytes = null;
  let nextRotationAttemptAt = 0;
  // The reason the last size probe failed, kept so an exhausted retry budget can
  // report the real cause instead of a generic "unmeasurable".
  let lastSizeReadError = null;
  // A failed append can still have put part of the batch in the file, because the
  // error describes the call, not how many bytes the operating system accepted.
  // From then on the exact bytes that are still missing are tracked here and the
  // retry resumes at the confirmed offset instead of appending the batch twice.
  let pendingAppend = null;
  let confirmedAfterError = 0;
  let rolledBackWrites = 0;
  let partialRecordsLeft = 0;
  let tornTailsRepaired = 0;
  let emergencyRecords = 0;
  // A fresh process may inherit a tail a previous one died in the middle of, and a
  // failed append can leave one here. The tail is inspected only while that is
  // possible, so the hot path does not pay for a check it does not need.
  let tailMayBeTorn = true;
  const idleWaiters = new Set();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  const settleIdle = () => {
    if (writing || pending.length || pendingAppend) return;
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
  };

  const prepareAsyncAppend = async (payloadBytes) => {
    if (Date.now() < nextRotationAttemptAt) return;
    if (estimatedFileBytes === null) {
      const state = await rotateAsync(filePath, retention.maximumBytes,
        retention.backups, retention.retentionMs);
      estimatedFileBytes = state.size;
      if (state.failed) {
        nextRotationAttemptAt = Date.now() + 5_000;
        return;
      }
    }
    if (estimatedFileBytes !== null
        && estimatedFileBytes + payloadBytes >= retention.maximumBytes) {
      const state = await rotateAsync(filePath, retention.maximumBytes,
        retention.backups, retention.retentionMs, { force: true });
      estimatedFileBytes = state.size;
      if (state.failed) nextRotationAttemptAt = Date.now() + 5_000;
    }
  };

  const fileSizeOrNull = () => {
    try {
      const size = fs.statSync(filePath).size;
      lastSizeReadError = null;
      return size;
    } catch (error) {
      if (String(error?.code || "") === "ENOENT") {
        lastSizeReadError = null;
        return 0;
      }
      lastSizeReadError = error;
      return null;
    }
  };

  const readRange = (offset, length) => {
    let descriptor;
    try {
      descriptor = fs.openSync(filePath, "r");
      const buffer = Buffer.alloc(length);
      let read = 0;
      while (read < length) {
        const taken = fs.readSync(descriptor, buffer, read, length - read, offset + read);
        if (!taken) return null;
        read += taken;
      }
      return buffer;
    } catch {
      return null;
    } finally {
      if (descriptor !== undefined) {
        try { fs.closeSync(descriptor); } catch { /* the handle is already gone */ }
      }
    }
  };

  // How many bytes of `bytes` are provably in the file after `baseSize`.
  // null means "the file cannot be attributed right now" (unreadable, or another
  // writer appended past this attempt), which is different from "nothing landed".
  const measureConfirmedBytes = (baseSize, bytes) => {
    if (baseSize === null) return null;
    const size = fileSizeOrNull();
    if (size === null) return null;
    if (size > baseSize + bytes.length) return null;
    const available = Math.min(Math.max(size - baseSize, 0), bytes.length);
    if (!available) return 0;
    const onDisk = readRange(baseSize, available);
    if (onDisk === null) return null;
    let matched = 0;
    while (matched < available && onDisk[matched] === bytes[matched]) matched += 1;
    // A short append can only leave a prefix of these bytes, so a mismatch means
    // the region belongs to somebody else and there is no safe offset to resume at.
    return matched === available ? matched : null;
  };

  // The last offset in the file that ends on a record boundary, i.e. the byte after
  // the newest newline. null means the file cannot be inspected right now.
  const recordBoundary = () => {
    const size = fileSizeOrNull();
    if (size === null) return null;
    let end = size;
    while (end > 0) {
      const start = Math.max(0, end - 4096);
      const block = readRange(start, end - start);
      if (block === null) return null;
      const index = block.lastIndexOf(0x0a);
      if (index >= 0) return start + index + 1;
      end = start;
    }
    return 0;
  };

  // Bytes past the last record boundary belong to an append that already failed, or
  // to a process that died mid-write. They were reported as failed and can never be
  // parsed, so appending after them merges the next record into one unreadable line
  // while the call still reports success. Cut the tail back first; when that is not
  // possible the write has to fail instead of pretending the record is readable.
  const repairTornTail = () => {
    const boundary = recordBoundary();
    if (boundary === null) {
      if (!lastSizeReadError) {
        lastSizeReadError = Object.assign(new Error("observability_log_not_measurable"),
          { code: "EIO" });
      }
      return { ok: false };
    }
    const size = fileSizeOrNull();
    if (size === null) return { ok: false };
    if (boundary >= size) return { ok: true, size };
    try {
      fs.truncateSync(filePath, boundary);
    } catch (error) {
      lastSizeReadError = error;
      lastWriteError = cleanString(error?.message || error, 500);
      return { ok: false };
    }
    tornTailsRepaired += 1;
    estimatedFileBytes = boundary;
    console.error("[workbench-observability] unreadable log tail removed",
      JSON.stringify({ bytes: size - boundary }));
    return { ok: true, size: boundary, repaired: true };
  };

  const ensureRecordBoundary = () => {
    if (!tailMayBeTorn) return { ok: true };
    const result = repairTornTail();
    if (result.ok) tailMayBeTorn = false;
    return result;
  };

  const serializeBatch = (items) => Buffer.from(
    items.map((item) => `${JSON.stringify(item.entry)}\n`).join(""), "utf8");

  const serializedLength = (item) => Buffer.byteLength(`${JSON.stringify(item.entry)}\n`, "utf8");

  // Resolve the records whose bytes are provably persisted and keep the rest,
  // starting exactly at the confirmed offset. The bytes are sliced, never
  // re-serialised, so a record that was cut in half is completed, not duplicated.
  const settleConfirmedRecords = (attempt, confirmed) => {
    let left = confirmed;
    let skip = attempt.skip;
    let index = 0;
    while (index < attempt.items.length) {
      const rest = serializedLength(attempt.items[index]) - skip;
      if (left < rest) break;
      left -= rest;
      attempt.items[index].resolve?.(attempt.items[index].entry);
      index += 1;
      skip = 0;
    }
    if (index < attempt.items.length) skip += left;
    // The origin only moves once a whole record is confirmed: it is the last offset
    // the file is known to end on a record boundary, which is the only offset a
    // rollback may truncate to.
    const settledBytes = confirmed - left;
    return {
      bytes: attempt.bytes.slice(confirmed),
      items: attempt.items.slice(index),
      skip,
      baseSize: attempt.baseSize === null ? null : attempt.baseSize + confirmed,
      origin: settledBytes > 0 ? attempt.baseSize + settledBytes : attempt.origin,
    };
  };

  const noteWriteSettled = () => {
    if (consecutiveWriteFailures > 0) {
      recoveredWrites += 1;
      console.error("[workbench-observability] log write recovered",
        JSON.stringify({ recovered_writes: recoveredWrites, write_retries: writeRetries }));
    }
    consecutiveWriteFailures = 0;
    lastWriteCode = "";
  };

  // Windows hands out sharing violations (EBUSY/EPERM), descriptor exhaustion and
  // transient access denials for a file another process is checking, indexing or
  // rotating. Losing a whole telemetry batch on the first one of those is what
  // turned a brief lock into a burst of 503s, so they are retried with backoff.
  const isTransientWriteError = (error) => {
    const code = String(error?.code || "").toUpperCase();
    if (TRANSIENT_WRITE_CODES.has(code)) return true;
    return /ebusy|eperm|eacces|eagain|resource busy|used by another process/i
      .test(String(error?.message || ""));
  };

  const scheduleRetry = (delay) => {
    if (scheduled || writing) return;
    scheduled = true;
    const timer = setTimeout(() => {
      scheduled = false;
      writeBatch();
    }, delay);
    if (typeof timer.unref === "function") timer.unref();
  };

  const noteWriteDeferred = (error) => {
    consecutiveWriteFailures += 1;
    writeRetries += 1;
    lastWriteCode = String(error?.code || "");
    console.error("[workbench-observability] log write deferred",
      lastWriteCode || cleanString(error?.message || error, 200));
    scheduleRetry(Math.min(retryDelayMs * 2 ** (consecutiveWriteFailures - 1), maximumRetryDelayMs));
  };

  // Nothing of this batch reached the file, so the records themselves are the unit
  // of retry. Keep the newest ones when the queue is full, mirroring enqueue(), and
  // tell the caller honestly which records were dropped rather than resolving them.
  const requeueUnwritten = (batch) => {
    let overflowed = 0;
    while (batch.length && pending.length + batch.length > maximumQueue) {
      const lost = batch.shift();
      overflowed += 1;
      dropped += 1;
      lost?.reject?.(Object.assign(new Error("observability_queue_overflow"),
        { code: "observability_queue_overflow" }));
    }
    pending.unshift(...batch);
    if (overflowed) lastWriteError = "observability_queue_overflow";
  };

  // Give up on an attempt. Whatever the file can prove is kept and reported, the
  // rest is failed; a half-written record is rolled back rather than left behind.
  const failAppend = (attempt, error) => {
    const measured = measureConfirmedBytes(attempt.baseSize, attempt.bytes);
    const confirmed = measured === null ? 0 : measured;
    if (attempt.bytes.length && confirmed === attempt.bytes.length) {
      // Every intended byte is in the file; the error came after the data landed
      // (typically on close). Reporting a failure here would invite a duplicate
      // write, so the records are confirmed instead.
      if (estimatedFileBytes !== null) estimatedFileBytes += confirmed;
      confirmedAfterError += 1;
      consecutiveWriteFailures = 0;
      lastWriteCode = String(error?.code || "");
      lastWriteError = cleanString(error?.message || error, 500);
      console.error("[workbench-observability] log write confirmed after a reported error",
        lastWriteCode || lastWriteError);
      for (const item of attempt.items) item.resolve?.(item.entry);
      if (pending.length) scheduleWrite();
      else settleIdle();
      return;
    }
    // Bytes between the last record boundary and this attempt's start came from an
    // earlier failed append, so they count as unconfirmed just like the new ones.
    const unconfirmed = (attempt.baseSize === null ? 0 : attempt.baseSize - attempt.origin) + confirmed;
    const settles = unconfirmed > 0
      && attempt.baseSize !== null
      && typeof attempt.origin === "number"
      && fileSizeOrNull() === attempt.baseSize + confirmed;
    let rolledBack = false;
    if (settles) {
      try {
        fs.truncateSync(filePath, attempt.origin);
        rolledBack = true;
      } catch {
        rolledBack = false;
      }
    }
    // Without a rollback the file may still end inside a record, so the next write
    // has to inspect and repair that tail before it appends anything.
    if (!rolledBack) tailMayBeTorn = true;
    let unsettled = attempt;
    if (rolledBack) {
      rolledBackWrites += 1;
      estimatedFileBytes = attempt.origin;
    } else if (confirmed > 0) {
      if (estimatedFileBytes !== null) estimatedFileBytes += confirmed;
      partialRecordsLeft += 1;
      unsettled = settleConfirmedRecords(attempt, confirmed);
    }
    consecutiveWriteFailures = 0;
    writeFailures += 1;
    lastWriteCode = String(error?.code || "");
    lastWriteError = cleanString(error?.message || error, 500);
    // A successful rollback leaves a known size again; otherwise the measurement is
    // no longer trustworthy and the next write re-reads it instead of rotating blind.
    if (!rolledBack) {
      if (!isTransientWriteError(error)) estimatedFileBytes = null;
      else nextRotationAttemptAt = Date.now() + 5_000;
    }
    console.error("[workbench-observability] log write failed", lastWriteError);
    pendingAppend = null;
    for (const item of unsettled.items) item.reject?.(error);
    if (pending.length) scheduleWrite();
    else settleIdle();
  };

  const writeBatch = async () => {
    scheduled = false;
    if (writing) return;
    if (!pendingAppend && !pending.length) return settleIdle();
    writing = true;
    let attempt = pendingAppend;
    if (attempt) {
      // An earlier append ended in an error. The file decides how much of it landed,
      // and nothing new is appended until that is settled.
      const measured = measureConfirmedBytes(attempt.baseSize, attempt.bytes);
      if (measured === null) {
        writing = false;
        if (consecutiveWriteFailures < maximumWriteRetries) {
          noteWriteDeferred(Object.assign(new Error("observability_append_unverified"),
            { code: lastWriteCode || "EIO" }));
          return;
        }
        failAppend(attempt, Object.assign(new Error("observability_append_unverified"),
          { code: lastWriteCode || "EIO" }));
        return;
      }
      if (measured > 0) {
        if (estimatedFileBytes !== null) estimatedFileBytes += measured;
        attempt = settleConfirmedRecords(attempt, measured);
      }
      pendingAppend = null;
      if (!attempt.bytes.length) {
        noteWriteSettled();
        writing = false;
        if (pending.length) scheduleWrite();
        else settleIdle();
        return;
      }
    }
    const items = attempt ? attempt.items : pending.splice(0, batchSize);
    if (!items.length) {
      writing = false;
      return settleIdle();
    }
    const bytes = attempt ? attempt.bytes : serializeBatch(items);
    if (!attempt) await prepareAsyncAppend(bytes.length);
    // A tracked attempt owns its own bytes, which measurement settles. A fresh batch
    // may not be appended after a tail no record claims, so the boundary is repaired
    // (or the batch fails) before anything new is offered to the file.
    const repaired = attempt ? { ok: true } : ensureRecordBoundary();
    const baseSize = repaired.ok ? fileSizeOrNull() : null;
    if (baseSize === null) {
      // Without a starting offset the effect of a failed append cannot be measured,
      // so the batch is not offered to the file at all. That is still a failure, and
      // it spends the same retry budget as any other one: an unreadable size must not
      // leave a caller waiting on a retry that is never allowed to end.
      writing = false;
      if (attempt) pendingAppend = attempt;
      const cause = Object.assign(new Error("observability_log_not_measurable"),
        { code: String(lastSizeReadError?.code || "EIO") });
      if (consecutiveWriteFailures < maximumWriteRetries) {
        if (!attempt) requeueUnwritten(items);
        noteWriteDeferred(cause);
        return;
      }
      consecutiveWriteFailures = 0;
      writeFailures += 1;
      lastWriteCode = cause.code;
      lastWriteError = cleanString(lastSizeReadError?.message || cause.message, 500);
      estimatedFileBytes = null;
      pendingAppend = null;
      if (attempt) {
        partialRecordsLeft += 1;
        tailMayBeTorn = true;
      }
      console.error("[workbench-observability] log write failed", lastWriteError);
      for (const item of (attempt ? attempt.items : items)) item.reject?.(cause);
      if (pending.length) scheduleWrite();
      else settleIdle();
      return;
    }
    const next = {
      bytes,
      items,
      skip: attempt ? attempt.skip : 0,
      baseSize,
      origin: attempt ? attempt.origin : baseSize,
    };
    fs.appendFile(filePath, bytes, "utf8", (error) => {
      writing = false;
      if (!error) {
        if (estimatedFileBytes !== null) estimatedFileBytes += bytes.length;
        for (const item of items) item.resolve?.(item.entry);
        noteWriteSettled();
        if (pending.length) scheduleWrite();
        else settleIdle();
        return;
      }
      if (isTransientWriteError(error) && consecutiveWriteFailures < maximumWriteRetries) {
        // Keep the exact bytes and starting offset: the retry resumes where the file
        // says the previous attempt stopped, so nothing is written twice.
        pendingAppend = next;
        noteWriteDeferred(error);
        return;
      }
      failAppend(next, error);
    });
  };

  const scheduleWrite = () => {
    if (scheduled || writing) return;
    scheduled = true;
    setImmediate(writeBatch);
  };

  function makeEntry(event, details = {}, opts = {}) {
    const eventName = String(event || "unknown").slice(0, 160);
    const inherited = inheritedContext();
    const correlationId = opts.correlationId || inherited?.correlationId || crypto.randomUUID();
    const traceId = opts.traceId || inherited?.traceId || opts.correlationId || inherited?.correlationId || "";
    const entry = {
      schema_version: 3,
      event_id: String(opts.eventId || crypto.randomUUID()).slice(0, 160),
      run_id: runId,
      sequence: ++sequence,
      at: new Date().toISOString(),
      monotonic_ms: Number((process.hrtime.bigint() - started) / 1_000_000n),
      component,
      severity: inferredSeverity(eventName, opts.severity),
      event: eventName,
      correlation_id: String(correlationId).slice(0, 160),
      trace_id: String(traceId).slice(0, 160) || null,
      span_id: String(opts.spanId || inherited?.spanId || "").slice(0, 160) || null,
      parent_span_id: String(opts.parentSpanId || inherited?.parentSpanId || "").slice(0, 160) || null,
      interaction_id: String(opts.interactionId || inherited?.interactionId || "").slice(0, 160) || null,
      pid: process.pid,
      content_logging_enabled: contentLogging,
      writer_queue_depth: pending.length,
      details: safe(details),
    };
    const diagnostics = diagnosticMetadata(opts.content);
    if (Object.keys(diagnostics).length) entry.diagnostics = diagnostics;
    if (contentLogging && opts.content !== undefined) entry.debug_content = safe(opts.content);
    return entry;
  }

  // A synchronous record may only be appended to a file that is known to end on a
  // record boundary. Appending after bytes an earlier failed append left behind
  // would merge the two lines into one unreadable record and lose the urgent one
  // with it, so the tracked remainder is completed first.
  function persistSync(entry) {
    if (pendingAppend && !completeTrackedSync()) {
      writeFailures += 1;
      lastWriteCode = lastWriteCode || "EIO";
      console.error("[workbench-observability] synchronous log write deferred",
        "the tracked partial append could not be completed first");
      return null;
    }
    if (writing) {
      // An asynchronous append owns the file right now. It may have put only part
      // of its batch on disk, so appending next to it can follow a torn record.
      // The caller decides whether to queue the record on the same writer.
      return null;
    }
    try {
      // A record may not be appended after a tail no record claims: it would be
      // merged into that unreadable line and reported as written.
      if (!ensureRecordBoundary().ok) {
        writeFailures += 1;
        lastWriteCode = String(lastSizeReadError?.code || "EIO");
        lastWriteError = cleanString(lastSizeReadError?.message || "the log tail could not be repaired", 500);
        console.error("[workbench-observability] synchronous log write deferred", lastWriteError);
        return null;
      }
      rotate(filePath, retention.maximumBytes, retention.backups, retention.retentionMs);
      const payload = `${JSON.stringify(entry)}\n`;
      fs.appendFileSync(filePath, payload, "utf8");
      estimatedFileBytes = null;
      nextRotationAttemptAt = 0;
      return entry;
    } catch (error) {
      writeFailures += 1;
      lastWriteCode = String(error?.code || "");
      lastWriteError = cleanString(error?.message || error, 500);
      tailMayBeTorn = true;
      console.error("[workbench-observability] synchronous log write failed", lastWriteError);
      return null;
    }
  }

  function enqueue(entry, resolve, reject) {
    if (pending.length >= maximumQueue) {
      dropped += 1;
      const droppedItem = pending.shift();
      droppedItem?.reject?.(Object.assign(new Error("observability_queue_overflow"), { code: "observability_queue_overflow" }));
    }
    pending.push({ entry, resolve, reject });
    scheduleWrite();
    return entry;
  }

  // A crash handler runs once and then the process is gone: there is no event loop
  // left to drain the queue, so a critical record that could not be appended
  // synchronously would die in memory. stderr is written with a blocking call and
  // is never held by the log file's lock, a rotation or an in-flight append, so it
  // is the outlet that still works at exit. The record also stays queued, so a
  // graceful shutdown can still put it in the log.
  function emitEmergencyRecord(entry) {
    emergencyRecords += 1;
    let line;
    try {
      line = `[workbench-observability] emergency record ${
        JSON.stringify({ ...entry, emergency: true, emergency_outlet: "stderr" })}\n`;
    } catch {
      line = `[workbench-observability] emergency record ${JSON.stringify({
        event: String(entry?.event || "unknown"), component, emergency: true,
        emergency_outlet: "stderr",
      })}\n`;
    }
    try {
      fs.writeSync(2, line);
    } catch {
      try { process.stderr.write(line); } catch { /* nothing left to report with */ }
    }
    return entry;
  }

  function record(event, details = {}, opts = {}) {
    const entry = makeEntry(event, details, opts);
    if (entry.severity === "critical" || opts.durable === true) {
      const busy = writing;
      const written = persistSync(entry);
      // The record is not discarded when the writer is busy: it joins the same
      // queue. The return value stays honest - null means "not confirmed yet".
      // A critical record that is not confirmed also leaves through the outlet
      // that survives the crash that asked for it.
      if (!written) {
        if (entry.severity === "critical") emitEmergencyRecord(entry);
        if (busy) enqueue(entry);
      }
      return written;
    }
    return enqueue(entry);
  }

  function recordAsync(event, details = {}, opts = {}) {
    const entry = makeEntry(event, details, opts);
    if (entry.severity === "critical" || opts.durable === true) {
      // Urgent records keep the synchronous path while it is safe, so a fatal
      // handler that never awaits still lands the record. When an asynchronous
      // append owns the file the record joins that writer instead of interleaving,
      // and the promise settles on what actually reached the file.
      if (writing) {
        if (entry.severity === "critical") emitEmergencyRecord(entry);
        return new Promise((resolve, reject) => enqueue(entry, resolve, reject));
      }
      const result = persistSync(entry);
      if (result) return Promise.resolve(result);
      if (entry.severity === "critical") emitEmergencyRecord(entry);
      return Promise.reject(Object.assign(new Error("observability_write_failed"),
        { code: lastWriteCode || "EIO" }));
    }
    return new Promise((resolve, reject) => enqueue(entry, resolve, reject));
  }

  function flush() {
    // A tracked remainder with an empty queue still owes bytes to the file, so it
    // has to be retried here instead of resolving the flush as complete.
    if (!writing && !pending.length && !pendingAppend) return Promise.resolve();
    return new Promise((resolve) => {
      idleWaiters.add(resolve);
      scheduleWrite();
    });
  }

  // At shutdown a tracked remainder still has to reach the file: the queue may be
  // empty while a half-written batch is still owed.
  function completeTrackedSync() {
    const attempt = pendingAppend;
    if (!attempt) return true;
    const measured = measureConfirmedBytes(attempt.baseSize, attempt.bytes);
    if (measured === null) return false;
    let rest = attempt;
    if (measured > 0) {
      if (estimatedFileBytes !== null) estimatedFileBytes += measured;
      rest = settleConfirmedRecords(attempt, measured);
    }
    if (!rest.bytes.length) {
      pendingAppend = null;
      return true;
    }
    try {
      fs.appendFileSync(filePath, rest.bytes, "utf8");
      pendingAppend = null;
      if (estimatedFileBytes !== null) estimatedFileBytes += rest.bytes.length;
      for (const item of rest.items) item.resolve?.(item.entry);
      return true;
    } catch (error) {
      pendingAppend = rest;
      tailMayBeTorn = true;
      lastWriteError = cleanString(error?.message || error, 500);
      console.error("[workbench-observability] log flush could not complete a tracked append",
        lastWriteError);
      return false;
    }
  }

  function flushSync() {
    if (!completeTrackedSync()) return false;
    const batch = pending.splice(0);
    if (!batch.length) return true;
    if (writing) {
      // Same rule as persistSync: an asynchronous append owns the file and its
      // landing is unknown, so a synchronous append here could follow a torn record.
      pending.unshift(...batch);
      lastWriteError = "an asynchronous append holds the log during the flush";
      console.error("[workbench-observability] flush deferred", lastWriteError);
      return false;
    }
    if (!ensureRecordBoundary().ok) {
      pending.unshift(...batch);
      lastWriteError = cleanString(lastSizeReadError?.message || "the log tail could not be repaired", 500);
      console.error("[workbench-observability] flush deferred", lastWriteError);
      return false;
    }
    try {
      rotate(filePath, retention.maximumBytes, retention.backups, retention.retentionMs);
      fs.appendFileSync(filePath, batch.map((item) => `${JSON.stringify(item.entry)}\n`).join(""), "utf8");
      estimatedFileBytes = null;
      nextRotationAttemptAt = 0;
      for (const item of batch) item.resolve?.(item.entry);
      settleIdle();
      return true;
    } catch (error) {
      writeFailures += 1;
      lastWriteError = cleanString(error?.message || error, 500);
      tailMayBeTorn = true;
      for (const item of batch) item.reject?.(error);
      console.error("[workbench-observability] flush failed", lastWriteError);
      return false;
    }
  }

  function health() {
    return Object.freeze({
      queue_depth: pending.length,
      writing,
      dropped,
      write_failures: writeFailures,
      write_retries: writeRetries,
      recovered_writes: recoveredWrites,
      consecutive_write_failures: consecutiveWriteFailures,
      pending_bytes: pendingAppend ? pendingAppend.bytes.length : 0,
      confirmed_after_error: confirmedAfterError,
      rolled_back_writes: rolledBackWrites,
      partial_records_left: partialRecordsLeft,
      torn_tails_repaired: tornTailsRepaired,
      emergency_records: emergencyRecords,
      last_write_code: lastWriteCode,
      last_write_error: lastWriteError,
      file_path: filePath,
      content_logging_enabled: contentLogging,
    });
  }

  // The failure summary must not depend on the file that just failed to accept a
  // write: attempting a durable record there fails the same way and hides the cause.
  function reportWriteFailure(details = {}) {
    const summary = {
      component,
      ...details,
      queue_depth: pending.length,
      dropped,
      write_failures: writeFailures,
      write_retries: writeRetries,
      recovered_writes: recoveredWrites,
      last_write_code: lastWriteCode,
      last_write_error: lastWriteError,
    };
    try {
      console.error("[workbench-observability] log persistence failed", JSON.stringify(summary));
    } catch {
      // stderr reporting is best effort and must never mask the original failure.
    }
    return summary;
  }

  return Object.freeze({
    component, contentLogging, filePath, record, recordAsync, safe,
    diagnosticMetadata, flush, flushSync, health, reportWriteFailure,
  });
}

module.exports = {
  createWorkbenchDebugLogger, safe, diagnosticMetadata, verboseLogsEnabled,
  LOG_MAX_BYTES_DEFAULT, LOG_BACKUPS_DEFAULT,
};
