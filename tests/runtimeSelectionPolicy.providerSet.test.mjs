import test from "node:test";
import assert from "node:assert/strict";
import { applyRuntimeSelection } from "../src/features/workbench-runtime/runtimeSelectionPolicy.js";

function harness(state, onCommand) {
  const commands = [];
  return {
    commands,
    readConfiguration: async () => ({ ...state }),
    executeCommand: async (command) => {
      commands.push(command);
      if (onCommand) onCommand(command, state);
    },
    isCurrent: () => true,
  };
}

test("two Providers that differ only by the adapter suffix keep their own identity", async () => {
  const state = { engine: "her-v3", provider: "openai-compatible", model: "gpt-a", effort: "low" };
  const h = harness(state, (command, s) => {
    if (command === "/provider openai-compatible-api") s.provider = "openai-compatible-api";
    if (command === "/model gpt-x") s.model = "gpt-x";
  });
  await applyRuntimeSelection({
    target: {
      engine: "her-v3", provider: "openai-compatible-api", model: "gpt-x",
      providers: ["openai-compatible", "openai-compatible-api"],
    },
    ...h,
  });
  assert.deepEqual(h.commands, ["/provider openai-compatible-api", "/model gpt-x"]);
});

test("a runtime that keeps the old Provider is never reported as confirmed", async () => {
  const state = { engine: "her-v3", provider: "openai-compatible", model: "gpt-a", effort: "low" };
  const h = harness(state, (command, s) => { if (command === "/model gpt-x") s.model = "gpt-x"; });
  await assert.rejects(
    applyRuntimeSelection({
      target: {
        engine: "her-v3", provider: "openai-compatible-api", model: "gpt-x",
        providers: ["openai-compatible", "openai-compatible-api"],
      },
      ...h,
    }),
    (error) => String(error.code || "").startsWith("runtime_configuration"),
  );
  assert.ok(h.commands.includes("/provider openai-compatible-api"));
});

test("the documented alias still folds when it is the only configured Provider", async () => {
  const state = { engine: "her-v3", provider: "openai-compatible", model: "gpt-a", effort: "low" };
  const h = harness(state, (command, s) => { if (command === "/model gpt-x") s.model = "gpt-x"; });
  await applyRuntimeSelection({
    target: {
      engine: "her-v3", provider: "openai-compatible-api", model: "gpt-x",
      providers: ["openai-compatible-api"],
    },
    ...h,
  });
  assert.deepEqual(h.commands, ["/model gpt-x"]);
});
