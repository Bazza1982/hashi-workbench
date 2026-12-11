"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// Releasing a native selection must actually reach the Workbench service: the
// service is what decides whether a fixed copy may still be captured. A
// release therefore counts as done only after the service confirmed it. Until
// then the selection IDs stay queued on disk, so a crash, a restart or a
// temporarily unreachable service cannot silently drop the revocation.

const SCHEMA_VERSION = 1;
// Selection records expire after four hours, so a queued revocation older than
// that can never matter again.
const MAX_PENDING_AGE_MS = 4 * 60 * 60 * 1000;
const MAX_PENDING_IDS = 512;

function atomicWrite(filePath, payload, fsImpl = fs) {
  fsImpl.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporary = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  let handle;
  try {
    handle = fsImpl.openSync(temporary, "wx", 0o600);
    fsImpl.writeFileSync(handle, payload);
    fsImpl.fsyncSync(handle);
    fsImpl.closeSync(handle);
    handle = undefined;
    fsImpl.renameSync(temporary, filePath);
    try { fsImpl.chmodSync(filePath, 0o600); } catch { /* best effort */ }
  } finally {
    if (handle !== undefined) { try { fsImpl.closeSync(handle); } catch { /* best effort */ } }
    try { fsImpl.rmSync(temporary, { force: true }); } catch { /* best effort */ }
  }
}

