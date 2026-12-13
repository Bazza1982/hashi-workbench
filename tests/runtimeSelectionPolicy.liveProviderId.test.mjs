import test from "node:test";
import assert from "node:assert/strict";
import { workbenchConfigAgent } from "../server/agents.js";
import {
  applyRuntimeSelection, runtimeConfigurationFromAgent,
} from "../src/features/workbench-runtime/runtimeSelectionPolicy.js";

// The HASHI source row has a public adapter name and a separate configured id.
// Tests can exercise this legacy shape directly or through the server projection.
function herAgent(providerId, { model = "gpt-old", effort = "low" } = {}) {
  const agent = {
    active_backend: "her-v3",
    provider: "openai-compatible",
    model,
    presentation_status: { effort },
  };
  if (providerId) {
    agent.allowed_backends = [{
      engine: "her-v2", provider: "openai-compatible", provider_id: providerId, model, effort,
    }];
  }
  return agent;
}

function harness(agent, onCommand, project = agent => agent) {
  const commands = [];
  return {
    commands,
    readConfiguration: async () => runtimeConfigurationFromAgent(project(agent), { engine: "her-v3" }),
    executeCommand: async (command) => {
      commands.push(command);
      if (onCommand) onCommand(command, agent);
      return { ok: true };
    },
    isCurrent: () => true,
  };
}

const bothConfigured = ["openai-compatible", "openai-compatible-api"];

test("the explicit configured id confirms the switch and lets the model through", async () => {
  const agent = herAgent("openai-compatible");
  const h = harness(agent, (command, row) => {
    if (command === "/provider openai-compatible-api") {
      row.allowed_backends[0].provider_id = "openai-compatible-api";
    }
    if (command === "/model gpt-x") { row.model = "gpt-x"; row.allowed_backends[0].model = "gpt-x"; }
  });
  const before = agent.provider;

  const result = await applyRuntimeSelection({
    ...h,
    target: { engine: "her-v3", provider: "openai-compatible-api", model: "gpt-x", providers: bothConfigured },
  });

  assert.deepEqual(h.commands, ["/provider openai-compatible-api", "/model gpt-x"]);
  // HASHI keeps answering the adapter name; only the configured id moves.
  assert.equal(agent.provider, before);
  assert.equal(result.runtimeConfiguration.provider, "openai-compatible");
  assert.equal(result.runtimeConfiguration.provider_id, "openai-compatible-api");
});

test("a runtime that keeps the old configured id rejects the switch and sends no model", async () => {
  const agent = herAgent("openai-compatible");
  const h = harness(agent); // the /provider write never lands

  await assert.rejects(
    applyRuntimeSelection({
      ...h,
      target: { engine: "her-v3", provider: "openai-compatible-api", model: "gpt-x", providers: bothConfigured },
    }),
    (error) => error.code === "runtime_configuration_not_applied",
  );
  assert.deepEqual(h.commands, ["/provider openai-compatible-api"]);
  assert.equal(agent.model, "gpt-old");
});

for (const [from, to] of [bothConfigured, [...bothConfigured].reverse()]) {
  test(`projected HERV3 confirms ${from} → ${to} only by configured id`, async () => {
    const agent = herAgent(from);
    const h = harness(agent, (command, row) => {
      if (command === `/provider ${to}`) row.allowed_backends[0].provider_id = to;
      if (command === "/model gpt-x") row.model = "gpt-x";
    }, workbenchConfigAgent);
    const projected = workbenchConfigAgent(agent);
    assert.equal(projected.allowedBackends[0].engine, "her-v3");
    assert.equal(runtimeConfigurationFromAgent(projected, {}, true).provider_id, from);

    const result = await applyRuntimeSelection({
      ...h, target: { engine: "her-v3", provider: to, model: "gpt-x", providers: bothConfigured },
    });
    assert.deepEqual(h.commands, [`/provider ${to}`, "/model gpt-x"]);
    assert.equal(result.runtimeConfiguration.provider, "openai-compatible");
    assert.equal(result.runtimeConfiguration.provider_id, to);
  });

  test(`stale explicit id blocks ${from} → ${to} before /model`, async () => {
    for (const project of [workbenchConfigAgent, agent => agent]) {
      const agent = herAgent(from);
      const h = harness(agent, null, project);
      await assert.rejects(
        applyRuntimeSelection({
          ...h, target: { engine: "her-v3", provider: to, model: "gpt-x", providers: bothConfigured },
        }),
        error => error.code === "runtime_configuration_not_applied"
          && error.runtimeConfiguration.provider_id === from,
      );
      assert.deepEqual(h.commands, [`/provider ${to}`]);
      assert.equal(agent.model, "gpt-old");
    }
  });
}

test("an old runtime without provider_id keeps the unambiguous alias rule", async () => {
  const agent = herAgent("");
  const h = harness(agent, (command, row) => { if (command === "/model gpt-x") row.model = "gpt-x"; });

  const result = await applyRuntimeSelection({
    ...h,
    target: { engine: "her-v3", provider: "openai-compatible-api", model: "gpt-x", providers: ["openai-compatible-api"] },
  });

  assert.deepEqual(h.commands, ["/model gpt-x"]);
  assert.equal(result.runtimeConfiguration.provider_id, undefined);
});

test("an old runtime with both ids configured still refuses to fold them", async () => {
  const agent = herAgent("");
  const h = harness(agent); // read-back can only ever answer the adapter name

  await assert.rejects(
    applyRuntimeSelection({
      ...h,
      target: { engine: "her-v3", provider: "openai-compatible-api", model: "gpt-x", providers: bothConfigured },
    }),
    (error) => error.code === "runtime_configuration_not_applied",
  );
  assert.deepEqual(h.commands, ["/provider openai-compatible-api"]);
});
