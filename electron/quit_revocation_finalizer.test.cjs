"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createSelectionRevocationClient } = require("./selection_revocations.cjs");
const { createSelectionRelease } = require("./selection_release.cjs");
const { installQuitRevocationFinalizer } = require("./quit_revocation_finalizer.cjs");

function setup(t, { writable = false, reply = { ok: false, status: 503 } } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "chat-quit-revocations-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "pending.json");
  const posts = [];
  const client = createSelectionRevocationClient({
    filePath,
    fsImpl: {
      ...fs,
      openSync(...args) {
        if (!writable) throw Object.assign(new Error("queue unavailable"), { code: "EBUSY" });
        return fs.openSync(...args);
      },
    },
    post: async (ids) => {
      posts.push(ids);
      return reply;
    },
  });

  const app = new EventEmitter();
  const window = new EventEmitter();
  const events = [];
  let open = true;
  let attachmentHeld = true;
  const release = createSelectionRelease({
    registry: {
      ownerIds: () => attachmentHeld ? ["sel-a"] : [],
      clearOwner: () => {
        attachmentHeld = false;
        return ["sel-a"];
      },
    },
    revocations: client,
  });
  window.on("closed", () => {
    events.push("closed");
    release.releaseOwner(7);
  });
  app.on("before-quit", () => events.push("before-quit"));
  app.on("quit", () => events.push("quit"));
  app.quit = () => {
    app.emit("before-quit");
    if (open) {
      open = false;
      window.emit("closed");
    }
    events.push("will-quit");
    let prevented = false;
    app.emit("will-quit", { preventDefault() { prevented = true; } });
    if (!prevented) app.emit("quit");
  };

  const prompt = Promise.withResolvers();
  const retry = Promise.withResolvers();
  let prompts = 0;
  installQuitRevocationFinalizer({
    app,
    persistRetained: () => client.persistRetained(),
    flush: (options) => client.flush(options),
    waitForRetry: () => {
      prompts += 1;
      prompt.resolve();
      return retry.promise;
    },
  });

  return {
    app, client, events, posts, prompt, retry,
    get prompts() { return prompts; },
    recoverDisk() { writable = true; },
    restart() {
      return createSelectionRevocationClient({
        filePath,
        post: async () => ({ ok: true, status: 200 }),
      });
    },
    window,
  };
}

test("menu quit saves a revocation produced while closing the window for replay after restart", async (t) => {
  const f = setup(t);
  f.window.on("closed", () => {
    assert.deepEqual(f.client.pendingIds(), ["sel-a"]);
    assert.deepEqual(f.restart().pendingIds(), []);
    f.recoverDisk();
  });

  f.app.quit();
  assert.deepEqual(f.events, ["before-quit", "closed", "will-quit", "quit"]);
  assert.deepEqual(f.posts, []);
  const restarted = f.restart();
  assert.deepEqual(restarted.pendingIds(), ["sel-a"]);
  assert.equal((await restarted.flush()).confirmed, true);
  assert.deepEqual(restarted.pendingIds(), []);
});

test("menu quit waits for the service when the closing window's revocation cannot be saved", async (t) => {
  const f = setup(t, { reply: { ok: true, status: 200 } });
  const quit = once(f.app, "quit");

  f.app.quit();
  assert.deepEqual(f.events, ["before-quit", "closed", "will-quit"]);
  await quit;

  assert.deepEqual(f.posts, [["sel-a"]]);
  assert.equal(f.prompts, 0);
  assert.deepEqual(f.client.pendingIds(), []);
  assert.equal(f.events.filter((event) => event === "quit").length, 1);
});

test("menu quit retains an unsaved and unconfirmed revocation until a user retry can save it", async (t) => {
  const f = setup(t);

  f.app.quit();
  assert.deepEqual(f.events, ["before-quit", "closed", "will-quit"]);
  await f.prompt.promise;
  assert.deepEqual(f.client.pendingIds(), ["sel-a"]);
  assert.deepEqual(f.restart().pendingIds(), []);
  f.app.quit();
  assert.equal(f.events.includes("quit"), false);
  assert.equal(f.prompts, 1);
  assert.deepEqual(f.posts, [["sel-a"]]);

  const quit = once(f.app, "quit");
  f.recoverDisk();
  f.retry.resolve();
  await quit;
  assert.deepEqual(f.restart().pendingIds(), ["sel-a"]);
  assert.equal(f.events.filter((event) => event === "quit").length, 1);
});
