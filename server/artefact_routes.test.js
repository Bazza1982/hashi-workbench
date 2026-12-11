import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import express from "express";

import { createArtefactRouter } from "./artefact_routes.js";
import { ArtefactStore } from "./artefact_store.js";

async function serverFixture({ debugLog } = {}) {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "hashi-artefact-routes-"),
  );
  const store = new ArtefactStore({ stateDir: root });
  const app = express();
  app.use(express.json({ limit: "64mb" }));
  app.use("/api/artefacts", createArtefactRouter({ debugLog, store }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    root,
    store,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test("artefact API creates, previews, updates, renames and branches a Kasumi document", async () => {
  const fixture = await serverFixture();
  try {
    const createdResponse = await fetch(`${fixture.origin}/api/artefacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "kasumi.wordo", title: "Canvas memo" }),
    });
    assert.equal(createdResponse.status, 201);
    const created = await createdResponse.json();
    const id = created.artefact.artefact_id;
    assert.equal(created.handle.type, "kasumi.wordo");

    const compatibilityRead = await fetch(
      `${fixture.origin}/api/artefacts/kasumi-wordo/${id}`,
    );
    assert.equal(compatibilityRead.headers.get("etag"), '"0"');

    const updatedResponse = await fetch(
      `${fixture.origin}/api/artefacts/kasumi-wordo/${id}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json", "If-Match": "0" },
        body: JSON.stringify({
          actor: "embedded-editor",
          payload: {
            title: "Canvas memo",
            content: JSON.stringify({
              document: { title: "Canvas memo", sections: [] },
            }),
          },
        }),
      },
    );
    assert.equal(updatedResponse.status, 200);
    assert.equal((await updatedResponse.json()).data.artefact.revision, 1);

    const staleResponse = await fetch(
      `${fixture.origin}/api/artefacts/kasumi-wordo/${id}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json", "If-Match": "0" },
        body: JSON.stringify({ payload: { content: "{}" } }),
      },
    );
    assert.equal(staleResponse.status, 409);
    assert.equal(
      (await staleResponse.json()).error_code,
      "artefact_revision_conflict",
    );

    const renamedResponse = await fetch(
      `${fixture.origin}/api/artefacts/${id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "If-Match": "1" },
        body: JSON.stringify({ title: "Renamed canvas memo" }),
      },
    );
    assert.equal(renamedResponse.status, 200);
    const renamed = await renamedResponse.json();
    assert.equal(renamed.artefact.title, "Renamed canvas memo");
    assert.equal(renamed.artefact.revision, 2);

    const branchResponse = await fetch(
      `${fixture.origin}/api/artefacts/${id}/branches`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Alternative memo" }),
      },
    );
    assert.equal(branchResponse.status, 201);
    const branch = await branchResponse.json();
    assert.deepEqual(branch.artefact.source_artefact_ids, [id]);
  } finally {
    await fixture.close();
  }
});

test("artefact API rejects an invalid binding registry without creating a revision", async () => {
  const fixture = await serverFixture();
  try {
    const createdResponse = await fetch(`${fixture.origin}/api/artefacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "kasumi.wordo", title: "Binding boundary" }),
    });
    const created = await createdResponse.json();
    const id = created.artefact.artefact_id;
    const definition = {
      binding_id: "bnd_c15efea4-36c4-4a5f-aeee-67951f4d9814",
      key: "client.name",
      label: "Client name",
      value_type: "text",
      cardinality: "scalar",
      required: false,
      value_state: { status: "empty" },
    };
    const invalid = {
      envelope_version: 1,
      kasumi_type: "wordo",
      document: { title: "Binding boundary", sections: [] },
      template_bindings: {
        contract_version: "1.0.0",
        registry_id: "tbr_62e89bea-4a8f-493e-ae7b-698ed2bdb302",
        bindings: [
          definition,
          {
            ...definition,
            key: "secret.do_not_echo",
            fallback_value: "do-not-echo-customer-secret",
          },
        ],
        targets: [],
      },
    };
    const response = await fetch(
      `${fixture.origin}/api/artefacts/kasumi-wordo/${id}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json", "If-Match": "0" },
        body: JSON.stringify({
          payload: {
            title: "Binding boundary",
            content: JSON.stringify(invalid),
          },
        }),
      },
    );
    assert.equal(response.status, 422);
    const body = await response.json();
    assert.equal(body.error_code, "template_binding_invalid");
    assert.ok(
      body.binding_diagnostics.some(
        (item) => item.code === "binding.id_duplicate",
      ),
    );
    assert.doesNotMatch(JSON.stringify(body), /do-not-echo-customer-secret/u);

    const reopened = await fetch(
      `${fixture.origin}/api/artefacts/kasumi-wordo/${id}`,
    );
    assert.equal(reopened.headers.get("etag"), '"0"');
    assert.equal((await reopened.json()).data.artefact.revision, 0);
  } finally {
    await fixture.close();
  }
});

