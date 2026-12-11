"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createSelectionRelease } = require("./selection_release.cjs");
const { createSelectionRevocationClient } = require("./selection_revocations.cjs");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "chat-selection-release-"));
}

// Minimal stand-in for the native selection registry: only the calls the
// release path is allowed to make.
function fakeRegistry(ownerId, ids) {
  const records = new Map(ids.map((id) => [id, { owner_id: ownerId }]));
  const observed = { releasedAt: [], clearedAt: [] };
  return {
    records,
    observed,
    onRelease: null,
    onClearOwner: null,
    ownedIds(requested, owner) {
      const owned = [];
      for (const raw of Array.isArray(requested) ? requested : []) {
        const id = String(raw || "");
        const record = records.get(id);
        if (record && record.owner_id === owner && !owned.includes(id)) owned.push(id);
      }
      return owned;
    },
    ownerIds(owner) {
      return [...records.entries()].filter(([, record]) => record.owner_id === owner).map(([id]) => id);
    },
    release(requested, owner) {
      const released = [];
      for (const raw of Array.isArray(requested) ? requested : []) {
        const id = String(raw || "");
        const record = records.get(id);
        if (record && record.owner_id === owner) {
          records.delete(id);
          released.push(id);
        }
      }
      this.onRelease?.(released);
      return released;
    },
    clearOwner(owner) {
      const released = [];
      for (const [id, record] of records.entries()) {
        if (record.owner_id === owner) {
          records.delete(id);
          released.push(id);
        }
      }
      this.onClearOwner?.(released);
      return released;
    },
  };
}

function readingClient(filePath, { post }) {
  return createSelectionRevocationClient({ filePath, post });
}

