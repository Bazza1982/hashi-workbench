import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { validateCanvasId } from '../../canvas_store.js';
import { matchesNamespacedContract } from '../../../shared/namespaced_contract.js';
import { CanvasAgentError } from './errors.js';
import { readJsonOr, writeAtomicJson } from './sidecar_storage.js';

const PROPOSAL_ID = /^cprop-[A-Za-z0-9-]{8,80}$/;
const INTERNAL_SCHEMA = 'hashi_canvas_proposal_internal/v1';
const TOMBSTONE_SCHEMA = 'hashi_canvas_proposal_tombstone/v1';

function canonicalProposalSchema(value) {
  if (matchesNamespacedContract(value, INTERNAL_SCHEMA)) return INTERNAL_SCHEMA;
  if (matchesNamespacedContract(value, TOMBSTONE_SCHEMA)) return TOMBSTONE_SCHEMA;
  return null;
}

function contentFreeDiff(record) {
  const changeCounts = structuredClone(record.diff?.change_counts || record.change_counts || {});
  return {
    nodes_added: [],
    nodes_updated: [],
    nodes_removed: [],
    nodes_moved: [],
    edges_added: [],
    edges_updated: [],
    edges_removed: [],
    bindings_changed: [],
    approval_configuration_changed: [],
    warnings: [],
    change_counts: changeCounts,
    risk: record.risk || 'low',
    empty: Object.values(changeCounts).every((count) => Number(count) === 0),
  };
}

function publicProposal(record, now) {
  const tombstone = canonicalProposalSchema(record.schema) === TOMBSTONE_SCHEMA;
  const expired = record.status === 'ready' && Date.parse(record.expires_at) <= Date.parse(now);
  return {
    schema: 'hashi_canvas_proposal/v1',
    proposal_id: record.proposal_id,
    canvas_id: record.canvas_id,
    base_revision: record.base_revision,
    base_document_hash: record.base_document_hash,
    created_at: record.created_at,
    updated_at: record.updated_at,
    expires_at: record.expires_at,
    created_by: structuredClone(record.created_by),
    operation_id: record.operation_id,
    status: expired ? 'expired' : record.status,
    content_available: !tombstone,
    summary: tombstone ? null : record.summary,
    spec_hash: tombstone ? null : record.spec_hash,
    compiled_change_hash: tombstone ? null : record.compiled_change_hash,
    diff: tombstone
      ? contentFreeDiff(record)
      : structuredClone(record.diff),
    risk: record.risk,
    required_confirmation: tombstone ? null : record.required_confirmation,
    source_binding_id: tombstone ? null : record.source_binding_id || null,
    applied_revision: record.applied_revision || null,
  };
}

function expiredAt(record, now) {
  const expiry = Date.parse(record?.expires_at);
  return Number.isFinite(expiry) && expiry <= Date.parse(now);
}

function proposalTombstone(record, now) {
  return {
    schema: TOMBSTONE_SCHEMA,
    proposal_id: record.proposal_id,
    canvas_id: record.canvas_id,
    base_revision: record.base_revision,
    created_at: record.created_at,
    updated_at: now,
    expires_at: record.expires_at,
    created_by: structuredClone(record.created_by),
    operation_id: record.operation_id,
    status: record.status === 'ready' ? 'expired' : record.status,
    risk: record.risk,
    change_counts: structuredClone(record.diff?.change_counts || {}),
    applied_revision: record.applied_revision || null,
  };
}

export class CanvasProposalStore {
  constructor({
    root,
    now,
    writeFile = writeAtomicJson,
    ttlMs = 24 * 60 * 60 * 1000,
    maximumTombstones = 4096,
  } = {}) {
    if (!root) throw new TypeError('CanvasProposalStore requires a sidecar root');
    this.root = path.join(root, 'proposals');
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this.writeFile = writeFile;
    this.ttlMs = Math.max(60_000, Math.min(Number(ttlMs) || 86_400_000, 7 * 86_400_000));
    this.maximumTombstones = Math.max(
      128,
      Math.min(Number(maximumTombstones) || 4096, 65_536),
    );
    this.compactExpired();
  }

  path(proposalIdValue) {
    const proposalId = String(proposalIdValue || '');
    if (!PROPOSAL_ID.test(proposalId)) {
      throw new CanvasAgentError('CANVAS_REFERENCE_UNRESOLVED', 'Canvas proposal was not found.', {
        rpcMessage: 'NOT_FOUND',
        status: 404,
      });
    }
    return path.join(this.root, `${proposalId}.json`);
  }

