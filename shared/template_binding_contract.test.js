import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildTemplateBindingLocatorIndex,
  serializeBindingContext,
  validateKasumiBindingEnvelope,
  validateTemplateBindingRegistry,
} from "./template_binding_contract.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = path.join(
  ROOT,
  "kasumi",
  "contracts",
  "template-binding",
  "v1",
  "fixtures",
);
const fixture = (name) =>
  JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));

test("canonical Template Binding Contract fixtures have expected validation outcomes", () => {
  assert.equal(
    validateTemplateBindingRegistry(fixture("wordo-scalar.valid.json"), {
      expectedSurface: "wordo",
    }).valid,
    true,
  );
  assert.equal(
    validateTemplateBindingRegistry(fixture("wordo-range.valid.json"), {
      expectedSurface: "wordo",
    }).valid,
    true,
  );
  assert.equal(
    validateTemplateBindingRegistry(fixture("nexcel-structured.valid.json"), {
      expectedSurface: "nexcel",
    }).valid,
    true,
  );
  assert.equal(
    validateTemplateBindingRegistry(fixture("duplicate-id.invalid.json")).valid,
    false,
  );
  assert.equal(
    validateTemplateBindingRegistry(fixture("illegal-value.invalid.json"))
      .valid,
    false,
  );
  assert.equal(
    validateTemplateBindingRegistry(fixture("orphan-target.invalid.json"))
      .valid,
    false,
  );
});

test("Wordo range locators require an ordered, target-matched anchor pair in one text block", () => {
  const registry = fixture("wordo-range.valid.json");
  const locator = registry.targets[0].locator;
  const paragraph = {
    type: "paragraph",
    attrs: { id: locator.block_id },
    content: [
      {
        type: "template_binding_anchor",
        attrs: {
          id: locator.start_anchor_id,
          targetId: registry.targets[0].target_id,
          edge: "start",
        },
      },
      { type: "text", text: "2026-12-31" },
      {
        type: "template_binding_anchor",
        attrs: {
          id: locator.end_anchor_id,
          targetId: registry.targets[0].target_id,
          edge: "end",
        },
      },
    ],
  };
  const envelope = {
    envelope_version: 1,
    kasumi_type: "wordo",
    document: {
      sections: [
        {
          sectionId: locator.section_id,
          pmDocJson: { type: "doc", content: [paragraph] },
        },
      ],
    },
    template_bindings: registry,
  };
  assert.equal(
    validateKasumiBindingEnvelope(JSON.stringify(envelope), "kasumi.wordo")
      .valid,
    true,
  );
  paragraph.content.reverse();
  const broken = validateKasumiBindingEnvelope(
    JSON.stringify(envelope),
    "kasumi.wordo",
  );
  assert.ok(
    broken.diagnostics.some((item) => item.code === "binding.target_ambiguous"),
  );
});

test("Workbench and HASHI consumer schema copies remain byte-identical to Kasumi core", () => {
  const canonicalSchema = fs.readFileSync(
    path.join(
      ROOT,
      "kasumi",
      "contracts",
      "template-binding",
      "v1",
      "template-binding.schema.json",
    ),
  );
  const baseline = JSON.parse(
    fs.readFileSync(
      path.join(ROOT, "kasumi", "KASUMI_TEMPLATE_BINDING_BASELINE.json"),
      "utf8",
    ),
  );
  // Git may materialize text files with CRLF on native Windows. The baseline
  // identifies the canonical repository content, while the byte-for-byte
  // consumer comparisons below still verify the materialized copies.
  const canonicalRepositoryBytes = Buffer.from(
    canonicalSchema.toString("utf8").replaceAll("\r\n", "\n"),
    "utf8",
  );
  assert.equal(
    crypto.createHash("sha256").update(canonicalRepositoryBytes).digest("hex"),
    baseline.canonical_schema_sha256,
  );
  assert.deepEqual(
    fs.readFileSync(
      path.join(ROOT, "contracts", "kasumi_template_binding_v1.schema.json"),
    ),
    canonicalSchema,
  );
  assert.deepEqual(
    fs.readFileSync(
      path.resolve(
        ROOT,
        "specs",
        "ete",
        "v1",
        "template-binding.schema.json",
      ),
    ),
    canonicalSchema,
  );
  for (const name of fs
    .readdirSync(FIXTURES)
    .filter((value) => value.endsWith(".json"))) {
    assert.deepEqual(
      fs.readFileSync(
        path.join(ROOT, "contracts", "fixtures", "template-binding-v1", name),
      ),
      fs.readFileSync(path.join(FIXTURES, name)),
    );
  }
});

