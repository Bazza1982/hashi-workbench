"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const WORKBENCH_ROOT = path.resolve(__dirname, "..");

function read(relativePath) {
  return fs.readFileSync(path.join(WORKBENCH_ROOT, relativePath), "utf8");
}

test("sandboxed preload exposes only the supplied native language list before renderer startup", () => {
  const source = read("electron/preload.cjs");
  function load(argument) {
    let exposed;
    vm.runInNewContext(source, {
      process: { argv: ["electron", ...(argument ? [argument] : [])] },
      require(name) {
        assert.equal(name, "electron");
        return {
          contextBridge: {
            exposeInMainWorld(name, value) {
              if (name === "hashiWorkbench") {
                exposed = value;
              }
            },
          },
          ipcRenderer: {},
        };
      },
    });
    assert.ok(Object.isFrozen(exposed));
    assert.ok(Object.isFrozen(exposed.systemLanguages));
    return Array.from(exposed.systemLanguages);
  }
  const prefix = "--hashi-workbench-system-languages=";
  assert.deepEqual(load(prefix + encodeURIComponent(JSON.stringify(['zh-Hant', 'en-US']))), ['zh-Hant', 'en-US']);
  assert.deepEqual(load(prefix + encodeURIComponent(JSON.stringify(['ja-JP', 42, null]))), ['ja-JP']);
  assert.deepEqual(load(prefix + '%invalid'), []);
  assert.deepEqual(load(prefix + '{}'), []);
  assert.deepEqual(load(), []);
});

test("sandboxed preload exposes narrow frozen hashiDesktop surface", () => {
  let exposedDesktop;
  vm.runInNewContext(read('electron/preload.cjs'), {
    process: { argv: [] },
    require(name) {
      assert.equal(name, 'electron');
      return {
        contextBridge: {
          exposeInMainWorld(name, value) {
            if (name === 'hashiDesktop') exposedDesktop = value;
          },
        },
        ipcRenderer: { invoke: () => Promise.resolve({ ok: true }) },
        webUtils: { getPathForFile: () => '' },
      };
    },
  });
  assert.ok(Object.isFrozen(exposedDesktop));
  assert.deepEqual(Object.keys(exposedDesktop).sort(), ['action', 'getState', 'onState', 'openBrowser', 'setContext', 'setPreferences']);
  for (const fn of Object.values(exposedDesktop)) {
    assert.equal(typeof fn, 'function');
  }
});

test("attachment preload forwards picker choices and accepts dropped native files only", async () => {
  let exposed;
  const calls = [];
  const nativeFile = {};
  const nativeFolder = {};
  const paths = new Map([[nativeFile, '/fixture/report.pdf'], [nativeFolder, '/fixture/folder']]);
  vm.runInNewContext(read('electron/preload.cjs'), {
    process: { argv: [] },
    require(name) {
      assert.equal(name, 'electron');
      return {
        contextBridge: { exposeInMainWorld(name, value) { if (name === 'hashiWorkbench') exposed = value; } },
        ipcRenderer: {
          invoke(channel, payload) {
            calls.push({ channel, payload });
            return Promise.resolve({ ok: true });
          },
        },
        webUtils: {
          getPathForFile(file) {
            if (typeof file !== 'object') throw new TypeError('not a File');
            return paths.get(file) || '';
          },
        },
      };
    },
  });
  const options = { kind: 'folder', title: '新增資料夾…', buttonLabel: '新增' };
  await exposed.selectChatPaths(options);
  assert.equal(calls[0].channel, 'workbench:select-chat-paths');
  assert.equal(calls[0].payload, options);
  assert.equal((await exposed.attachDroppedFiles([nativeFile, nativeFolder])).ok, true);
  assert.equal(calls[1].channel, 'workbench:drop-chat-paths');
  assert.deepEqual(Array.from(calls[1].payload), ['/fixture/report.pdf', '/fixture/folder']);
  for (const files of [[], Array(17).fill(nativeFile), ['/arbitrary/path'], [{}], [nativeFile, {}]]) {
    assert.equal((await exposed.attachDroppedFiles(files)).ok, false);
  }
  assert.equal(calls.length, 2, 'invalid or virtual files must never reach native path registration');
});

test("Workbench package manifest and Start Workbench icon digest stay valid", () => {
  const packageJson = JSON.parse(read("package.json"));
  assert.equal(packageJson.productName, "HASHI Workbench");
  assert.equal(packageJson.main, "electron/main.cjs");
  assert.equal(packageJson.private, true);

  const manifest = JSON.parse(read("electron/icon-manifest.json"));
  const sourceShellIcon = fs.readFileSync(path.join(WORKBENCH_ROOT, "electron", "icon.ico"));
  const expected = manifest.files.find((entry) => entry.file === "icon.ico");
  const digest = crypto.createHash("sha256").update(sourceShellIcon).digest("hex");
  assert.equal(manifest.asset_id, "hashi-workbench-v2-icon-v1");
  assert.ok(expected, "repository icon manifest must describe the Workbench ICO");
  assert.equal(digest, expected.sha256);
});