function createSelectionRevocationClient({
  filePath,
  post,
  now = () => Date.now(),
  ttlMs = MAX_PENDING_AGE_MS,
  fsImpl = fs,
  log = () => {},
} = {}) {
  if (!filePath) throw new TypeError("createSelectionRevocationClient requires a filePath");
  if (typeof post !== "function") throw new TypeError("createSelectionRevocationClient requires a post function");
  let cache = null;
  // A revocation whose durable write failed but whose local grant had to go
  // anyway (a closed window may not keep authorising captures) is held here so
  // the retry loop can still reach the service. It is retried from this process
  // only and never reported as confirmed until the service accepts it.
  const retainedInMemory = new Map();

  function load() {
    if (cache) return cache;
    const map = new Map();
    try {
      const value = JSON.parse(fsImpl.readFileSync(filePath, "utf8"));
      if (value?.schema_version === SCHEMA_VERSION && value.pending && typeof value.pending === "object") {
        for (const [id, queuedAt] of Object.entries(value.pending)) {
          if (typeof id === "string" && id && Number.isFinite(queuedAt)) map.set(id, Number(queuedAt));
        }
      }
    } catch {
      // Absent or unreadable queue state means nothing is pending.
    }
    cache = map;
    return map;
  }

  function persist(map) {
    atomicWrite(filePath, `${JSON.stringify({
      schema_version: SCHEMA_VERSION,
      pending: Object.fromEntries([...map.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))),
    })}\n`, fsImpl);
  }

  function prune(map, at = now()) {
    let changed = false;
    for (const [id, queuedAt] of map) {
      if (!Number.isFinite(queuedAt) || at - queuedAt > ttlMs) {
        map.delete(id);
        changed = true;
      }
    }
    if (map.size > MAX_PENDING_IDS) {
      const oldestFirst = [...map.entries()].sort((left, right) => left[1] - right[1]);
      for (const [id] of oldestFirst.slice(0, map.size - MAX_PENDING_IDS)) {
        map.delete(id);
        changed = true;
      }
    }
    return changed;
  }

  function pruneRetainedInMemory(at = now()) {
    for (const [id, queuedAt] of retainedInMemory) {
      if (!Number.isFinite(queuedAt) || at - queuedAt > ttlMs) retainedInMemory.delete(id);
    }
    if (retainedInMemory.size > MAX_PENDING_IDS) {
      const oldestFirst = [...retainedInMemory.entries()].sort((left, right) => left[1] - right[1]);
      for (const [id] of oldestFirst.slice(0, retainedInMemory.size - MAX_PENDING_IDS)) {
        retainedInMemory.delete(id);
      }
    }
  }

  function pendingIds() {
    const map = load();
    if (prune(map)) {
      try {
        persist(map);
      } catch (error) {
        log("WARNING", "chat_path.revocation_queue_persist_failed", {
          exception_type: error?.constructor?.name || "Error",
        });
      }
    }
    pruneRetainedInMemory();
    return [...new Set([...map.keys(), ...retainedInMemory.keys()])].sort();
  }

  // Queue the released selections durably before the service is contacted, so
  // a failed or interrupted notification is retried instead of lost.
  function enqueue(attachmentIds) {
    const at = now();
    const ids = (Array.isArray(attachmentIds) ? attachmentIds : [])
      .map((value) => String(value || "").trim())
      .filter(Boolean);
    // Build the next state aside: a failed write must not leave the in-memory
    // cache claiming a queued ID that never reached the disk.
    const next = new Map(load());
    let added = 0;
    for (const id of ids) {
      if (next.has(id)) continue;
      next.set(id, at);
      added += 1;
    }
    prune(next, at);
    if (added) persist(next);
    cache = next;
    // Once the durable queue holds an ID the memory-only copy is redundant.
    for (const id of ids) if (next.has(id)) retainedInMemory.delete(id);
    pruneRetainedInMemory(at);
    return added;
  }

  // Hold a revocation the durable queue could not take but whose local grant
  // still has to go. Nothing here counts as confirmed until the service says so.
  function retain(attachmentIds) {
    const map = load();
    const at = now();
    let added = 0;
    for (const value of Array.isArray(attachmentIds) ? attachmentIds : []) {
      const id = String(value || "").trim();
      if (!id || map.has(id) || retainedInMemory.has(id)) continue;
      retainedInMemory.set(id, at);
      added += 1;
    }
    pruneRetainedInMemory(at);
    return added;
  }

  // A queue that failed once may work again. Anything still held only in memory
  // has to be written back before it is reported to the service: otherwise an
  // exit after a confirmation would leave no durable record of a revocation the
  // service was already told about, and a restart could not replay it.
  function persistRetained(at = now()) {
    if (!retainedInMemory.size) return { persisted: 0, retained: 0 };
    pruneRetainedInMemory(at);
    if (!retainedInMemory.size) return { persisted: 0, retained: 0 };
    const next = new Map(load());
    let added = 0;
    for (const [id, queuedAt] of retainedInMemory) {
      if (next.has(id)) continue;
      next.set(id, queuedAt);
      added += 1;
    }
    prune(next, at);
    try {
      persist(next);
    } catch (error) {
      log("WARNING", "chat_path.revocation_queue_persist_failed", {
        exception_type: error?.constructor?.name || "Error",
        count: retainedInMemory.size,
      });
      return { persisted: 0, retained: retainedInMemory.size };
    }
    cache = next;
    // Every retained ID now has a durable record of its own.
    retainedInMemory.clear();
    return { persisted: added, retained: 0 };
  }

  async function flush({ timeoutMs = 4000 } = {}) {
    // Recovered queue first: a retry that only notifies the service would still
    // lose the record on the next exit.
    persistRetained();
    const ids = pendingIds();
    if (!ids.length) return { confirmed: true, pending: 0 };
    let result;
    try {
      result = await post(ids, { timeoutMs });
    } catch (error) {
      log("WARNING", "chat_path.revocation_unconfirmed", {
        exception_type: error?.constructor?.name || "Error",
        count: ids.length,
      });
      return { confirmed: false, pending: ids.length };
    }
    if (!result?.ok) {
      log("WARNING", "chat_path.revocation_unconfirmed", {
        status: Number(result?.status) || 0,
        count: ids.length,
      });
      return { confirmed: false, pending: ids.length, status: Number(result?.status) || 0 };
    }
    const map = load();
    for (const id of ids) {
      map.delete(id);
      retainedInMemory.delete(id);
    }
    try {
      persist(map);
    } catch (error) {
      // The service already accepted them; a stale durable copy is re-sent on
      // the next flush, which is harmless, so this must not fail the release.
      log("WARNING", "chat_path.revocation_queue_persist_failed", {
        exception_type: error?.constructor?.name || "Error",
        count: ids.length,
      });
    }
    return { confirmed: true, pending: map.size + retainedInMemory.size };
  }

  return {
    enqueue,
    retain,
    persistRetained,
    flush,
    pendingIds,
    get pendingCount() {
      return pendingIds().length;
    },
  };
}

module.exports = { createSelectionRevocationClient };
