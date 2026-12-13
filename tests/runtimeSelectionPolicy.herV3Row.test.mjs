import test from "node:test";
import assert from "node:assert/strict";
import {
  applyRuntimeSelection, runtimeConfigurationFromAgent,
} from "../src/features/workbench-runtime/runtimeSelectionPolicy.js";

// The live Workbench projection serves the authorised row as `her-v3`, not only
// as `her-v2`. Both carry the configured Provider id, and that id is the only
// thing that separates two Providers sharing one adapter.
function herAgent(providerLabel, { model = "gpt-old", effort = "low" } = {}) {
  const agent = {
    active_backend: "her-v3",
    provider: "openai-compatible",
    model,
    presentation_status: { effort },
  };
  if (providerLabel) {
    agent.allowed_backends = [{
      engine: "her-v3", provider: "openai-compatible", provider_id: providerLabel, model, effort,
    }];
  }
  return agent;
}

function harness(agent, onCommand) {
  const commands = [];
  return {
    commands,
    readConfiguration: async () => runtimeConfigurationFromAgent(agent, { engine: "her-v3" }),
    executeCommand: async (command) => {
      commands.push(command);
      if (onCommand) onCommand(command, agent);
      return { ok: true };
    },
    isCurrent: () => true,
  };
}

const bothConfigured = ["openai-compatible", "openai-compatible-api"];

test("the her-v3 projection exposes the configured id", () => {
  const configuration = runtimeConfigurationFromAgent(herAgent("openai-compatible-api"), { engine: "her-v3" });
  assert.equal(configuration.provider_id, "openai-compatible-api");
  assert.equal(configuration.provider, "openai-compatible");
});

test("a model of the other shared-adapter Provider is preceded by /provider", async () => {
  const agent = herAgent("openai-compatible");
  const h = harness(agent, (command, row) => {
    if (command === "/provider openai-compatible-api") row.allowed_backends[0].provider_id = "openai-compatible-api";
    if (command === "/model gpt-x") { row.model = "gpt-x"; row.allowed_backends[0].model = "gpt-x"; }
  });

  const result = await applyRuntimeSelection({
    ...h,
    target: { engine: "her-v3", provider: "openai-compatible-api", model: "gpt-x", providers: bothConfigured },
  });

  assert.deepEqual(h.commands, ["/provider openai-compatible-api", "/model gpt-x"]);
  assert.equal(result.runtimeConfiguration.provider_id, "openai-compatible-api");
});

test("switching back to the other shared-adapter Provider also re-sends /provider", async () => {
  const agent = herAgent("openai-compatible-api");
  const h = harness(agent, (command, row) => {
    if (command === "/provider openai-compatible") row.allowed_backends[0].provider_id = "openai-compatible";
    if (command === "/model gpt-y") { row.model = "gpt-y"; row.allowed_backends[0].model = "gpt-y"; }
  });

  const result = await applyRuntimeSelection({
    ...h,
    target: { engine: "her-v3", provider: "openai-compatible", model: "gpt-y", providers: bothConfigured },
  });

  assert.equal(h.commands[0], "/provider openai-compatible");
  assert.deepEqual(h.commands, ["/provider openai-compatible", "/model gpt-y"]);
  assert.equal(result.runtimeConfiguration.provider_id, "openai-compatible");
});

test("a runtime that never lands the id rejects the switch instead of using the public name", async () => {
  const agent = herAgent("openai-compatible");
  const h = harness(agent); // the /provider write never lands

  await assert.rejects(
    () => applyRuntimeSelection({
      ...h,
      target: { engine: "her-v3", provider: "openai-compatible-api", model: "gpt-x", providers: bothConfigured },
    }),
    (error) => error.code === "runtime_configuration_not_applied",
  );
  assert.ok(!h.commands.includes("/model gpt-x"), "no model may be sent to the old Provider");
});

test("the already-selected Provider is not re-sent", async () => {
  const agent = herAgent("openai-compatible-api");
  const h = harness(agent);

  await applyRuntimeSelection({
    ...h,
    target: { engine: "her-v3", provider: "openai-compatible-api", model: "gpt-old", providers: bothConfigured },
  });

  assert.deepEqual(h.commands, []);
});
