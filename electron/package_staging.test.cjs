"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const ROOT = path.resolve(__dirname, "..");
const stageSource = fs.readFileSync(path.join(ROOT, "electron", "package.cjs"), "utf8");
const mainSource = fs.readFileSync(path.join(ROOT, "electron", "main.cjs"), "utf8");

function stagedFiles() {
  const names = new Set();
  for (const match of stageSource.matchAll(/copyFile\(path\.join\(__dirname,\s*"([^"]+)"\)/gu)) names.add(match[1]);
  return names;
}

function stagedDirectories() {
  const names = new Set();
  for (const match of stageSource.matchAll(/copyDirectory(?:Filtered)?\(\s*\n?\s*path\.join\(__dirname,\s*"([^"]+)"\)/gu)) {
    names.add(match[1]);
  }
  return names;
}

function mainRequires() {
  const names = new Set();
  for (const match of mainSource.matchAll(/require\("\.\/([^"]+)"\)/gu)) names.add(match[1]);
  return names;
}

test("every module the packaged main requires is staged into the app", () => {
  const files = stagedFiles();
  const directories = stagedDirectories();
  const missing = [];
  for (const required of mainRequires()) {
    const head = required.split("/")[0];
    const staged = required.includes("/") ? directories.has(head) : files.has(head);
    if (!staged) missing.push(required);
  }
  assert.deepEqual(missing, [], "package.cjs must stage: " + missing.join(", "));
});

test("every staged entry exists in the repository", () => {
  for (const name of stagedFiles()) {
    assert.ok(fs.existsSync(path.join(ROOT, "electron", name)), "electron/" + name + " is missing");
  }
  for (const name of stagedDirectories()) {
    assert.ok(fs.statSync(path.join(ROOT, "electron", name)).isDirectory(), "electron/" + name + " is not a directory");
  }
});
