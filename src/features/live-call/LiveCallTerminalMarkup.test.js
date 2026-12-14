import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadJsxModule } from "../../../tests/helpers/jsx_loader.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const src = rel => readFileSync(join(here, "..", rel), "utf8");

let LiveCallCard, liveCallText;
test.before(async () => {
  ({ LiveCallCard } = await loadJsxModule({
    fromUrl: import.meta.url,
    contents: "export { LiveCallCard } from './LiveCallUI.jsx';",
  }));
  ({ liveCallText } = await import("./liveCallText.js"));
});

const row = { key: "f1", speaker: "agent", text: "hello there", start_ms: 0, end_ms: 1000, durable: false };

function projection(overrides = {}) {
  return {
    scope: { call_id: "call-1", agent_id: "agent-1" },
    revision: 3,
    phase: "ended",
    failureKind: "",
    phone: {},
    usage: {},
    actions: [],
    fragments: { f1: row },
    ...overrides,
  };
}

const markup = p => renderToStaticMarkup(React.createElement(LiveCallCard, { projection: p, displayName: "Agent One", language: "en" }));

test("a caption that was never confirmed keeps its words but loses the in-progress marker once the call ended", () => {
  const t = liveCallText("en");
  const ended = markup(projection());
  assert.ok(ended.includes("hello there"), "the text of the row stays on screen");
  assert.ok(!ended.includes(t.pending), "no pending marker survives the terminal state");

  const preview = { ...row, previewObservedAtMs: Date.now() };
  const live = markup(projection({ phase: "active", fragments: { f1: preview } }));
  assert.ok(live.includes(t.pending), "a preview still being confirmed says it is syncing while the call runs");
});

test("the background hint shows only while a task is still running", () => {
  const t = liveCallText("en");
  const running = markup(projection({ phase: "ended", actions: [{ id: "task-1", status: "running", summary: "build" }] }));
  assert.ok(running.includes("live-call-background"), "the hint node is rendered for a running task");
  assert.ok(running.includes(t.background), "the hint keeps the agreed wording");

  const idle = markup(projection({ phase: "ended", actions: [] }));
  assert.ok(!idle.includes("live-call-background"), "no hint when nothing is running");

  const done = markup(projection({ phase: "ended", actions: [{ id: "task-1", status: "verified", summary: "build" }] }));
  assert.ok(!done.includes("live-call-background"), "a finished task does not ask to keep the call open");

  const queued = markup(projection({ phase: "ended", actions: [{ id: "task-1", status: "accepted", summary: "build" }] }));
  assert.ok(!queued.includes("live-call-background"), "an accepted but not yet running task stays quiet");

  const unsure = markup(projection({ phase: "ended", actions: [{ id: "task-1", status: "unknown", summary: "build" }] }));
  assert.ok(!unsure.includes("live-call-background"), "only a task the host calls running keeps the hint");
});

test("the drag handle no longer points at a removed description node", () => {
  const handle = markup(projection({ phase: "active" }));
  assert.ok(!handle.includes("aria-describedby"), "the handle carries no dangling reference");
  assert.ok(!src("live-call/LiveCallUI.jsx").includes("moveHelpId"), "the unused id is gone from the source");
});

test("removed copy nodes left no dangling aria reference or empty paragraph", () => {
  const setup = src("translate/TranslationSetup.jsx");
  assert.ok(!setup.includes("descriptionId"), "TranslationSetup drops the removed description reference");
  const service = src("call/ServiceSetup.jsx");
  assert.ok(!service.includes("{t.scope}"), "ServiceSetup no longer renders the deleted scope copy");
});

test("an unconfirmed caption never claims it is still syncing, even while the call runs", () => {
  const t = liveCallText("en");
  const unconfirmedRow = { ...row, unconfirmed: true };
  const live = markup(projection({ phase: "active", fragments: { f1: unconfirmedRow } }));
  assert.ok(live.includes("hello there"), "the words stay on screen");
  assert.ok(!live.includes(t.pending), "an unconfirmed row drops the in-progress marker");
});
