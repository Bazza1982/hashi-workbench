"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createSelectionRevocationClient } = require("./selection_revocations.cjs");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "chat-selection-revocations-"));
}

test("a release is only confirmed after the service accepted it", async () => {
  const dir = tempDir();
  try {
    const filePath = path.join(dir, "pending.json");
    const posts = [];
    const client = createSelectionRevocationClient({
      filePath,
      post: async (ids) => {
        posts.push([...ids]);
        return { ok: true, status: 200 };
      },
    });

    assert.equal(client.enqueue(["b-selection", "a-selection", "a-selection"]), 2);
    assert.deepEqual(client.pendingIds(), ["a-selection", "b-selection"]);
    // The queue is durable before the service is contacted.
    const stored = JSON.parse(fs.readFileSync(filePath, "utf8"));
    assert.deepEqual(Object.keys(stored.pending).sort(), ["a-selection", "b-selection"]);

    const result = await client.flush();
    assert.equal(result.confirmed, true);
    assert.equal(result.pending, 0);
    assert.deepEqual(posts, [["a-selection", "b-selection"]]);
    assert.deepEqual(client.pendingIds(), []);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(filePath, "utf8")).pending), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an unconfirmed release stays queued and is retried after a restart", async () => {
  const dir = tempDir();
  try {
    const filePath = path.join(dir, "pending.json");
    const failing = createSelectionRevocationClient({
      filePath,
      post: async () => ({ ok: false, status: 503 }),
    });
    failing.enqueue(["release-me"]);
    const failed = await failing.flush();
    assert.equal(failed.confirmed, false);
    assert.equal(failed.status, 503);
    assert.deepEqual(failing.pendingIds(), ["release-me"]);

    const throwing = createSelectionRevocationClient({
      filePath,
      post: async () => { throw new Error("service unreachable"); },
    });
    assert.equal((await throwing.flush()).confirmed, false);
    assert.deepEqual(throwing.pendingIds(), ["release-me"]);

    // A new process reads the same queue and delivers it once the service is back.
    const delivered = [];
    const restarted = createSelectionRevocationClient({
      filePath,
      post: async (ids) => {
        delivered.push([...ids]);
        return { ok: true, status: 200 };
      },
    });
    assert.deepEqual(restarted.pendingIds(), ["release-me"]);
    const confirmed = await restarted.flush();
    assert.equal(confirmed.confirmed, true);
    assert.deepEqual(delivered, [["release-me"]]);
    assert.deepEqual(restarted.pendingIds(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a retained revocation stays deliverable when the queue cannot be written", async () => {
  const dir = tempDir();
  try {
    const filePath = path.join(dir, "pending.json");
    const brokenFs = { ...fs, openSync: () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); } };
    const delivered = [];
    const client = createSelectionRevocationClient({
      filePath,
      fsImpl: brokenFs,
      post: async (ids) => {
        delivered.push([...ids]);
        return { ok: true, status: 200 };
      },
    });

    assert.equal(client.retain(["sel-a", "sel-a"]), 1);
    assert.deepEqual(client.pendingIds(), ["sel-a"]);
    assert.equal(client.pendingCount, 1);

    const result = await client.flush();
    assert.equal(result.confirmed, true);
    assert.deepEqual(delivered, [["sel-a"]]);
    assert.deepEqual(client.pendingIds(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A queue that failed once may become writable again; the file system stand-in
// can be switched from failing to working without building a new client.
function toggledFs(state) {
  return {
    ...fs,
    openSync(...args) {
      if (state.fail) throw Object.assign(new Error("denied"), { code: "EACCES" });
      return fs.openSync(...args);
    },
  };
}

test("a revocation the queue could not take is written back before it is reported", async () => {
  const dir = tempDir();
  try {
    const filePath = path.join(dir, "pending.json");
    const state = { fail: true };
    let queuedAtPost = null;
    const client = createSelectionRevocationClient({
      filePath,
      fsImpl: toggledFs(state),
      post: async () => {
        queuedAtPost = Object.keys(JSON.parse(fs.readFileSync(filePath, "utf8")).pending);
        return { ok: true, status: 200 };
      },
    });

    assert.equal(client.retain(["sel-a"]), 1);
    state.fail = false;

    const result = await client.flush();
    assert.equal(result.confirmed, true);
    // The retry must not just notify: the durable record has to exist first.
    assert.deepEqual(queuedAtPost, ["sel-a"]);
    assert.deepEqual(client.pendingIds(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an in-memory revocation survives an exit once the queue is writable", async () => {
  const dir = tempDir();
  try {
    const filePath = path.join(dir, "pending.json");
    const state = { fail: true };
    const client = createSelectionRevocationClient({
      filePath,
      fsImpl: toggledFs(state),
      post: async () => ({ ok: false, status: 503 }),
    });
    client.retain(["sel-b", "sel-a"]);
    state.fail = false;

    // The quit path: a synchronous write, no service call, nothing to await.
    assert.deepEqual(client.persistRetained(), { persisted: 2, retained: 0 });
    assert.deepEqual(client.pendingIds(), ["sel-a", "sel-b"]);

    const delivered = [];
    const restarted = createSelectionRevocationClient({
      filePath,
      post: async (ids) => { delivered.push([...ids]); return { ok: true, status: 200 }; },
    });
    assert.deepEqual(restarted.pendingIds(), ["sel-a", "sel-b"]);
    assert.equal((await restarted.flush()).confirmed, true);
    assert.deepEqual(delivered, [["sel-a", "sel-b"]]);
    assert.deepEqual(restarted.pendingIds(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an exit that still cannot write reports the revocation as unconfirmed", async () => {
  const dir = tempDir();
  try {
    const filePath = path.join(dir, "pending.json");
    const state = { fail: true };
    const client = createSelectionRevocationClient({
      filePath,
      fsImpl: toggledFs(state),
      post: async () => ({ ok: true, status: 200 }),
    });
    client.retain(["sel-a"]);

    assert.deepEqual(client.persistRetained(), { persisted: 0, retained: 1 });
    // Still not confirmed, still counted as waiting — never reported as done.
    assert.deepEqual(client.pendingIds(), ["sel-a"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("queued releases older than the selection lifetime are dropped", async () => {
  const dir = tempDir();
  try {
    const filePath = path.join(dir, "pending.json");
    let clock = 1_000_000;
    const client = createSelectionRevocationClient({
      filePath,
      now: () => clock,
      post: async () => ({ ok: true, status: 200 }),
    });
    client.enqueue(["old-selection"]);
    clock += 4 * 60 * 60 * 1000 + 1;
    assert.deepEqual(client.pendingIds(), []);
    const result = await client.flush();
    assert.equal(result.confirmed, true);
    assert.equal(result.pending, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
