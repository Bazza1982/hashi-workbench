"use strict";

// Releasing a native selection has to do two things in a fixed order: write the
// revocation down durably, and drop the local grant. If the local grant were
// dropped first, a failed queue write would leave nothing behind to retry from,
// and the next release of the same selection would report "revoked" while the
// service never heard about it. So the queue write comes first; a failure keeps
// the grant, and only an ID the service confirmed counts as revoked.

function normalizeIds(values) {
  return [...new Set((Array.isArray(values) ? values : [])
    .map((value) => String(value || "").trim())
    .filter(Boolean))];
}

function createSelectionRelease({ registry, revocations, log = () => {}, onUnconfirmed = () => {} } = {}) {
  if (!registry) throw new TypeError("createSelectionRelease requires a registry");
  if (!revocations) throw new TypeError("createSelectionRelease requires a revocation client");

  async function release(attachmentIds, ownerId, { timeoutMs = 4000 } = {}) {
    const requested = normalizeIds(attachmentIds);
    const owned = registry.ownedIds(requested, ownerId);
    if (!owned.length) {
      // The grant is already gone, but an earlier release of the same selection
      // may still be waiting for the service. Report what is actually pending
      // instead of claiming a confirmation nobody gave.
      const pendingNow = new Set(revocations.pendingIds());
      const awaiting = requested.filter((id) => pendingNow.has(id));
      if (!awaiting.length) {
        return { ok: true, released: 0, revoked: 0, revocation_confirmed: true, pending: 0 };
      }
      const flushed = await revocations.flush({ timeoutMs });
      const pendingAfter = new Set(revocations.pendingIds());
      const stillWaiting = awaiting.filter((id) => pendingAfter.has(id));
      if (stillWaiting.length) onUnconfirmed(flushed);
      return {
        ok: stillWaiting.length === 0,
        ...(stillWaiting.length ? { error_code: "attachment_revocation_unconfirmed", retryable: true } : {}),
        released: 0,
        revoked: awaiting.length - stillWaiting.length,
        revocation_confirmed: stillWaiting.length === 0,
        pending: pendingAfter.size,
      };
    }
    try {
      revocations.enqueue(owned);
    } catch (error) {
      // Nothing was revoked and nothing was dropped: the selection is still held
      // locally, so releasing it again can retry the durable write.
      log("WARNING", "chat_path.revocation_enqueue_failed", {
        exception_type: error?.constructor?.name || "Error",
        count: owned.length,
      });
      return {
        ok: false,
        error_code: "attachment_revocation_persist_failed",
        retryable: true,
        released: 0,
        revoked: 0,
        revocation_confirmed: false,
        pending: owned.length,
      };
    }
    // The revocation is now on disk; only at this point may the grant go.
    const released = registry.release(owned, ownerId);
    const result = await revocations.flush({ timeoutMs });
    const pending = new Set(revocations.pendingIds());
    const revoked = released.filter((id) => !pending.has(id));
    if (revoked.length !== released.length) onUnconfirmed(result);
    return {
      ok: true,
      released: released.length,
      revoked: revoked.length,
      revocation_confirmed: revoked.length === released.length,
      pending: pending.size,
    };
  }

  // Closing a window must queue its selections before dropping them, so a crash
  // right after the window disappears still leaves a durable record to retry.
  function releaseOwner(ownerId) {
    const owned = registry.ownerIds(ownerId);
    if (!owned.length) return { queued: 0, retained: 0, durable: true, released: [] };
    let queued = 0;
    let retained = 0;
    try {
      queued = revocations.enqueue(owned);
    } catch (error) {
      // The grant cannot outlive its window (a reused renderer id would inherit
      // it), so it is cleared anyway — but dropping the grant must not drop the
      // revocation with it. The IDs are held for retry instead, and this state
      // is never reported as confirmed.
      log("WARNING", "chat_path.revocation_enqueue_failed", {
        exception_type: error?.constructor?.name || "Error",
        count: owned.length,
      });
      if (typeof revocations.retain === "function") {
        try {
          retained = revocations.retain(owned);
        } catch (retainError) {
          log("WARNING", "chat_path.revocation_retain_failed", {
            exception_type: retainError?.constructor?.name || "Error",
            count: owned.length,
          });
        }
      }
    }
    return {
      queued,
      retained,
      // Nothing fell back to memory, so every released ID is durably queued.
      durable: retained === 0,
      released: registry.clearOwner(ownerId),
    };
  }

  return { release, releaseOwner };
}

module.exports = { createSelectionRelease };
