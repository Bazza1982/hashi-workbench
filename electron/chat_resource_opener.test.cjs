"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { openChatResource } = require("./chat_resource_opener.cjs");

test("local chat resources are verified before Electron opens them", async (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hashi-workbench-resource-"));
  context.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const target = path.join(root, "little-calm-game.html");
  fs.writeFileSync(target, "<!doctype html><title>Little Calm</title>\n", "utf8");
  const opened = [];
  const result = await openChatResource({ target }, {
    electronShell: { openPath: async (value) => { opened.push(value); return ""; } },
  });
  assert.deepEqual(result, { ok: true, kind: "file" });
  assert.deepEqual(opened, [target]);
});

test("missing and non-local resources fail without invoking Electron", async () => {
  let calls = 0;
  const electronShell = { openPath: async () => { calls += 1; return ""; } };
  const missing = await openChatResource("/definitely/missing/hashi-resource", { electronShell });
  const remote = await openChatResource("https://example.com/", { electronShell });
  assert.equal(missing.ok, false);
  assert.equal(missing.error_code, "resource_not_found");
  assert.deepEqual(remote, { ok: false, error_code: "resource_target_invalid" });
  assert.equal(calls, 0);
});