test("the durable revocation is written before the local grant is dropped", async () => {
  const dir = tempDir();
  try {
    const filePath = path.join(dir, "pending.json");
    const registry = fakeRegistry("4242", ["sel-a"]);
    const revocations = readingClient(filePath, { post: async () => ({ ok: true, status: 200 }) });
    let queueAtRelease = null;
    registry.onRelease = () => {
      queueAtRelease = Object.keys(JSON.parse(fs.readFileSync(filePath, "utf8")).pending);
    };

    const result = await createSelectionRelease({ registry, revocations })
      .release(["sel-a"], "4242");

    assert.deepEqual(queueAtRelease, ["sel-a"]);
    assert.deepEqual(result, {
      ok: true, released: 1, revoked: 1, revocation_confirmed: true, pending: 0,
    });
    assert.equal(registry.records.size, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a queue write failure keeps the selection so the release can be retried", async () => {
  const dir = tempDir();
  try {
    const filePath = path.join(dir, "pending.json");
    const registry = fakeRegistry("4242", ["sel-a"]);
    const brokenFs = { ...fs, openSync: () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); } };
    const broken = createSelectionRevocationClient({
      filePath,
      fsImpl: brokenFs,
      post: async () => ({ ok: true, status: 200 }),
    });
    const logged = [];

    const failed = await createSelectionRelease({
      registry,
      revocations: broken,
      log: (level, event) => logged.push([level, event]),
    }).release(["sel-a"], "4242");

    assert.equal(failed.ok, false);
    assert.equal(failed.error_code, "attachment_revocation_persist_failed");
    assert.equal(failed.retryable, true);
    assert.equal(failed.revoked, 0);
    assert.equal(failed.revocation_confirmed, false);
    // Nothing was lost: the grant is still held, so the caller can try again.
    assert.deepEqual([...registry.records.keys()], ["sel-a"]);
    assert.deepEqual(logged, [["WARNING", "chat_path.revocation_enqueue_failed"]]);

    const delivered = [];
    const healthy = createSelectionRevocationClient({
      filePath,
      post: async (ids) => { delivered.push([...ids]); return { ok: true, status: 200 }; },
    });
    const retried = await createSelectionRelease({ registry, revocations: healthy })
      .release(["sel-a"], "4242");
    assert.equal(retried.revoked, 1);
    assert.equal(retried.revocation_confirmed, true);
    assert.deepEqual(delivered, [["sel-a"]]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a revocation the service did not confirm is not reported as revoked", async () => {
  const dir = tempDir();
  try {
    const filePath = path.join(dir, "pending.json");
    const registry = fakeRegistry("4242", ["sel-a", "sel-b"]);
    const unconfirmed = [];
    const refused = createSelectionRevocationClient({
      filePath,
      post: async () => ({ ok: false, status: 503 }),
    });

    const result = await createSelectionRelease({
      registry,
      revocations: refused,
      onUnconfirmed: () => unconfirmed.push("retry"),
    }).release(["sel-a", "sel-b"], "4242");

    assert.equal(result.ok, true);
    assert.equal(result.released, 2);
    assert.equal(result.revoked, 0);
    assert.equal(result.revocation_confirmed, false);
    assert.equal(result.pending, 2);
    assert.deepEqual(unconfirmed, ["retry"]);
    // The release is still queued on disk, so a restart can deliver it.
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(filePath, "utf8")).pending), ["sel-a", "sel-b"]);

    const delivered = [];
    const restarted = createSelectionRevocationClient({
      filePath,
      post: async (ids) => { delivered.push([...ids]); return { ok: true, status: 200 }; },
    });
    // The queue is what a restart replays; the scheduled retry flushes it.
    assert.deepEqual(restarted.pendingIds(), ["sel-a", "sel-b"]);
    const replay = await restarted.flush();
    assert.equal(replay.confirmed, true);
    assert.deepEqual(delivered, [["sel-a", "sel-b"]]);
    assert.deepEqual(restarted.pendingIds(), []);
    // Nothing is held locally any more, so a later release has nothing to report.
    const releasedAgain = await createSelectionRelease({ registry, revocations: restarted })
      .release(["sel-a", "sel-b"], "4242");
    assert.equal(releasedAgain.released, 0);
    assert.equal(releasedAgain.revocation_confirmed, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a repeated release reports the real state of a revocation still waiting for the service", async () => {
  const dir = tempDir();
  try {
    const filePath = path.join(dir, "pending.json");
    // The grant is already gone: this is the second release of the same choice.
    const registry = fakeRegistry("4242", []);
    let accept = false;
    const delivered = [];
    const revocations = createSelectionRevocationClient({
      filePath,
      post: async (ids) => {
        delivered.push([...ids]);
        return accept ? { ok: true, status: 200 } : { ok: false, status: 503 };
      },
    });
    revocations.enqueue(["sel-a"]);
    const retries = [];
    const release = createSelectionRelease({
      registry,
      revocations,
      onUnconfirmed: () => retries.push("retry"),
    });

    const first = await release.release(["sel-a"], "4242");
    assert.equal(first.released, 0);
    assert.equal(first.revoked, 0);
    assert.equal(first.revocation_confirmed, false);
    assert.equal(first.ok, false);
    assert.equal(first.error_code, "attachment_revocation_unconfirmed");
    assert.equal(first.pending, 1);
    assert.deepEqual(retries, ["retry"]);

    accept = true;
    const second = await release.release(["sel-a"], "4242");
    assert.equal(second.ok, true);
    assert.equal(second.revoked, 1);
    assert.equal(second.revocation_confirmed, true);
    assert.equal(second.pending, 0);
    assert.deepEqual(delivered, [["sel-a"], ["sel-a"]]);
    assert.deepEqual(revocations.pendingIds(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("closing a window queues its selections before dropping the grants", async () => {
  const dir = tempDir();
  try {
    const filePath = path.join(dir, "pending.json");
    const registry = fakeRegistry("4242", ["sel-a", "sel-b"]);
    const revocations = readingClient(filePath, { post: async () => ({ ok: true, status: 200 }) });
    let queueAtClear = null;
    registry.onClearOwner = () => {
      queueAtClear = Object.keys(JSON.parse(fs.readFileSync(filePath, "utf8")).pending);
    };

    const closed = createSelectionRelease({ registry, revocations }).releaseOwner("4242");
    assert.deepEqual(queueAtClear, ["sel-a", "sel-b"]);
    assert.deepEqual(closed.released, ["sel-a", "sel-b"]);
    assert.equal(registry.records.size, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a window close whose queue write fails keeps the revocation retryable", async () => {
  const dir = tempDir();
  try {
    const filePath = path.join(dir, "pending.json");
    const registry = fakeRegistry("4242", ["sel-a"]);
    const brokenFs = { ...fs, openSync: () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); } };
    const delivered = [];
    const revoked = createSelectionRevocationClient({
      filePath,
      fsImpl: brokenFs,
      post: async (ids) => { delivered.push([...ids]); return { ok: true, status: 200 }; },
    });
    const logged = [];

    const closed = createSelectionRelease({
      registry,
      revocations: revoked,
      log: (level, event) => logged.push([level, event]),
    }).releaseOwner("4242");

    // A closed window must not leave a grant behind for a reused renderer id.
    assert.deepEqual(closed.released, ["sel-a"]);
    assert.equal(registry.records.size, 0);
    assert.deepEqual(logged, [["WARNING", "chat_path.revocation_enqueue_failed"]]);
    // Dropping the grant must not drop the revocation with it: the ID is still
    // waiting, still deliverable, and explicitly not confirmed.
    assert.equal(closed.retained, 1);
    assert.equal(closed.durable, false);
    assert.deepEqual(revoked.pendingIds(), ["sel-a"]);

    const flush = await revoked.flush();
    assert.equal(flush.confirmed, true);
    assert.deepEqual(delivered, [["sel-a"]]);
    assert.deepEqual(revoked.pendingIds(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a close that could not queue, followed by an exit, still leaves the revocation recoverable", async () => {
  const dir = tempDir();
  try {
    const filePath = path.join(dir, "pending.json");
    const registry = fakeRegistry("4242", ["sel-a"]);
    const state = { fail: true };
    const toggledFs = {
      ...fs,
      openSync(...args) {
        if (state.fail) throw Object.assign(new Error("denied"), { code: "EACCES" });
        return fs.openSync(...args);
      },
    };
    const client = createSelectionRevocationClient({
      filePath,
      fsImpl: toggledFs,
      post: async () => ({ ok: false, status: 503 }),
    });

    const closed = createSelectionRelease({ registry, revocations: client }).releaseOwner("4242");
    assert.equal(closed.durable, false);
    assert.deepEqual(client.pendingIds(), ["sel-a"]);

    // Normal exit: what only lived in memory is written down synchronously.
    state.fail = false;
    assert.deepEqual(client.persistRetained(), { persisted: 1, retained: 0 });

    // The next start replays the durable queue and the service now accepts it.
    const delivered = [];
    const restarted = createSelectionRevocationClient({
      filePath,
      post: async (ids) => { delivered.push([...ids]); return { ok: true, status: 200 }; },
    });
    assert.deepEqual(restarted.pendingIds(), ["sel-a"]);
    assert.equal((await restarted.flush()).confirmed, true);
    assert.deepEqual(delivered, [["sel-a"]]);
    assert.deepEqual(restarted.pendingIds(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