test("artefact API deletes a Kasumi document only at the expected revision", async () => {
  const fixture = await serverFixture();
  try {
    const createdResponse = await fetch(`${fixture.origin}/api/artefacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "kasumi.nexcel",
        title: "Temporary workbook",
      }),
    });
    const created = await createdResponse.json();
    const id = created.artefact.artefact_id;

    const staleDelete = await fetch(`${fixture.origin}/api/artefacts/${id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", "If-Match": "99" },
    });
    assert.equal(staleDelete.status, 409);
    assert.equal(
      (await staleDelete.json()).error_code,
      "artefact_revision_conflict",
    );

    const deleteResponse = await fetch(
      `${fixture.origin}/api/artefacts/${id}`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "If-Match": "0" },
      },
    );
    assert.equal(deleteResponse.status, 200);
    assert.equal((await deleteResponse.json()).artefact_id, id);

    const readResponse = await fetch(`${fixture.origin}/api/artefacts/${id}`);
    assert.equal(readResponse.status, 404);
    assert.equal((await readResponse.json()).error_code, "artefact_not_found");
  } finally {
    await fixture.close();
  }
});

test("artefact API validates, publishes and logs Preview V1 metadata without content", async () => {
  const events = [];
  const fixture = await serverFixture({
    debugLog: {
      record(event, details, options) {
        events.push({ details, event, options });
      },
    },
  });
  try {
    const response = await fetch(`${fixture.origin}/api/artefacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        artefact_id: "specialist:test:transcript-preview",
        type: "hashi.transcript",
        title: "Research interview",
        preview: {
          schema_version: 1,
          kind: "transcript",
          status: "ready",
          title: "Research interview",
          summary: "A compact semantic summary.",
          excerpt: "A bounded deterministic excerpt.",
          language: "en-AU",
          quality: "reviewed",
          duration_seconds: 120,
          media_type: "text/markdown",
        },
        payload: { text: "Private full transcript." },
      }),
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.artefact.preview.kind, "transcript");
    assert.equal(body.artefact.preview.revision, 0);
    assert.equal(body.artefact.preview.text, undefined);
    assert.equal(body.handle.preview.text, "A compact semantic summary.");
    assert.deepEqual(events[0].details, {
      artefact_id: "specialist:test:transcript-preview",
      artefact_type: "hashi.transcript",
      provider_id: "hashi",
      revision: 0,
      preview_kind: "transcript",
      preview_status: "ready",
    });
    assert.doesNotMatch(JSON.stringify(events), /Private full transcript/u);
  } finally {
    await fixture.close();
  }
});

test("artefact API denies non-local origins", async () => {
  const fixture = await serverFixture();
  try {
    const response = await fetch(`${fixture.origin}/api/artefacts`, {
      headers: { Origin: "https://example.com" },
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error_code, "artefact_origin_denied");
  } finally {
    await fixture.close();
  }
});

test("artefact context resolves an exact revision within the requested bound", async () => {
  const fixture = await serverFixture();
  try {
    const artefactId = "specialist:test:formal_transcript";
    const createdResponse = await fetch(`${fixture.origin}/api/artefacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        artefact_id: artefactId,
        type: "hashi.transcript",
        title: "Formal transcript",
        payload: { text: "A".repeat(4_000), summary: "Transcript summary" },
      }),
    });
    assert.equal(createdResponse.status, 201);
    const created = (await createdResponse.json()).artefact;
    const directoryName = path.basename(
      fixture.store.paths(artefactId).directory,
    );
    assert.match(directoryName, /^artefact~[a-f0-9]{64}$/u);
    assert.doesNotMatch(directoryName, /:/u);

    fixture.store.update(created.artefact_id, {
      expected_revision: 0,
      payload: {
        text: "B".repeat(4_000),
        summary: "Updated transcript summary",
      },
    });

    const response = await fetch(
      `${fixture.origin}/api/artefacts/${encodeURIComponent(created.artefact_id)}/context` +
        "?revision=0&maximum_characters=1200",
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.revision, 0);
    assert.equal(body.handle.protocol, "HASHI_ARTEFACT_HANDLE_V1");
    assert.equal(body.handle.artefact_id, created.artefact_id);
    assert.ok(body.context.length <= 1_200);
    assert.match(body.context, /A+/u);
    assert.doesNotMatch(body.context, /B+/u);
    assert.match(body.context, /\[\/HASHI ARTEFACT CONTEXT\]$/u);
  } finally {
    await fixture.close();
  }
});

test("unexpected artefact storage errors are logged without leaking internal messages", async () => {
  const events = [];
  const fixture = await serverFixture({
    debugLog: {
      record(event, details, options) {
        events.push({ details, event, options });
      },
    },
  });
  try {
    fixture.store.create = () => {
      throw Object.assign(new Error("C:\\private\\secret-path"), {
        code: "EINVAL",
      });
    };
    const response = await fetch(`${fixture.origin}/api/artefacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        artefact_id: "specialist:test:failure",
        title: "Failure",
      }),
    });
    assert.equal(response.status, 500);
    const body = await response.json();
    assert.equal(body.error_code, "artefact_internal_error");
    assert.doesNotMatch(JSON.stringify(body), /secret-path/u);
    assert.deepEqual(events, [
      {
        event: "artefact.operation.failed",
        details: {
          method: "POST",
          route: "/",
          error_code: "artefact_internal_error",
          exception_type: "Error",
          system_error_code: "EINVAL",
        },
        options: {
          correlationId: undefined,
          severity: "error",
        },
      },
    ]);
  } finally {
    await fixture.close();
  }
});
