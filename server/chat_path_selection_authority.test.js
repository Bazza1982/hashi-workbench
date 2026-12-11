import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  CHAT_PATH_SELECTION_TTL_MS,
  issueSelectionProof,
  loadOrCreateSelectionSecret,
  signSelectionNotice,
  verifySelectionNotice,
  verifySelectionProof,
} from './chat_path_selection_authority.js';
import { identityMatches } from './chat_path_attachments.js';

const require = createRequire(import.meta.url);
const electronProof = require('../electron/selection_proof.cjs');

function sampleRecord(overrides = {}) {
  return {
    attachment_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    owner_id: '42',
    resolved_path: 'C:\\Users\\lily\\notes.txt',
    target_identity: {
      device: '1234567890',
      inode: '987654321',
      size: '17',
      mtime_ns: '1700000000000000000',
      ctime_ns: '1700000000000000001',
    },
    is_dir: false,
    reference_mode: 'snapshot',
    issued_at_ms: Date.now(),
    usage_scope: 'scope-token',
    ...overrides,
  };
}

test('the Electron signer and the server verifier agree on one proof payload', () => {
  const secret = crypto.randomBytes(32);
  const record = sampleRecord();

  // Electron signs; the server verifies.
  const fromElectron = electronProof.issueSelectionProof(secret, record);
  assert.equal(fromElectron, issueSelectionProof(secret, record));
  assert.equal(verifySelectionProof(secret, { ...record, selection_proof: fromElectron }), true);

  // Both sides recompute identical payloads, field by field.
  assert.equal(electronProof.selectionProofPayload(record), JSON.stringify({
    v: 2,
    attachment_id: record.attachment_id,
    owner_id: record.owner_id,
    resolved_path: record.resolved_path,
    device: record.target_identity.device,
    inode: record.target_identity.inode,
    size: record.target_identity.size,
    mtime_ns: record.target_identity.mtime_ns,
    ctime_ns: record.target_identity.ctime_ns,
    is_dir: false,
    reference_mode: 'snapshot',
    issued_at_ms: record.issued_at_ms,
    usage_scope: 'scope-token',
  }));
});

test('a proof is refused when its path, identity, mode, scope or age no longer match', () => {
  const secret = crypto.randomBytes(32);
  const record = sampleRecord();
  const proof = issueSelectionProof(secret, record);
  assert.equal(verifySelectionProof(secret, { ...record, selection_proof: proof }), true);

  assert.equal(verifySelectionProof(secret, {
    ...record, resolved_path: 'C:\\Users\\lily\\other.txt', selection_proof: proof,
  }), false);
  assert.equal(verifySelectionProof(secret, {
    ...record, target_identity: { device: '1', inode: '2' }, selection_proof: proof,
  }), false);
  // A recycled inode repeats the device/inode pair: the times and the size a
  // re-created file carries must break the proof on their own.
  assert.equal(verifySelectionProof(secret, {
    ...record,
    target_identity: { ...record.target_identity, ctime_ns: '1700000000000000002' },
    selection_proof: proof,
  }), false);
  assert.equal(verifySelectionProof(secret, {
    ...record,
    target_identity: { ...record.target_identity, size: '18' },
    selection_proof: proof,
  }), false);
  // A partial identity is refused as a match even when its HMAC is valid:
  // completeness is enforced where identities are compared, not by the MAC.
  assert.equal(identityMatches(record.target_identity, {
    device: record.target_identity.device, inode: record.target_identity.inode,
  }), false);
  assert.equal(identityMatches(record.target_identity, { ...record.target_identity }), true);
  assert.equal(identityMatches(record.target_identity, {
    ...record.target_identity, mtime_ns: '1700000000000000009',
  }), false);
  assert.equal(verifySelectionProof(secret, {
    ...record, reference_mode: 'live', selection_proof: proof,
  }), false);
  assert.equal(verifySelectionProof(secret, {
    ...record, usage_scope: 'another-scope', selection_proof: proof,
  }), false);
  assert.equal(verifySelectionProof(secret, {
    ...record,
    issued_at_ms: record.issued_at_ms - CHAT_PATH_SELECTION_TTL_MS - 1000,
    selection_proof: issueSelectionProof(secret, {
      ...record, issued_at_ms: record.issued_at_ms - CHAT_PATH_SELECTION_TTL_MS - 1000,
    }),
  }), false);
  assert.equal(verifySelectionProof(secret, { ...record, selection_proof: 'nonsense' }), false);
});

test('a revocation notice is only accepted with the shared secret over the sorted ids', () => {
  const secret = crypto.randomBytes(32);
  const ids = ['id-b', 'id-a'];
  const sorted = [...ids].sort();
  const signature = signSelectionNotice(secret, 'revoke_selections', sorted);
  assert.equal(verifySelectionNotice(secret, 'revoke_selections', sorted, signature), true);
  assert.equal(verifySelectionNotice(secret, 'revoke_selections', ids, signature), false);
  assert.equal(verifySelectionNotice(crypto.randomBytes(32), 'revoke_selections', sorted, signature), false);
  assert.equal(verifySelectionNotice(secret, 'other_kind', sorted, signature), false);
});

test('the selection secret is created once and reused from the state directory', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-path-secret-'));
  try {
    const first = loadOrCreateSelectionSecret({ stateDir: dir });
    const second = loadOrCreateSelectionSecret({ stateDir: dir });
    assert.equal(first.secretPath, second.secretPath);
    assert.equal(first.secret.equals(second.secret), true);
    assert.equal(first.secret.length, 32);
    const stored = JSON.parse(fs.readFileSync(first.secretPath, 'utf8'));
    assert.equal(stored.schema_version, 1);
    assert.equal(Buffer.from(stored.key_b64, 'base64').length, 32);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
