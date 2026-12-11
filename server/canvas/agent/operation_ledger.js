import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { CanvasAgentError, requireAuthenticatedCanvasCaller } from './errors.js';

const RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const HASH = /^(?:sha256:)?[a-f0-9]{64}$/i;

function identifier(value, field) {
  const output = String(value || '');
  if (!RECORD_ID.test(output)) {
    throw new CanvasAgentError('CANVAS_SPEC_INVALID', `${field} is invalid.`);
  }
  return output;
}

function appendOwnerOnly(filePath, record) {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(directory, 0o700); } catch {}
  const handle = fs.openSync(filePath, 'a', 0o600);
  try {
    fs.writeFileSync(handle, `${JSON.stringify(record)}\n`, 'utf8');
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  try { fs.chmodSync(filePath, 0o600); } catch {}
}

export class CanvasOperationLedger {
  constructor({
    root,
    now,
    append = appendOwnerOnly,
    retentionDays = 31,
  } = {}) {
    if (!root) throw new TypeError('CanvasOperationLedger requires a sidecar root');
    this.root = path.join(root, 'operations');
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this.append = append;
    this.retentionDays = Math.max(1, Math.min(Number(retentionDays) || 31, 366));
  }

  files() {
    if (!fs.existsSync(this.root)) return [];
    return fs.readdirSync(this.root)
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
      .sort()
      .reverse()
      .slice(0, this.retentionDays)
      .map((name) => path.join(this.root, name));
  }

  prune() {
    if (!fs.existsSync(this.root)) return;
    const expired = fs.readdirSync(this.root)
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
      .sort()
      .reverse()
      .slice(this.retentionDays);
    for (const name of expired) {
      try {
        fs.unlinkSync(path.join(this.root, name));
      } catch {}
    }
  }

