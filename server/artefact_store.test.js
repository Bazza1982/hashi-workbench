import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ARTEFACT_SCHEMA_VERSION,
  ArtefactStore,
  ArtefactStoreError,
  artefactStorageDirectoryName,
  artefactHandle,
  serializeArtefactContext,
} from "./artefact_store.js";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hashi-artefacts-"));
  let tick = 0;
  const store = new ArtefactStore({
    stateDir: root,
    now: () => `2026-07-23T00:00:0${tick++}.000Z`,
  });
  return { root, store };
}

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const WORDO_BINDING_PAYLOAD = fs.readFileSync(
  path.join(
    REPO_ROOT,
    "fixtures",
    "ete",
    "artefacts",
    "art_wordo_bindings",
    "payload.wordo.json",
  ),
  "utf8",
);

test("artefact store creates versioned Kasumi records and enforces optimistic concurrency", () => {
  const { root, store } = fixture();
  try {
    const created = store.create({ type: "kasumi.wordo", title: "Draft" });
    assert.equal(created.revision, 0);
    assert.equal(created.provider_id, "kasumi");
    assert.ok(created.capabilities.includes("edit"));

    const updated = store.update(created.artefact_id, {
      expected_revision: 0,
      title: "Reviewed draft",
      payload: {
        content: JSON.stringify({
          document: { title: "Reviewed draft", sections: [] },
        }),
      },
      actor: "tester",
    });
    assert.equal(updated.revision, 1);
    assert.equal(store.readRevision(created.artefact_id, 0).title, "Draft");
    assert.deepEqual(
      store.revisions(created.artefact_id).map((item) => item.revision),
      [1, 0],
    );
    assert.throws(
      () =>
        store.update(created.artefact_id, {
          expected_revision: 0,
          title: "stale",
        }),
      (error) =>
        error instanceof ArtefactStoreError &&
        error.code === "artefact_revision_conflict" &&
        error.details.actual_revision === 1,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("artefact store preserves validated Template Binding Contract identity across save, reopen and branch", () => {
  const { root, store } = fixture();
  try {
    const created = store.create({
      type: "kasumi.wordo",
      title: "Binding template",
      payload: { content: WORDO_BINDING_PAYLOAD },
    });
    const before = JSON.parse(created.payload.content).template_bindings;
    const updated = store.update(created.artefact_id, {
      expected_revision: 0,
      payload: { content: WORDO_BINDING_PAYLOAD },
      actor: "binding-test",
    });
    assert.deepEqual(
      JSON.parse(updated.payload.content).template_bindings,
      before,
    );
    assert.deepEqual(
      JSON.parse(store.read(created.artefact_id).payload.content)
        .template_bindings,
      before,
    );
    const branch = store.branch(created.artefact_id, {
      title: "Binding branch",
    });
    assert.deepEqual(
      JSON.parse(branch.payload.content).template_bindings,
      before,
    );
    assert.deepEqual(branch.source_artefact_ids, [created.artefact_id]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("artefact store preserves an unknown binding major opaquely and blocks payload rewrites", () => {
  const { root, store } = fixture();
  try {
    const envelope = {
      envelope_version: 1,
      kasumi_type: "wordo",
      document: { title: "Future template", sections: [] },
      template_bindings: {
        contract_version: "2.0.0",
        future_shape: { retained: true },
      },
    };
    const content = JSON.stringify(envelope);
    const created = store.create({
      type: "kasumi.wordo",
      title: "Future template",
      payload: { content },
    });
    const renamed = store.update(created.artefact_id, {
      expected_revision: 0,
      title: "Future template renamed",
    });
    assert.equal(renamed.payload.content, content);
    assert.throws(
      () =>
        store.update(created.artefact_id, {
          expected_revision: 1,
          payload: {
            content: JSON.stringify({
              ...envelope,
              document: { title: "Unsafe old-reader edit", sections: [] },
            }),
          },
        }),
      (error) =>
        error instanceof ArtefactStoreError &&
        error.code === "template_binding_read_only" &&
        error.status === 409,
    );
    assert.equal(store.read(created.artefact_id).revision, 1);
    const branch = store.branch(created.artefact_id, {
      title: "Transport-only branch",
    });
    assert.equal(branch.payload.content, content);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("artefact binding boundary rejects invalid values with bounded diagnostics", () => {
  const { root, store } = fixture();
  try {
    const envelope = JSON.parse(WORDO_BINDING_PAYLOAD);
    envelope.template_bindings.bindings[0].value_type = "script";
    envelope.template_bindings.bindings[0].value_state = {
      status: "filled",
      value: "do-not-echo-this-secret",
      updated_at: "2026-08-11T02:40:00Z",
      updated_by: "test",
    };
    assert.throws(
      () =>
        store.create({
          type: "kasumi.wordo",
          title: "Invalid binding",
          payload: { content: JSON.stringify(envelope) },
        }),
      (error) =>
        error instanceof ArtefactStoreError &&
        error.code === "template_binding_invalid" &&
        Array.isArray(error.details.binding_diagnostics) &&
        !JSON.stringify(error.details).includes("do-not-echo-this-secret"),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("artefact agent context marks fallback text as placeholder rather than customer data", () => {
  const { root, store } = fixture();
  try {
    const created = store.create({
      type: "kasumi.wordo",
      title: "Binding context",
      payload: { content: WORDO_BINDING_PAYLOAD },
    });
    const context = serializeArtefactContext(created);
    assert.match(
      context,
      /fallback values are placeholders, not customer data/u,
    );
    assert.match(context, /"is_placeholder":true/u);
    assert.doesNotMatch(context, /"value":"\[Client legal name\]"/u);
    const projectedDocument = context.split("[KASUMI TEMPLATE BINDINGS v1")[0];
    assert.match(
      projectedDocument,
      /⟪template_binding:client\.legal_name;placeholder=true⟫/u,
    );
    assert.match(projectedDocument, /2027-06-30/u);
    assert.doesNotMatch(projectedDocument, /2026-12-31/u);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("artefact agent context projects structured table values only onto target-owned rows", () => {
  const { root, store } = fixture();
  try {
    const targetId = "tgt_32921537-d74f-49d3-a3aa-c5f18d3071d5";
    const created = store.create({
      type: "kasumi.nexcel",
      title: "Structured binding context",
      payload: {
        content: JSON.stringify({
          envelope_version: 1,
          kasumi_type: "nexcel",
          table: {
            stable_id: "tbl_f063a85c-d743-48ee-b42b-c43c4476ae94",
            fields: [
              {
                id: 1,
                stable_id: "fld_34dcf07a-4029-40ad-a4a9-0abc7e49db32",
                name: "Name",
              },
            ],
            rows: [
              {
                id: 1,
                stable_id: "row_97557226-a91a-4929-9027-0df0214623d3",
                fields: { 1: "Ordinary row" },
              },
              {
                id: 2,
                stable_id: "row_f2cf8357-567d-44a0-9de8-0af61de4c751",
                generated_by_target_id: targetId,
                fields: {},
              },
            ],
          },
          template_bindings: {
            contract_version: "1.0.0",
            registry_id: "tbr_7b689bea-4a8f-493e-ae7b-698ed2bdb302",
            bindings: [
              {
                binding_id: "bnd_a890ac8a-ce61-4138-82be-b22aa831887a",
                key: "contacts",
                label: "Contacts",
                value_type: "record",
                cardinality: "table",
                required: false,
                constraints: {
                  fields: [
                    {
                      key: "name",
                      label: "Name",
                      value_type: "text",
                      required: true,
                    },
                  ],
                },
                value_state: {
                  status: "filled",
                  value: [
                    {
                      row_id: "row_f2cf8357-567d-44a0-9de8-0af61de4c751",
                      fields: { name: "Generated person" },
                    },
                  ],
                  updated_at: "2026-08-11T02:40:00Z",
                  updated_by: "test",
                },
              },
            ],
            targets: [
              {
                target_id: targetId,
                binding_id: "bnd_a890ac8a-ce61-4138-82be-b22aa831887a",
                surface: "nexcel",
                locator: {
                  kind: "table",
                  table_id: "tbl_f063a85c-d743-48ee-b42b-c43c4476ae94",
                },
              },
            ],
          },
        }),
      },
    });
    const projectedTable = serializeArtefactContext(created).split(
      "[KASUMI TEMPLATE BINDINGS v1",
    )[0];
    assert.match(projectedTable, /Name\nOrdinary row\nGenerated person/u);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("artefact branches retain provenance and context exposes a bounded handle", () => {
  const { root, store } = fixture();
  try {
    const source = store.create({
      type: "kasumi.nexcel",
      title: "Budget",
      payload: {
        content: JSON.stringify({
          table: {
            fields: [
              { id: 1, name: "Item" },
              { id: 2, name: "Amount" },
            ],
            rows: [{ id: 1, fields: { 1: "Hosting", 2: 42 } }],
          },
        }),
      },
    });
    const branch = store.branch(source.artefact_id, {
      title: "Budget scenario",
    });
    assert.deepEqual(branch.source_artefact_ids, [source.artefact_id]);
    assert.equal(artefactHandle(branch).preview.row_count, 1);
    const context = serializeArtefactContext(branch, {
      maximumCharacters: 2_000,
    });
    assert.match(context, /HASHI ARTEFACT CONTEXT v1/u);
    assert.match(context, /Hosting\t42/u);
    assert.ok(context.length <= 2_000);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("WORDO previews and agent context preserve ProseMirror document text", () => {
  const { root, store } = fixture();
  try {
    const record = store.create({
      type: "kasumi.wordo",
      title: "Research note",
      payload: {
        content: JSON.stringify({
          document: {
            title: "Research note",
            sections: [
              {
                sectionId: "section-1",
                pmDocJson: {
                  type: "doc",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "HASHI insight" }],
                    },
                  ],
                },
              },
            ],
          },
        }),
      },
    });
    assert.match(artefactHandle(record).preview.text, /HASHI insight/u);
    assert.match(serializeArtefactContext(record), /HASHI insight/u);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Preview V1 metadata persists across revisions and branches without breaking the handle", () => {
  const { root, store } = fixture();
  try {
    const created = store.create({
      artefact_id: "specialist:test:interview",
      type: "hashi.transcript",
      title: "Customer interview",
      preview: {
        schema_version: 1,
        kind: "transcript",
        status: "ready",
        title: "Customer interview",
        summary: "Customers want quicker previews.",
        excerpt: "The first participant described their workflow.",
        media_type: "text/markdown",
        language: "en-AU",
        quality: "formal",
        duration_seconds: 91,
      },
      payload: { text: "Full private transcript body." },
    });
    assert.equal(created.preview.revision, 0);
    assert.equal(
      artefactHandle(created).preview.text,
      "Customers want quicker previews.",
    );

    const updated = store.update(created.artefact_id, {
      expected_revision: 0,
      title: "Reviewed customer interview",
    });
    assert.equal(updated.preview.title, "Reviewed customer interview");
    assert.equal(updated.preview.revision, 1);

    const branch = store.branch(created.artefact_id, {
      title: "Interview notes branch",
    });
    assert.equal(branch.preview.title, "Interview notes branch");
    assert.equal(branch.preview.revision, 0);
    assert.equal(branch.preview.summary, "Customers want quicker previews.");
    assert.deepEqual(branch.source_artefact_ids, [created.artefact_id]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Preview V1 validation rejects unsafe media references at the store boundary", () => {
  const { root, store } = fixture();
  try {
    assert.throws(
      () =>
        store.create({
          title: "Unsafe image",
          preview: {
            schema_version: 1,
            kind: "image",
            status: "ready",
            title: "Unsafe image",
            thumbnail_ref: "file:///C:/private/image.png",
          },
        }),
      (error) =>
        error instanceof ArtefactStoreError &&
        error.code === "artefact_preview_invalid" &&
        error.details.preview_field === "thumbnail_ref",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("logical artefact ids use fixed cross-platform storage directories", () => {
  const { root, store } = fixture();
  try {
    const ids = [
      "specialist:str_20260724_e3e105becd0d:formal_raw_transcript",
      "CON",
      "item.",
      "a".repeat(160),
    ];
    for (const [index, artefactId] of ids.entries()) {
      const created = store.create({
        artefact_id: artefactId,
        title: `Portable artefact ${index}`,
      });
      const directoryName = path.basename(store.paths(artefactId).directory);
      assert.equal(directoryName, artefactStorageDirectoryName(artefactId));
      assert.match(directoryName, /^artefact~[a-f0-9]{64}$/u);
      assert.doesNotMatch(directoryName, /[:. ]$/u);
      assert.equal(created.artefact_id, artefactId);
      assert.equal(store.read(artefactId).artefact_id, artefactId);
    }

    const specialistId = ids[0];
    const updated = store.update(specialistId, {
      expected_revision: 0,
      title: "Updated transcript",
    });
    assert.equal(updated.revision, 1);
    assert.deepEqual(
      store.revisions(specialistId).map((item) => item.revision),
      [1, 0],
    );
    assert.deepEqual(
      new Set(store.list().map((item) => item.artefact_id)),
      new Set(ids),
    );

    store.remove(specialistId, { expected_revision: 1 });
    assert.throws(
      () => store.read(specialistId),
      (error) =>
        error instanceof ArtefactStoreError &&
        error.code === "artefact_not_found",
    );
    assert.ok(!store.list().some((item) => item.artefact_id === specialistId));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("artefact store keeps legacy raw-id directories readable and writable", () => {
  const { root, store } = fixture();
  const artefactId = "art-legacy-record";
  const legacyDirectory = path.join(root, "artefacts", artefactId);
  const revisionsDirectory = path.join(legacyDirectory, "revisions");
  const record = {
    schema_version: ARTEFACT_SCHEMA_VERSION,
    artefact_id: artefactId,
    type: "resource",
    provider_id: "hashi",
    title: "Legacy resource",
    revision: 0,
    access: "edit",
    capabilities: ["read", "preview", "branch", "agent-context"],
    source_artefact_ids: [],
    payload: { text: "Legacy content" },
    created_at: "2026-07-23T00:00:00.000Z",
    updated_at: "2026-07-23T00:00:00.000Z",
    created_by: "legacy",
    updated_by: "legacy",
  };
  try {
    fs.mkdirSync(revisionsDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(revisionsDirectory, "000000000000.json"),
      `${JSON.stringify(record)}\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(legacyDirectory, "current.json"),
      `${JSON.stringify(record)}\n`,
      "utf8",
    );

    assert.equal(store.read(artefactId).title, "Legacy resource");
    assert.ok(store.list().some((item) => item.artefact_id === artefactId));
    const updated = store.update(artefactId, {
      expected_revision: 0,
      title: "Updated legacy resource",
    });
    assert.equal(updated.revision, 1);
    assert.ok(
      fs.existsSync(path.join(revisionsDirectory, "000000000001.json")),
    );
    assert.ok(!fs.existsSync(store.paths(artefactId).current));

    store.remove(artefactId, { expected_revision: 1 });
    assert.ok(!fs.existsSync(legacyDirectory));
    assert.ok(!store.list().some((item) => item.artefact_id === artefactId));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
