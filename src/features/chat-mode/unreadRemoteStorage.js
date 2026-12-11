import {
  CHAT_UNREAD_SCHEMA_VERSION,
  validateUnreadLedger,
  validateUnreadScopeToken,
} from '../../../shared/chat_unread_contract.js';
import { backgroundFetch, foregroundFetch } from '../workbench-runtime/networkPriority.js';
import { responseMediaType } from '../../../shared/http_response_facts.js';
import { ledgerCovers } from './unreadPolicy.js';

const SYNC_PATH = '/api/chat/unread-state/sync';
// Scopes per request. This is a transmission size, not a limit on what one user
// action may change: an action that needs more scopes is staged over several
// requests and published as one logical commit on the service.
export const MAX_SYNC_SCOPES = 128;
// Scopes one logical commit may change. It matches the service's state bound, so
// every group the roster can hold still commits as a single unit.
export const MAX_SYNC_COMMIT_SCOPES = 2048;
const EMPTY_SCOPES = Object.freeze([]);

// A ledger is a plain JSON value but its key order is an artifact of how it was
// built: two ledgers that say the same thing can serialize differently. Deciding
// "already uploaded" on raw JSON made every merge that reordered keys look like
// fresh content, so an unchanged ledger was re-posted in full on each poll.
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

// Ledgers are treated as immutable everywhere they are stored, so the digest is
// cached per object: computing it must not become the new per-poll cost.
const ledgerDigests = new WeakMap();

function ledgerDigest(ledger) {
  if (!ledger || typeof ledger !== 'object') return canonicalJson(ledger);
  const cached = ledgerDigests.get(ledger);
  if (cached !== undefined) return cached;
  const digest = canonicalJson(ledger);
  ledgerDigests.set(ledger, digest);
  return digest;
}

function remoteError(code, status = 0) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function responseRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw remoteError('unread_sync_response_invalid');
  }
  const scopeToken = validateUnreadScopeToken(value.scope_token);
  const errorCode = typeof value.error_code === 'string' && value.error_code ? value.error_code : null;
  if (errorCode) {
    return { scopeToken, revision: 0, ledger: null, errorCode };
  }
  const revision = Number(value.revision);
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw remoteError('unread_sync_response_invalid');
  }
  const ledger = value.ledger === undefined || value.ledger === null
    ? null : validateUnreadLedger(value.ledger);
  return { scopeToken, revision, ledger, errorCode: null };
}

/**
 * Delta-aware client for the Workbench-owned unread service. Every call lists
 * active scopes, but uploads a ledger only when the local candidate changed.
 *
 * `atomic: true` marks the call as one user action: it must reach the service as
 * one commit. A single request already is one, so only an action that outgrows
 * `MAX_SYNC_SCOPES` opens a logical commit and stages the rest into it.
 */