  find({ operation_id: operationId, kind, caller }) {
    requireAuthenticatedCanvasCaller(caller);
    const safeOperationId = identifier(operationId, 'operation_id');
    const safeKind = identifier(kind, 'kind');
    for (const filePath of this.files()) {
      let lines;
      try {
        lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean).reverse();
      } catch {
        continue;
      }
      for (const line of lines) {
        try {
          const record = JSON.parse(line);
          if (
            record.operation_id === safeOperationId
            && record.kind === safeKind
            && record.principal_type === caller.principal_type
            && record.principal_id === caller.principal_id
          ) {
            return record;
          }
        } catch {}
      }
    }
    return null;
  }

  check({
    operation_id: operationId,
    kind,
    caller,
    request_hash: requestHash,
  }) {
    if (!HASH.test(String(requestHash || ''))) {
      throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'request_hash is invalid.');
    }
    const record = this.find({ operation_id: operationId, kind, caller });
    if (!record) return null;
    if (record.request_hash !== requestHash) {
      throw new CanvasAgentError(
        'CANVAS_IDEMPOTENCY_CONFLICT',
        'operation_id was already used with a different normalized request.',
        { status: 409 },
      );
    }
    return record;
  }

  record({
    operation_id: operationId,
    kind,
    caller,
    request_hash: requestHash,
    spec_hash: specHash,
    status = 'completed',
    canvas_id: canvasId,
    proposal_id: proposalId,
    grant_id: grantId,
    revision,
    node_count: nodeCount,
    edge_count: edgeCount,
    risk,
  }) {
    requireAuthenticatedCanvasCaller(caller);
    if (!HASH.test(String(requestHash || '')) || (specHash && !HASH.test(String(specHash)))) {
      throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'Operation hash is invalid.');
    }
    const timestamp = this.now();
    const record = {
      schema: 'hashi_canvas_operation_receipt/v1',
      operation_id: identifier(operationId, 'operation_id'),
      kind: identifier(kind, 'kind'),
      principal_type: caller.principal_type,
      principal_id: caller.principal_id,
      request_hash: requestHash,
      ...(specHash ? { spec_hash: specHash } : {}),
      status: identifier(status, 'status'),
      ...(canvasId ? { canvas_id: identifier(canvasId, 'canvas_id') } : {}),
      ...(proposalId ? { proposal_id: identifier(proposalId, 'proposal_id') } : {}),
      ...(grantId ? { grant_id: identifier(grantId, 'grant_id') } : {}),
      ...(Number.isSafeInteger(revision) ? { revision } : {}),
      ...(Number.isSafeInteger(nodeCount) ? { node_count: nodeCount } : {}),
      ...(Number.isSafeInteger(edgeCount) ? { edge_count: edgeCount } : {}),
      ...(risk ? { risk: identifier(risk, 'risk') } : {}),
      timestamp,
    };
    this.append(path.join(this.root, `${timestamp.slice(0, 10)}.jsonl`), record);
    this.prune();
    return record;
  }

  /**
   * Audit one call that arrived on the cross-machine Agent entry.
   *
   * A rejected signature has no verified identity, so `claimed_principal_id`
   * records the Agent id the caller asserted (or `unknown`). It is written to
   * the same daily ledger as the object receipts so a single query by Agent id
   * returns both what was done and what was refused. Nothing here grants or
   * withholds access: the call is already decided when this is written.
   */
  recordAccess({
    action,
    caller = null,
    claimed_principal_id: claimedPrincipalId = '',
    request_hash: requestHash = '',
    status,
    canvas_id: canvasId = '',
    proposal_id: proposalId = '',
    declared_canvas_id: declaredCanvasId = '',
    reason = '',
    detail = '',
  }) {
    const claimed = String(caller?.principal_id || claimedPrincipalId || '').trim();
    const record = {
      schema: 'hashi_agent_access_audit/v1',
      kind: `agent_access.${identifier(action, 'action')}`,
      principal_type: String(caller?.principal_type || 'agent').slice(0, 32),
      principal_id: RECORD_ID.test(claimed) ? claimed : 'unknown',
      request_hash: HASH.test(String(requestHash || ''))
        ? String(requestHash).replace(/^sha256:/i, '').toLowerCase()
        : crypto.createHash('sha256').update(String(requestHash || ''), 'utf8').digest('hex'),
      status: identifier(status, 'status'),
      ...(RECORD_ID.test(String(canvasId || '')) ? { canvas_id: String(canvasId) } : {}),
      // A refused or failed apply names its proposal, not its Canvas: keep the
      // one target the request actually carried so the row can be followed
      // back to the proposal and, when the store could resolve it, the Canvas.
      ...(RECORD_ID.test(String(proposalId || '')) ? { proposal_id: String(proposalId) } : {}),
      // The Canvas the request claimed, when that is not the one the call was
      // held to. `canvas_id` above is the verified target; this is the claim,
      // kept so a mismatch can be followed up rather than silently dropped.
      ...(
        RECORD_ID.test(String(declaredCanvasId || ''))
        && String(declaredCanvasId) !== String(canvasId || '')
          ? { declared_canvas_id: String(declaredCanvasId) }
          : {}
      ),
      ...(reason ? { reason: String(reason).slice(0, 120) } : {}),
      ...(detail ? { detail: String(detail).slice(0, 240) } : {}),
      timestamp: this.now(),
    };
    this.append(path.join(this.root, `${record.timestamp.slice(0, 10)}.jsonl`), record);
    this.prune();
    return record;
  }

  /** Newest-first Agent-entry audit rows, optionally for one Agent. */
  listAccess({ principal_id: principalId = '', limit = 50 } = {}) {
    const wanted = String(principalId || '').trim();
    const rows = [];
    const maximum = Math.max(1, Math.min(Math.trunc(Number(limit) || 50), 500));
    for (const filePath of this.files()) {
      let lines;
      try {
        lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean).reverse();
      } catch {
        continue;
      }
      for (const line of lines) {
        let record;
        try {
          record = JSON.parse(line);
        } catch {
          continue;
        }
        if (record?.schema !== 'hashi_agent_access_audit/v1') continue;
        if (wanted && record.principal_id !== wanted) continue;
        rows.push(record);
        if (rows.length >= maximum) return rows;
      }
    }
    return rows;
  }
}
