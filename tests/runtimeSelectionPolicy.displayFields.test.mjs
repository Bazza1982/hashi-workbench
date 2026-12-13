import test from "node:test";
import assert from "node:assert/strict";
import { applyRuntimeSelection } from "../src/features/workbench-runtime/runtimeSelectionPolicy.js";
import { providerModelChoicesForBackend } from "../src/features/chat-panel/modelCataloguePolicy.js";
import { readFileSync } from "node:fs";
import { getChatRuntimeText } from "../src/features/chat-panel/chatRuntimeText.js";

// The real model dropdown hands over the catalogue choice (see the onChange handler
// in AgentPanel), which carries display text next to the runtime fields.
const CATALOGUE = {
  "her-v3": {
    providers: {
      "openai-compatible-api": {
        available: true,
        label: "OpenAI-compatible",
        models: ["gpt-x"],
      },
    },
  },
};

function authorise() {
  return [...new Set(
    providerModelChoicesForBackend(CATALOGUE, "her-v3").map((choice) => choice?.provider).filter(Boolean),
  )];
}

// apply() is fixture-driven: the state moves only when the command is executed.
function harness(initial, apply = true) {
  const state = { ...initial };
  const commands = [];
  return {
    commands,
    state,
    readConfiguration: async () => ({ ...state }),
    executeCommand: async (command) => {
      commands.push(command);
      if (!apply) return;
      if (command.startsWith("/provider ")) state.provider = command.slice("/provider ".length);
      if (command.startsWith("/model ")) state.model = command.slice("/model ".length);
      if (command.startsWith("/effort ")) state.effort = command.slice("/effort ".length);
    },
    isCurrent: () => true,
  };
}

test("the dropdown row switches a model even though it carries display text", async () => {
  const [choice] = providerModelChoicesForBackend(CATALOGUE, "her-v3");
  assert.ok(choice && choice.label, "the catalogue row must carry a display label");

  const h = harness({ engine: "her-v3", provider: "openai-compatible-api", model: "gpt-old" });
  await applyRuntimeSelection({ target: { ...choice, providers: authorise() }, ...h });

  assert.deepEqual(h.commands, ["/model gpt-x"]);
  assert.equal(h.state.model, "gpt-x");
});

test("a switch the runtime never applies is still reported as not applied", async () => {
  const [choice] = providerModelChoicesForBackend(CATALOGUE, "her-v3");
  const h = harness({ engine: "her-v3", provider: "openai-compatible-api", model: "gpt-old" }, false);

  await assert.rejects(
    applyRuntimeSelection({ target: { ...choice, providers: authorise() }, ...h }),
    (error) => error.code === "runtime_configuration_not_applied",
  );
});

test("no configured command is sent when the runtime already matches the row", async () => {
  const [choice] = providerModelChoicesForBackend(CATALOGUE, "her-v3");
  const h = harness({ engine: "her-v3", provider: "openai-compatible-api", model: "gpt-x" });

  await applyRuntimeSelection({ target: { ...choice, providers: authorise() }, ...h });
  assert.deepEqual(h.commands, []);
});

test("unknown display fields are ignored while a wrong runtime field still fails", async () => {
  const h = harness({ engine: "her-v3", provider: "openai-compatible-api", model: "gpt-x" });
  await applyRuntimeSelection({
    target: { engine: "her-v3", provider: "openai-compatible-api", model: "gpt-x",
      label: "OpenAI-compatible · gpt-x", providerLabel: "OpenAI-compatible", hasExplicitLabel: true },
    ...h,
  });
  assert.deepEqual(h.commands, []);

  const stuck = harness({ engine: "her-v3", provider: "openai-compatible-api", model: "gpt-x" }, false);
  await assert.rejects(
    applyRuntimeSelection({
      target: { engine: "her-v3", provider: "openai-compatible-api", model: "gpt-x", effort: "high" },
      ...stuck,
    }),
    (error) => error.code === "runtime_configuration_not_applied",
  );
});

// The panel now hands the runtime an explicit target instead of the whole catalogue
// row: display text such as `label` must never enter the confirmation contract.
test("the dropdown switch the panel performs never shows the configuration failure notice", async () => {
  const [choice] = providerModelChoicesForBackend(CATALOGUE, "her-v3");
  assert.ok(choice && choice.label, "the catalogue row must still carry its display label");

  const h = harness({ engine: "her-v3", provider: "openai-compatible-api", model: "gpt-old" });
  let notice = null;
  try {
    await applyRuntimeSelection({
      target: { engine: choice.engine, provider: choice.provider, model: choice.model },
      ...h,
    });
  } catch {
    notice = getChatRuntimeText("en").runtimeApplyFailed;
  }
  assert.equal(notice, null, "a completed switch must not report Configuration could not be completed");
});

test("the panel's dropdown call site hands over the runtime fields only", () => {
  const panel = readFileSync(new URL("../src/features/chat-panel/AgentPanel.jsx", import.meta.url), "utf8");
  assert.match(panel, /runRuntimeSelection\(`\/model \$\{matchedChoice\.model\}`, \{\n\s*engine: matchedChoice\.engine,/);
  assert.match(panel, /provider: matchedChoice\.provider,\n\s*model: matchedChoice\.model,/);
  assert.doesNotMatch(panel, /runRuntimeSelection\(`\/model \$\{matchedChoice\.model\}`, matchedChoice\)/);
});