export function createUnreadRemoteStorage(environment = globalThis) {
  const revisions = new Map();
  const submitted = new Map();
  const acknowledged = new Map();
  const activeRequests = new Set();
  let closed = false;

  // A user action is a foreground request: it must not queue behind background
  // polling, and starting one preempts an interruptible read already in flight
  // (the scheduler transparently resumes that read afterwards).
  async function postSync(payload, { foreground = false } = {}) {
    // A closed client must not start new work: a verification read launched
    // after close would never be released and would hold the queue.
    if (closed) throw remoteError('unread_sync_closed');
    const controller = new AbortController();
    activeRequests.add(controller);
    try {
      let response;
      try {
        response = await (foreground ? foregroundFetch : backgroundFetch)(SYNC_PATH, {
          method: 'POST',
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        }, environment.fetch.bind(environment));
      } catch { throw remoteError('unread_sync_unavailable'); }
      const mediaType = responseMediaType(response?.headers?.get?.('content-type'));
      if (!response?.ok) {
        const error = remoteError('unread_sync_failed', Number(response?.status) || 0);
        if (mediaType === 'application/json' || mediaType?.endsWith('+json')) {
          try {
            const rejected = await response.json();
            if (/^chat_unread_[a-z_]{1,60}$/.test(rejected?.error_code || '')) {
              error.serverCode = rejected.error_code;
            }
            if (Array.isArray(rejected?.durable_scopes)
              && rejected.durable_scopes.length <= MAX_SYNC_COMMIT_SCOPES) {
              error.durableScopes = rejected.durable_scopes;
            }
            // Records the service could neither restore nor confirm. They are
            // not failures: their outcome is simply unknown.
            if (Array.isArray(rejected?.unverified_scopes)
              && rejected.unverified_scopes.length <= MAX_SYNC_COMMIT_SCOPES) {
              error.unverifiedScopes = rejected.unverified_scopes;
            }
          } catch { /* A malformed error response still carries its HTTP status. */ }
        } else {
          controller.abort();
        }
        throw error;
      }
      try { return await response.json(); } catch { throw remoteError('unread_sync_response_invalid'); }
    } finally {
      activeRequests.delete(controller);
    }
  }

  function applyReceipt(body, scopes, { maxScopes = MAX_SYNC_SCOPES } = {}) {
    if (!body || body.schema_version !== CHAT_UNREAD_SCHEMA_VERSION
      || body.committed !== true
      || !Number.isSafeInteger(body.revision) || body.revision < 0
      || !Array.isArray(body.scopes) || body.scopes.length > maxScopes) {
      throw remoteError('unread_sync_response_invalid');
    }
    const requested = new Map(scopes.map((item) => [item.scope_token, item]));
    const returned = new Set();
    const returnedLedgers = new Map();
    const pendingRevisions = new Map();
    const ledgers = {};
    const scopeErrors = {};
    for (const raw of body.scopes) {
      const item = responseRecord(raw);
      if (!requested.has(item.scopeToken) || returned.has(item.scopeToken)) {
        throw remoteError('unread_sync_response_invalid');
      }
      returned.add(item.scopeToken);
      if (item.errorCode) {
        scopeErrors[item.scopeToken] = item.errorCode;
        continue;
      }
      pendingRevisions.set(item.scopeToken, item.revision);
      if (item.ledger) {
        ledgers[item.scopeToken] = item.ledger;
        returnedLedgers.set(item.scopeToken, item.ledger);
      }
    }
    // Validate the entire receipt before acknowledging any scope. A malformed
    // later row must not suppress an earlier scope's retry or advance its cursor.
    for (const request of scopes) {
      if (request.ledger && !returned.has(request.scope_token)) {
        throw remoteError('unread_sync_response_invalid');
      }
    }
    // A row that carries the stored ledger states exactly what the service
    // holds. Recording that content as acknowledged — only now that the whole
    // receipt has been validated — is what keeps a fresh page load, which reads
    // its state back before writing anything, from pushing every scope's whole
    // ledger back up as if it were new.
    for (const [scope, ledger] of returnedLedgers) acknowledged.set(scope, ledgerDigest(ledger));
    for (const [scope, revision] of pendingRevisions) revisions.set(scope, revision);
    for (const request of scopes) {
      if (request.ledger && !scopeErrors[request.scope_token]) {
        submitted.set(
          request.scope_token,
          // The server may return a merged ledger that differs from the local
          // candidate. Treat the submitted candidate as acknowledged; otherwise
          // every render re-uploads the same full ledger forever. A later poll
          // still receives the authoritative merged ledger through `ledgers`.
          request._digest,
        );
        acknowledged.set(
          request.scope_token,
          returnedLedgers.has(request.scope_token)
            ? ledgerDigest(returnedLedgers.get(request.scope_token))
            : request._digest,
        );
      }
    }
    // Report which candidates this exchange really settled: only a scope whose
    // exact candidate travelled in this request (or was already acknowledged
    // with that same content) may be treated as committed by its caller.
    const uploaded = {};
    for (const request of scopes) {
      if (scopeErrors[request.scope_token]) continue;
      const carried = request.ledger !== undefined
        || submitted.get(request.scope_token) === request._digest
        || acknowledged.get(request.scope_token) === request._digest;
      if (carried) uploaded[request.scope_token] = request._serialized;
    }
    return { revision: body.revision, ledgers, scopeErrors, uploaded };
  }

  async function syncBatch(scopes, options) {
    const payload = {
      schema_version: CHAT_UNREAD_SCHEMA_VERSION,
      scopes: scopes.map(({ _serialized, _digest, ...scope }) => scope),
    };
    return applyReceipt(await postSync(payload, options), scopes);
  }

  /** A durable row, whether it arrived over HTTP or was read back as a record. */
  function rowRecord(row) {
    if (!row || typeof row !== 'object') return null;
    if (typeof row.scope_token === 'string') {
      try { return responseRecord(row); } catch { return null; }
    }
    if (typeof row.scopeToken === 'string' && Number.isSafeInteger(row.revision)
      && row.revision >= 0) {
      return row;
    }
    return null;
  }

  /** Which of these candidates a set of durable rows really settled. */
  function outcomeFromRows(rows, scopes, { unverified = EMPTY_SCOPES } = {}) {
    const requested = new Map(scopes.map((item) => [item.scope_token, item]));
    const committedScopes = [];
    const ledgers = {};
    const uploaded = {};
    let revision = 0;
    for (const row of Array.isArray(rows) ? rows : []) {
      const item = rowRecord(row);
      if (!item) continue;
      const candidate = requested.get(item.scopeToken);
      if (!candidate || committedScopes.includes(item.scopeToken)) continue;
      // The stored ledger has to cover what this exchange asked for. A record
      // that still sits at an older watermark is a record this write did not
      // change, so counting it as committed would tell the page a group landed
      // when only part of it did.
      if (candidate.ledger !== undefined
        && (!item.ledger || !ledgerCovers(item.ledger, candidate.ledger))) continue;
      committedScopes.push(item.scopeToken);
      if (item.ledger) ledgers[item.scopeToken] = item.ledger;
      uploaded[item.scopeToken] = candidate._serialized;
      if (item.revision > revision) revision = item.revision;
    }
    const done = new Set(committedScopes);
    const unknown = new Set(unverified.filter((token) => !done.has(token)));
    return {
      revision,
      ledgers,
      scopeErrors: {},
      committedScopes,
      uploaded,
      failedScopes: scopes
        .map((item) => item.scope_token)
        .filter((token) => !done.has(token) && !unknown.has(token)),
      unverifiedScopes: [...unknown],
    };
  }

  /**
   * Did the service actually answer? A connection that never delivered a
   * response — or a gateway failure with no service error code — leaves the
   * write's fate open. The service's own refusal always carries its code.
   */
  function outcomeIsUnknown(error) {
    if (error?.serverCode) return false;
    if (error?.code === 'unread_sync_unavailable') return true;
    return (Number(error?.status) || 0) >= 500;
  }

  /**
   * Ask the service what it holds for these scopes. Used when a write's receipt
   * never arrived: reading the records back decides what the page is told,
   * instead of turning a broken connection into "nothing happened".
   */
  async function pullHeldScopes(scopes) {
    const held = new Map();
    const unread = new Set();
    // The service answers at most MAX_SYNC_SCOPES scopes per request, so a group
    // bigger than that is read back in as many requests as it took to write. A
    // single oversized read used to be refused outright, which left a large
    // group's real outcome unknowable exactly when it mattered most.
    for (let offset = 0; offset < scopes.length; offset += MAX_SYNC_SCOPES) {
      const batch = scopes.slice(offset, offset + MAX_SYNC_SCOPES);
      let body;
      try {
        body = await postSync({
          schema_version: CHAT_UNREAD_SCHEMA_VERSION,
          // A zero baseline makes the service report every record it holds.
          scopes: batch.map((item) => ({ scope_token: item.scope_token, known_revision: 0 })),
        });
      } catch {
        for (const item of batch) unread.add(item.scope_token);
        continue;
      }
      if (!body || body.schema_version !== CHAT_UNREAD_SCHEMA_VERSION || body.committed !== true
        || !Array.isArray(body.scopes) || body.scopes.length > MAX_SYNC_SCOPES) {
        for (const item of batch) unread.add(item.scope_token);
        continue;
      }
      for (const raw of body.scopes) {
        const item = responseRecord(raw);
        if (item.errorCode || !item.ledger) continue;
        held.set(item.scopeToken, item);
      }
    }
    return { held, unread };
  }

  /**
   * What a failed exchange really did, in evidence rather than assumption:
   * rows the service names as durable, the records a verification read proves it
   * holds, or an explicit statement that the outcome could not be established.
   */
  async function describeFailedExchange(error, scopes) {
    const durable = Array.isArray(error?.durableScopes) ? error.durableScopes : null;
    const unverified = Array.isArray(error?.unverifiedScopes) ? error.unverifiedScopes : [];
    if (durable || unverified.length) {
      const outcome = outcomeFromRows(durable, scopes, { unverified });
      return outcome.committedScopes.length || outcome.unverifiedScopes.length ? outcome : null;
    }
    // Nothing was uploaded, or the service answered with a refusal: it wrote
    // nothing, and there is nothing to verify.
    if (!scopes.some((item) => item.ledger !== undefined) || !outcomeIsUnknown(error)) return null;
    try {
      const { held, unread } = await pullHeldScopes(scopes);
      const landed = [];
      const missed = [];
      for (const item of scopes) {
        const record = held.get(item.scope_token);
        // A record only proves this candidate when the ledger it holds already
        // covers it; a record still sitting at an older watermark is this write
        // not landing, not evidence that it did.
        if (record && item.ledger !== undefined && ledgerCovers(record.ledger, item.ledger)) landed.push(record);
        else if (item.ledger !== undefined && !unread.has(item.scope_token)) missed.push(item.scope_token);
      }
      const outcome = outcomeFromRows(landed, scopes, { unverified: [...unread] });
      outcome.failedScopes = missed;
      return outcome.committedScopes.length || outcome.unverifiedScopes.length ? outcome : null;
    } catch {
      return outcomeFromRows([], scopes, { unverified: scopes.map((item) => item.scope_token) });
    }
  }

  /**
   * One user action that needs more than one request. Every stage is inert; the
   * publish is the single moment the whole group becomes durable. Anything that
   * goes wrong releases the commit, so the service never holds half of it.
   */
  async function syncLogicalCommit(scopes, options) {
    if (scopes.length > MAX_SYNC_COMMIT_SCOPES) throw remoteError('unread_sync_scope_limit');
    const begin = await postSync({
      schema_version: CHAT_UNREAD_SCHEMA_VERSION,
      logical_commit: { phase: 'begin' },
    }, options);
    const id = begin?.logical_commit?.id;
    if (typeof id !== 'string' || !id) throw remoteError('unread_sync_response_invalid');
    let publishSent = false;
    try {
      for (let offset = 0; offset < scopes.length; offset += MAX_SYNC_SCOPES) {
        const batch = scopes.slice(offset, offset + MAX_SYNC_SCOPES);
        const staged = await postSync({
          schema_version: CHAT_UNREAD_SCHEMA_VERSION,
          logical_commit: { phase: 'stage', id },
          scopes: batch.map(({ _serialized, _digest, ...scope }) => scope),
        }, options);
        if (!staged || staged.committed !== false || staged.staged !== true) {
          throw remoteError('unread_sync_response_invalid');
        }
      }
      publishSent = true;
      const published = await postSync({
        schema_version: CHAT_UNREAD_SCHEMA_VERSION,
        logical_commit: { phase: 'publish', id },
      }, options);
      return applyReceipt(published, scopes, { maxScopes: MAX_SYNC_COMMIT_SCOPES });
    } catch (error) {
      // A publish whose receipt never arrived may still have committed the whole
      // group. Ask the service before telling the page anything.
      const outcome = publishSent || error?.durableScopes ? await describeFailedExchange(error, scopes) : null;
      try {
        await postSync({
          schema_version: CHAT_UNREAD_SCHEMA_VERSION,
          logical_commit: { phase: 'abort', id },
        }, options);
      } catch { /* The service expires an abandoned commit on its own. */ }
      if (outcome) error.partialResult = outcome;
      throw error;
    }
  }

  /**
   * Would sending this candidate tell the service something it does not already
   * hold? A poll of ledgers the service has already acknowledged uploads
   * nothing, so it is a read: a waiting write must not queue behind it.
   */
  function uploadsAnything(scopeToken, digest, { pullOnly = false } = {}) {
    if (pullOnly) return false;
    return submitted.get(scopeToken) !== digest && acknowledged.get(scopeToken) !== digest;
  }

  /** Whether a sync of these candidates would send a ledger at all. */
  function hasUnsent(candidates = {}) {
    try {
      return Object.entries(candidates).some(([rawScope, rawLedger]) => uploadsAnything(
        validateUnreadScopeToken(rawScope),
        ledgerDigest(validateUnreadLedger(rawLedger)),
      ));
    } catch { return true; }
  }

  async function sync(candidates = {}, { poll = false, pullOnly = false, atomic = false } = {}) {
    if (closed) throw remoteError('unread_sync_closed');
    if (typeof environment.fetch !== 'function') throw remoteError('unread_sync_unavailable');
    const entries = Object.entries(candidates);
    const candidatesByScope = entries.map(([rawScope, rawLedger]) => {
      const scopeToken = validateUnreadScopeToken(rawScope);
      const ledger = validateUnreadLedger(rawLedger);
      const serialized = JSON.stringify(ledger);
      const digest = ledgerDigest(ledger);
      // A user action always uploads its own watermark: the commit covers what
      // this click asked for, not what some earlier exchange happened to send.
      // Every other exchange compares content, not byte order, so an unchanged
      // ledger is listed but not uploaded again.
      const uploadable = atomic || uploadsAnything(scopeToken, digest, { pullOnly });
      return {
        scope_token: scopeToken,
        known_revision: revisions.get(scopeToken) || 0,
        ...(uploadable ? { ledger } : {}),
        _serialized: serialized,
        _digest: digest,
      };
    });
    const scopes = poll || pullOnly
      ? candidatesByScope
      : candidatesByScope.filter((item) => item.ledger !== undefined);
    if (!scopes.length) return { revision: 0, ledgers: {}, scopeErrors: {}, uploaded: {} };
    if (atomic && scopes.length > MAX_SYNC_SCOPES) return syncLogicalCommit(scopes, { foreground: atomic });

    let maxRevision = 0;
    const allLedgers = {};
    const allScopeErrors = {};
    const allUploaded = {};
    const committedScopes = [];
    const unverifiedScopes = new Set();
    for (let offset = 0; offset < scopes.length; offset += MAX_SYNC_SCOPES) {
      const batch = scopes.slice(offset, offset + MAX_SYNC_SCOPES);
      try {
        const batchResult = await syncBatch(batch, { foreground: atomic });
        if (batchResult.revision > maxRevision) maxRevision = batchResult.revision;
        Object.assign(allLedgers, batchResult.ledgers);
        Object.assign(allScopeErrors, batchResult.scopeErrors);
        Object.assign(allUploaded, batchResult.uploaded);
        for (const item of batch) {
          if (!batchResult.scopeErrors[item.scope_token]) committedScopes.push(item.scope_token);
        }
      } catch (error) {
        // What this exchange really saved — or could not establish — travels
        // with the failure, so the page never promises "unchanged" over a
        // request that may have landed.
        const outcome = await describeFailedExchange(error, batch);
        if (outcome) {
          if (outcome.revision > maxRevision) maxRevision = outcome.revision;
          Object.assign(allLedgers, outcome.ledgers);
          Object.assign(allUploaded, outcome.uploaded);
          for (const token of outcome.committedScopes) {
            if (!committedScopes.includes(token)) committedScopes.push(token);
          }
          for (const token of outcome.unverifiedScopes) unverifiedScopes.add(token);
        }
        const committed = new Set(committedScopes);
        if (committed.size > 0 || unverifiedScopes.size > 0 || Object.keys(allScopeErrors).length > 0) {
          error.partialResult = {
            revision: maxRevision,
            ledgers: allLedgers,
            scopeErrors: allScopeErrors,
            committedScopes,
            uploaded: allUploaded,
            failedScopes: scopes.slice(offset)
              .map((item) => item.scope_token)
              .filter((token) => !committed.has(token) && !unverifiedScopes.has(token)),
            unverifiedScopes: [...unverifiedScopes],
          };
        }
        throw error;
      }
    }
    return { revision: maxRevision, ledgers: allLedgers, scopeErrors: allScopeErrors, uploaded: allUploaded };
  }

  function close() {
    closed = true;
    for (const controller of activeRequests) controller.abort();
    activeRequests.clear();
    revisions.clear();
    submitted.clear();
    acknowledged.clear();
  }

  return { sync, close, hasUnsent };
}
