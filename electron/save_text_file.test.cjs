"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");

const {
  normalizeSuggestedName,
  normalizeDestination,
  saveWorkbenchTextFile,
  validateTextPayload,
} = require("./save_text_file.cjs");

test("native export strips path input and accepts only HASHI package suffixes", async () => {
  assert.equal(
    normalizeSuggestedName("C:\\secret\\Review.hashi-bluebox.json"),
    "Review.hashi-bluebox.json",
  );
  assert.equal(validateTextPayload({ filename: "x.exe", text: "{}" }).filename, "x.exe.hashi-bluebox.json");

  const writes = [];
  const result = await saveWorkbenchTextFile({
    filename: "Review.hashi-bluebox.json",
    text: "{\"ok\":true}\n",
  }, {
    parentWindow: {},
    electronDialog: {
      showSaveDialog: async () => ({
        canceled: false,
        filePath: "/chosen/Review.hashi-bluebox.json",
      }),
    },
    fsImpl: {
      writeFileSync(...args) { writes.push(args); },
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.filename, "Review.hashi-bluebox.json");
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], path.resolve("/chosen/Review.hashi-bluebox.json"));
});

test("native export reports cancellation without writing", async () => {
  let wrote = false;
  const result = await saveWorkbenchTextFile({
    filename: "Review.hashibluebox",
    text: "{}",
  }, {
    parentWindow: {},
    electronDialog: { showSaveDialog: async () => ({ canceled: true }) },
    fsImpl: { writeFileSync() { wrote = true; } },
  });
  assert.equal(result.canceled, true);
  assert.equal(wrote, false);
});

test("native export preserves the selected folder and enforces the package suffix", async () => {
  assert.equal(
    normalizeDestination("/chosen/Review.json", "bluebox"),
    path.resolve("/chosen/Review.hashi-bluebox.json"),
  );
  const writes = [];
  const result = await saveWorkbenchTextFile({
    filename: "Review.hashi-bluebox.json",
    text: "{}",
  }, {
    parentWindow: {},
    electronDialog: {
      showSaveDialog: async () => ({ canceled: false, filePath: "/chosen/Review.txt" }),
    },
    fsImpl: { writeFileSync(...args) { writes.push(args); } },
  });
  assert.equal(result.ok, true);
  assert.equal(result.filename, "Review.txt.hashi-bluebox.json");
  assert.equal(writes[0][0], path.resolve("/chosen/Review.txt.hashi-bluebox.json"));
});
