"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createChatAttachmentRegistry } = require("./chat_attachments.cjs");
const { issueSelectionProof, signSelectionNotice } = require("./selection_proof.cjs");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "chat-attachments-proof-"));
}

function makeRegistry(secret) {
  let issued = 0;
  const registry = createChatAttachmentRegistry({
    issueProof: (record) => {
      issued += 1;
      return issueSelectionProof(secret, record);
    },
  });
  return { registry, issuedCount: () => issued };
}

test("a native selection carries a proof bounded to its object and draft", () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, "notes.txt");
    fs.writeFileSync(file, "hello", "utf8");
    const secret = Buffer.alloc(32, 7);
    const { registry } = makeRegistry(secret);

    const [selection] = registry.register([file], 42, {
      referenceMode: "snapshot",
      usageScope: "scope-token-alpha",
    });
    assert.equal(selection.reference_mode, "snapshot");
    assert.equal(selection.usage_scope, "scope-token-alpha");
    assert.equal(selection.owner_id, 42);
    assert.ok(Number.isSafeInteger(selection.issued_at_ms) && selection.issued_at_ms > 0);
    assert.equal(typeof selection.target_identity.device, "string");
    assert.equal(typeof selection.target_identity.inode, "string");
    assert.match(selection.selection_proof, /^[a-f0-9]{64}$/u);

    const expected = issueSelectionProof(secret, {
      attachment_id: selection.attachment_id,
      owner_id: 42,
      resolved_path: fs.realpathSync.native(file),
      target_identity: selection.target_identity,
      is_dir: false,
      reference_mode: "snapshot",
      issued_at_ms: selection.issued_at_ms,
      usage_scope: "scope-token-alpha",
    });
    assert.equal(selection.selection_proof, expected);

    // A live reference is not a fixed copy and says so.
    const [live] = registry.register([file], 42, { referenceMode: "live" });
    assert.equal(live.reference_mode, "live");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resolved selections keep the same proof, and a release reports what it released", () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, "report.pdf");
    fs.writeFileSync(file, "pdf-bytes", "utf8");
    const secret = Buffer.alloc(32, 9);
    const { registry } = makeRegistry(secret);

    const [selection] = registry.register([file], 7, { referenceMode: "snapshot", usageScope: "scope-beta" });
    const [resolved] = registry.resolve([selection.attachment_id], 7);
    assert.equal(resolved.selection_proof, selection.selection_proof);
    assert.equal(resolved.reference_mode, "snapshot");
    assert.equal(resolved.usage_scope, "scope-beta");

    assert.deepEqual(registry.release([selection.attachment_id], 7), [selection.attachment_id]);
    assert.deepEqual(registry.release([selection.attachment_id], 7), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("closing the window reports every released selection", () => {
  const dir = tempDir();
  try {
    const first = path.join(dir, "a.txt");
    const second = path.join(dir, "b.txt");
    fs.writeFileSync(first, "a", "utf8");
    fs.writeFileSync(second, "b", "utf8");
    const { registry } = makeRegistry(Buffer.alloc(32, 3));
    const selections = registry.register([first, second], 11, { referenceMode: "snapshot", usageScope: "scope" });
    const released = registry.clearOwner(11);
    assert.deepEqual(released.sort(), selections.map((item) => item.attachment_id).sort());
    assert.deepEqual(registry.clearOwner(11), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a revocation notice is signed over the sorted attachment ids", () => {
  const secret = Buffer.alloc(32, 5);
  const ids = ["b-selection", "a-selection"];
  const signature = signSelectionNotice(secret, "revoke_selections", [...ids].sort());
  assert.equal(signature, signSelectionNotice(secret, "revoke_selections", ["a-selection", "b-selection"]));
  assert.notEqual(signature, signSelectionNotice(secret, "revoke_selections", ids));
});

test("a session draft scope longer than 160 characters is kept in full for the proof", () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, "notes.txt");
    fs.writeFileSync(file, "hello", "utf8");
    const secret = Buffer.alloc(32, 13);
    const { registry } = makeRegistry(secret);
    // A real session scope token is a JSON tuple; a long session id is legal
    // and must not be shortened, or the proof would no longer match the draft.
    const scope = JSON.stringify([
      "workbench-chat-draft-scope/v2",
      "acct-1",
      "conn-1",
      "0123456789abcdef",
      "momo",
      `session-${"a".repeat(160)}`,
    ]);
    assert.ok(scope.length > 160, `scope length ${scope.length}`);

    const [selection] = registry.register([file], 42, { referenceMode: "snapshot", usageScope: scope });
    assert.equal(selection.usage_scope, scope);
    const expected = issueSelectionProof(secret, {
      attachment_id: selection.attachment_id,
      owner_id: 42,
      resolved_path: fs.realpathSync.native(file),
      target_identity: selection.target_identity,
      is_dir: false,
      reference_mode: "snapshot",
      issued_at_ms: selection.issued_at_ms,
      usage_scope: scope,
    });
    assert.equal(selection.selection_proof, expected);

    assert.throws(
      () => registry.register([file], 42, { referenceMode: "snapshot", usageScope: "x".repeat(8193) }),
      (error) => error.code === "attachment_scope_invalid",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
