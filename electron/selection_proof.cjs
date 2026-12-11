"use strict";

// CJS mirror of server/chat_path_selection_authority.js. The canonical
// proof payload below must stay byte-identical with the server's
// selectionProofPayload: both sides sign and verify the same fields in the
// same order. A cross-check test asserts this contract.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const SECRET_SCHEMA_VERSION = 1;
const SECRET_BYTES = 32;

function selectionProofPayload(record) {
  const identity = record && record.target_identity ? record.target_identity : {};
  return JSON.stringify({
    v: 2,
    attachment_id: String(record && record.attachment_id ? record.attachment_id : ""),
    owner_id: String(record && record.owner_id !== undefined && record.owner_id !== null ? record.owner_id : ""),
    resolved_path: String(record && record.resolved_path ? record.resolved_path : ""),
    device: String(identity.device ? identity.device : ""),
    inode: String(identity.inode ? identity.inode : ""),
    size: String(identity.size ? identity.size : ""),
    mtime_ns: String(identity.mtime_ns ? identity.mtime_ns : ""),
    ctime_ns: String(identity.ctime_ns ? identity.ctime_ns : ""),
    is_dir: Boolean(record && record.is_dir),
    reference_mode: String(record && record.reference_mode ? record.reference_mode : "live"),
    issued_at_ms: Number(record && record.issued_at_ms ? record.issued_at_ms : 0),
    usage_scope: String(record && record.usage_scope ? record.usage_scope : ""),
  });
}

function issueSelectionProof(secret, record) {
  return crypto.createHmac("sha256", secret).update(selectionProofPayload(record)).digest("hex");
}

function signSelectionNotice(secret, kind, values) {
  const payload = JSON.stringify({ v: 1, kind, values });
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

function writeSecretFile(secretPath, secret) {
  const payload = JSON.stringify({
    schema_version: SECRET_SCHEMA_VERSION,
    key_b64: secret.toString("base64"),
    created_at: new Date().toISOString(),
  }, null, 2) + "\n";
  const temporary = secretPath + ".tmp-" + process.pid + "-" + crypto.randomUUID();
  let handle;
  try {
    handle = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(handle, payload);
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(temporary, secretPath);
    try { fs.chmodSync(secretPath, 0o600); } catch (_error) { /* best effort */ }
  } finally {
    if (handle !== undefined) { try { fs.closeSync(handle); } catch (_error) { /* best effort */ } }
    try { fs.rmSync(temporary, { force: true }); } catch (_error) { /* best effort */ }
  }
}

function loadOrCreateSelectionSecret(stateDir) {
  const secretPath = path.join(String(stateDir || ""), "chat-path-selection-secret.json");
  try {
    fs.mkdirSync(path.dirname(secretPath), { recursive: true, mode: 0o700 });
  } catch (_error) { /* directory may already exist */ }
  let secret = null;
  try {
    const value = JSON.parse(fs.readFileSync(secretPath, "utf8"));
    const key = Buffer.from(String(value.key_b64 || ""), "base64");
    if (value.schema_version === SECRET_SCHEMA_VERSION && key.length === SECRET_BYTES) {
      secret = key;
    }
  } catch (_error) {
    secret = null;
  }
  if (secret === null) {
    secret = crypto.randomBytes(SECRET_BYTES);
    writeSecretFile(secretPath, secret);
  }
  return { secret, secretPath };
}

module.exports = {
  issueSelectionProof,
  loadOrCreateSelectionSecret,
  selectionProofPayload,
  signSelectionNotice,
};