test("Nexcel envelope validation resolves stable table, row and field locators", () => {
  const registry = fixture("nexcel-structured.valid.json");
  const envelope = {
    envelope_version: 1,
    kasumi_type: "nexcel",
    table: {
      stable_id: "tbl_f063a85c-d743-48ee-b42b-c43c4476ae94",
      fields: [
        { stable_id: "fld_34dcf07a-4029-40ad-a4a9-0abc7e49db32" },
        { stable_id: "fld_67d8ca80-b782-4d38-a3de-9f3b79cbb9cb" },
      ],
      rows: [
        { stable_id: "row_97557226-a91a-4929-9027-0df0214623d3" },
        { stable_id: "row_f2cf8357-567d-44a0-9de8-0af61de4c751" },
      ],
    },
    template_bindings: registry,
  };
  const index = buildTemplateBindingLocatorIndex(envelope, "nexcel");
  assert.equal(index.nexcel.tableId, envelope.table.stable_id);
  const report = validateKasumiBindingEnvelope(
    JSON.stringify(envelope),
    "kasumi.nexcel",
  );
  assert.equal(report.valid, true);
  assert.equal(
    report.diagnostics.some((item) => item.code === "binding.target_orphaned"),
    false,
  );

  const overlapping = structuredClone(registry);
  overlapping.bindings.push({
    binding_id: "bnd_47793b30-8329-4141-9763-3720272d9bd6",
    key: "contact.aliases",
    label: "Contact aliases",
    value_type: "text",
    cardinality: "scalar",
    required: false,
    value_state: { status: "empty" },
  });
  overlapping.targets.push({
    target_id: "tgt_9326bfd1-97d5-4bd6-b0f8-44ea2d97984c",
    binding_id: "bnd_47793b30-8329-4141-9763-3720272d9bd6",
    surface: "nexcel",
    locator: {
      kind: "cell",
      table_id: envelope.table.stable_id,
      row_id: envelope.table.rows[0].stable_id,
      field_id: envelope.table.fields[0].stable_id,
    },
  });
  envelope.template_bindings = overlapping;
  const ambiguous = validateKasumiBindingEnvelope(
    JSON.stringify(envelope),
    "kasumi.nexcel",
  );
  assert.equal(ambiguous.valid, false);
  assert.ok(
    ambiguous.diagnostics.some(
      (item) => item.code === "binding.target_ambiguous",
    ),
  );
});

test("invalid, duplicate and executable core fields are rejected without echoing values", () => {
  const registry = fixture("wordo-scalar.valid.json");
  registry.bindings[0].expression = "process.exit()";
  registry.bindings.push({
    ...registry.bindings[0],
    binding_id: registry.bindings[0].binding_id,
  });
  const report = validateTemplateBindingRegistry(registry, {
    expectedSurface: "wordo",
  });
  assert.equal(report.valid, false);
  assert.ok(
    report.diagnostics.some((item) => item.code === "binding.schema_invalid"),
  );
  assert.ok(
    report.diagnostics.some((item) => item.code === "binding.id_duplicate"),
  );
  assert.doesNotMatch(JSON.stringify(report), /process\.exit/u);

  const incompatible = fixture("wordo-scalar.valid.json");
  incompatible.bindings[0].value_type = "record";
  incompatible.bindings[0].cardinality = "table";
  incompatible.bindings[0].fallback_value = [];
  const incompatibleReport = validateTemplateBindingRegistry(incompatible, {
    expectedSurface: "wordo",
  });
  assert.ok(
    incompatibleReport.diagnostics.some(
      (item) => item.code === "binding.target_cardinality_mismatch",
    ),
  );

  const forbiddenExtension = fixture("wordo-scalar.valid.json");
  forbiddenExtension.bindings[0].extensions = {
    "org.example.runtime": { script: "do-not-echo-this-value" },
  };
  const forbiddenReport = validateTemplateBindingRegistry(forbiddenExtension, {
    expectedSurface: "wordo",
  });
  assert.ok(
    forbiddenReport.diagnostics.some(
      (item) => item.code === "binding.extension_authority_forbidden",
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(forbiddenReport),
    /do-not-echo-this-value/u,
  );

  const reorderedLocator = fixture("wordo-scalar.valid.json");
  const originalTarget = reorderedLocator.targets[0];
  reorderedLocator.targets.push({
    ...originalTarget,
    target_id: "tgt_9326bfd1-97d5-4bd6-b0f8-44ea2d97984c",
    locator: {
      node_id: originalTarget.locator.node_id,
      section_id: originalTarget.locator.section_id,
      kind: originalTarget.locator.kind,
    },
  });
  const reorderedReport = validateTemplateBindingRegistry(reorderedLocator, {
    expectedSurface: "wordo",
  });
  assert.ok(
    reorderedReport.diagnostics.some(
      (item) =>
        item.code === "binding.target_duplicate" &&
        item.binding_id === reorderedLocator.bindings[0].binding_id,
    ),
  );
});

test("future contract versions are preserved read-only and placeholders are explicit in agent context", () => {
  const future = {
    ...fixture("wordo-scalar.valid.json"),
    contract_version: "1.1.0",
    future_field: { preserved: true },
  };
  const report = validateTemplateBindingRegistry(future, {
    expectedSurface: "wordo",
  });
  assert.equal(report.valid, true);
  assert.equal(report.writable, false);
  const registry = fixture("wordo-scalar.valid.json");
  const entries = serializeBindingContext(registry);
  assert.equal(entries[0].is_placeholder, true);
  assert.equal(Object.hasOwn(entries[0], "value"), false);
  assert.equal(entries[0].fallback_value, "[Client legal name]");
});
