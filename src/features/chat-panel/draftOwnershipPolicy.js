function snapshot(value) {
  if (
    !value
    || typeof value.text !== 'string'
    || !Array.isArray(value.attachmentIds)
    || value.attachmentIds.some((id) => typeof id !== 'string')
  ) throw new TypeError('invalid_local_draft');
  return Object.freeze({
    text: value.text,
    attachmentIds: Object.freeze([...value.attachmentIds]),
  });
}

function same(left, right) {
  return left.text === right.text
    && left.attachmentIds.length === right.attachmentIds.length
    && left.attachmentIds.every((id, index) => id === right.attachmentIds[index]);
}

function baseline(state) {
  return snapshot({
    text: state.lastSyncedText || '',
    attachmentIds: state.lastSyncedAttachmentIds || [],
  });
}

function sequence(state) {
  if (state.localEditSeq === undefined) state.localEditSeq = 0;
  if (!Number.isSafeInteger(state.localEditSeq) || state.localEditSeq < 0) {
    throw new TypeError('invalid_edit_sequence');
  }
  return state.localEditSeq;
}

export function noteLocalDraftEdit(state) {
  const current = sequence(state);
  if (current === Number.MAX_SAFE_INTEGER) throw new RangeError('edit_sequence_exhausted');
  state.localEditSeq = current + 1;
  return state.localEditSeq;
}

export function beginDraftOperation(state, kind, readLocal, submitted = null) {
  if (!['pull', 'save'].includes(kind) || typeof readLocal !== 'function') {
    throw new TypeError('invalid_draft_operation');
  }
  if (typeof state.scopeToken !== 'string' || !state.scopeToken) {
    throw new TypeError('scope_required');
  }
  const local = snapshot(readLocal());
  return Object.freeze({
    owner: state,
    scopeToken: state.scopeToken,
    kind,
    editSeq: sequence(state),
    local,
    submitted: kind === 'save' ? snapshot(submitted || local) : null,
    baseline: baseline(state),
    baselineRevision: state.serverRevision || 0,
  });
}

function decodeReply(reply) {
  if (
    !reply
    || !Number.isSafeInteger(reply.revision)
    || reply.revision < 0
    || typeof reply.scope_token !== 'string'
    || !Array.isArray(reply.attachments)
    || reply.attachments.some((item) => !item || typeof item.attachment_id !== 'string')
  ) throw new TypeError('invalid_draft_reply');
  if (reply.deleted !== true && typeof reply.text !== 'string') {
    throw new TypeError('invalid_draft_reply');
  }
  const attachments = reply.deleted === true ? [] : reply.attachments.map((item) => ({ ...item }));
  return {
    ...reply,
    attachments,
    local: snapshot({
      text: reply.deleted === true ? '' : reply.text,
      attachmentIds: attachments.map((item) => item.attachment_id),
    }),
  };
}

function acknowledge(state, reply) {
  state.serverRevision = reply.revision;
  state.localRevision = reply.revision;
  state.lastSyncedText = reply.local.text;
  state.lastSyncedAttachmentIds = [...reply.local.attachmentIds];
  state.lastSyncedAttachments = reply.attachments;
  state.serverDeleted = reply.deleted === true;
  state.conflict = null;
}

function conflict(state, remote) {
  state.conflict = {
    remoteText: remote.local.text,
    remoteRevision: remote.revision,
    remoteUpdatedAt: remote.updated_at ?? null,
    remoteAttachments: remote.attachments,
    remoteAttachmentIds: [...remote.local.attachmentIds],
    remoteDeleted: remote.deleted === true,
  };
  state.syncStatus = 'conflict';
  return { kind: 'conflict', preserveLocal: true, conflict: state.conflict };
}

export function completeDraftOperation(
  state,
  ticket,
  response,
  { readLocal, applyLocal, mode = 'chat' },
) {
  if (ticket.owner !== state || ticket.scopeToken !== state.scopeToken) {
    return { kind: 'stale_owner' };
  }
  const remote = decodeReply(response);
  if (remote.scope_token !== ticket.scopeToken) throw new Error('draft_scope_mismatch');
  if (remote.revision < (state.serverRevision || 0)) return { kind: 'stale_revision' };
  const latest = snapshot(readLocal());
  const unchanged = sequence(state) === ticket.editSeq && same(latest, ticket.local);
  if (remote.conflict === true) return conflict(state, remote);

  if (ticket.kind === 'save') {
    if (!same(remote.local, ticket.submitted)) return conflict(state, remote);
    acknowledge(state, remote);
    const converged = same(latest, remote.local);
    state.syncStatus = converged
      ? (latest.text || latest.attachmentIds.length ? 'saved' : 'idle')
      : 'syncing';
    return { kind: 'acknowledged', localUnchanged: unchanged, needsSave: !converged };
  }

  if (
    remote.deleted === true
    && state.serverDeleted
    && remote.revision === state.serverRevision
    && !same(latest, remote.local)
  ) {
    return { kind: 'already_acknowledged_clear', needsSave: true, preserveLocal: true };
  }
  if (same(latest, remote.local)) {
    acknowledge(state, remote);
    state.syncStatus = latest.text || latest.attachmentIds.length ? 'saved' : 'idle';
    return { kind: 'converged', preserveLocal: true };
  }
  if (remote.revision === 0 && !remote.local.text && !remote.local.attachmentIds.length) {
    return {
      kind: 'empty_remote',
      needsSave: Boolean(latest.text || latest.attachmentIds.length),
      preserveLocal: true,
    };
  }
  if (mode === 'simple' && remote.deleted !== true) {
    return { kind: 'available', preserveLocal: true, remote };
  }
  if (!unchanged || !same(ticket.local, ticket.baseline)) return conflict(state, remote);
  applyLocal(remote.local, {
    source: 'remote_adopt',
    updatedAt: remote.updated_at ?? null,
    attachments: remote.attachments,
  });
  acknowledge(state, remote);
  state.syncStatus = remote.local.text || remote.local.attachmentIds.length ? 'saved' : 'idle';
  return { kind: 'adopted', preserveLocal: false, remote };
}