  create(value) {
    this.compactExpired();
    const proposalId = value?.proposal_id || `cprop-${crypto.randomUUID()}`;
    const filePath = this.path(proposalId);
    if (fs.existsSync(filePath)) {
      throw new CanvasAgentError(
        'CANVAS_IDEMPOTENCY_CONFLICT',
        'Canvas proposal already exists.',
        { status: 409 },
      );
    }
    const createdAt = value?.created_at || this.now();
    const confirmationToken = crypto.randomBytes(32).toString('base64url');
    const record = {
      schema: INTERNAL_SCHEMA,
      ...structuredClone(value),
      proposal_id: proposalId,
      canvas_id: validateCanvasId(value.canvas_id),
      created_at: createdAt,
      updated_at: createdAt,
      expires_at: value?.expires_at
        || new Date(Date.parse(createdAt) + this.ttlMs).toISOString(),
      status: value?.status || 'ready',
      confirmation_hash: value?.confirmation_hash
        || crypto.createHash('sha256').update(confirmationToken, 'utf8').digest('hex'),
    };
    this.writeFile(filePath, record);
    return {
      proposal: publicProposal(record, this.now()),
      confirmation_token: confirmationToken,
    };
  }

  getInternal(proposalId) {
    const filePath = this.path(proposalId);
    let record = readJsonOr(filePath, null);
    const schema = canonicalProposalSchema(record?.schema);
    if (!record || !schema) {
      throw new CanvasAgentError('CANVAS_REFERENCE_UNRESOLVED', 'Canvas proposal was not found.', {
        rpcMessage: 'NOT_FOUND',
        status: 404,
      });
    }
    record = { ...record, schema };
    if (record.schema === INTERNAL_SCHEMA && expiredAt(record, this.now())) {
      record = proposalTombstone(record, this.now());
      this.writeFile(filePath, record);
      this.pruneTombstones();
    }
    return record;
  }

  get(proposalId) {
    return publicProposal(this.getInternal(proposalId), this.now());
  }

  update(proposalId, update) {
    const current = this.getInternal(proposalId);
    if (current.schema === TOMBSTONE_SCHEMA) {
      throw new CanvasAgentError(
        'CANVAS_PROPOSAL_EXPIRED',
        'Canvas proposal content has expired and cannot be changed.',
        { status: 409 },
      );
    }
    const next = typeof update === 'function'
      ? update(structuredClone(current))
      : { ...current, ...structuredClone(update) };
    next.schema = INTERNAL_SCHEMA;
    next.proposal_id = current.proposal_id;
    next.canvas_id = current.canvas_id;
    next.created_at = current.created_at;
    next.updated_at = this.now();
    this.writeFile(this.path(proposalId), next);
    return publicProposal(next, this.now());
  }

  listForCanvas(canvasIdValue) {
    const canvasId = validateCanvasId(canvasIdValue);
    if (!fs.existsSync(this.root)) return [];
    return fs.readdirSync(this.root)
      .filter((name) => /^cprop-[A-Za-z0-9-]{8,80}\.json$/.test(name))
      .flatMap((name) => {
        try {
          const record = this.get(name.slice(0, -5));
          return record.canvas_id === canvasId ? [record] : [];
        } catch {
          return [];
        }
      })
      .sort((left, right) => right.created_at.localeCompare(left.created_at));
  }

  compactExpired() {
    if (!fs.existsSync(this.root)) return;
    const now = this.now();
    for (const name of fs.readdirSync(this.root)) {
      if (!/^cprop-[A-Za-z0-9-]{8,80}\.json$/.test(name)) continue;
      const filePath = path.join(this.root, name);
      const record = readJsonOr(filePath, null);
      if (canonicalProposalSchema(record?.schema) !== INTERNAL_SCHEMA || !expiredAt(record, now)) continue;
      this.writeFile(filePath, proposalTombstone(record, now));
    }
    this.pruneTombstones();
  }

  pruneTombstones() {
    if (!fs.existsSync(this.root)) return;
    const tombstones = fs.readdirSync(this.root)
      .filter((name) => /^cprop-[A-Za-z0-9-]{8,80}\.json$/.test(name))
      .flatMap((name) => {
        const filePath = path.join(this.root, name);
        const record = readJsonOr(filePath, null);
        return canonicalProposalSchema(record?.schema) === TOMBSTONE_SCHEMA
          ? [{ filePath, updatedAt: String(record.updated_at || record.expires_at || '') }]
          : [];
      })
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    for (const record of tombstones.slice(this.maximumTombstones)) {
      try {
        fs.unlinkSync(record.filePath);
      } catch {}
    }
  }
}
