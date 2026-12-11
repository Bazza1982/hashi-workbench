# Workbench Composer Draft Cross-Device Sync Plan

**Status:** design only; no runtime behavior or user draft data changed.

**Baseline inspected (18 Sep 2026):** Workbench v2 `main` at
`b58a81e4662b97cf8f3a8c1a82a52f23c369c746`.

## 1. Decision

Composer drafts are Workbench-owned frontend state. HASHI owns conversations,
messages, Runs and transcripts, but it must not become the storage owner for an
external client's unsent text.

The recommended V1 is therefore a **Workbench-only change**:

```text
Desktop browser ─┐
Mobile browser  ─┼─> one authenticated Workbench service
Other browser   ─┘       ├─ durable draft store
                          └─ content-free change events
```

Every browser connected to the same Workbench service can synchronize. Two
independent Workbench deployments remain independent unless a separate shared
Workbench sync service is introduced later. Merely connecting both deployments
to the same HASHI instance is not enough and should not make HASHI own drafts.

This fits the new Windows service deployment well: it can be the single draft
authority for desktop and phone clients that use its protected URL.

**Functional owner:** Frontend Connector / Workbench.

**Engineering layer:** Workbench browser + Node service. No HASHI protected
Core or HASHI Function change is required for V1.

## 2. Current behavior and confirmed limitation

The current implementation is intentionally device-local:

- text is written after a 400 ms debounce to browser `localStorage`;
- the key contains only Workbench connection ID and Agent ID;
- a custom browser event refreshes the conversation-list `Draft:` preview;
- the browser `storage` event synchronizes other tabs of the same origin;
- draft text is capped at 10,000 characters;
- attachments are held only in the current page's in-memory `Map`;
- successful send clears the local record; failed send restores it.

Consequences:

- switching Agent or refreshing the same browser restores text;
- another tab on the same origin can notice changes;
- another phone, browser profile, origin or computer cannot read the draft;
- attachments disappear when the page process ends and cannot be opened on a
  different device.

Telegram synchronizes drafts because its account service is the shared state
owner. Workbench currently has no equivalent server-side draft owner.

## 3. Reuse existing Workbench infrastructure

Workbench already has the correct pattern for cross-device unread state:

- a server-owned atomic JSON store;
- a strict shared browser/server contract;
- revision-aware synchronization;
- one authenticated Workbench Server-Sent Events stream;
- local IndexedDB/browser fallback;
- same-service desktop/mobile invalidation.

Draft synchronization should reuse this **pattern and event stream**, not put
draft bodies into the unread ledger. Unread data is monotonic metadata; a draft
is mutable private content and needs different conflict and privacy rules.

## 4. V1 product scope

Synchronize **text-only composer drafts** for the same Workbench service.

Draft scope:

```text
Workbench account (when available)
+ connection ID
+ connection endpoint fingerprint
+ Agent ID
```

Browser origin is deliberately absent so local/public URLs terminating at the
same service converge. The endpoint fingerprint prevents two connection
records with the same display ID but different targets from sharing a draft.

Maintain current per-Agent behavior rather than introducing Session-specific
drafts in V1. A draft can exist before HASHI creates a Conversation Session.

Do not synchronize in V1:

- raw `File` objects;
- Electron/local filesystem paths;
- image preview object URLs;
- quoted-message UI state;
- recording blobs or pending voice confirmations.

The originating device may continue to retain these locally, with a clear
`Attachments remain on this device` hint. A later attachment-draft project
would need encrypted temporary uploads, quotas, expiry and path redaction.

## 5. Server contract

Add a dedicated strict contract, for example:

```text
shared/chat_draft_contract.js
server/chat_draft_store.js
```

Expose one same-origin endpoint:

```text
POST /api/chat/drafts/sync
```

An illustrative request:

```json
{
  "schema_version": 1,
  "scopes": [
    {
      "scope_token": "...",
      "known_revision": 7,
      "mutation": {
        "base_revision": 7,
        "client_mutation_id": "...",
        "text": "unsent draft"
      }
    }
  ]
}
```

An empty `text` is an explicit conditional clear, not an omitted update.
Responses return the current revision and record when the client is stale.

Each server record contains only:

```text
scope token
revision
updated_at
text
last mutation ID
editor client ID (opaque random ID, not device telemetry)
expiry time
```

Recommended bounds:

- 10,000 characters per draft, matching current behavior;
- at most 128 scopes per sync request;
- at most 2,048 retained scopes per personal Workbench service;
- delete empty drafts immediately;
- expire abandoned non-empty drafts after 30 days by default;
- atomic publication with a private state file and explicit corruption errors.

Persist under the existing private Workbench state directory, not the source
tree, repository, HASHI workspace or browser-accessible static directory.

On a committed revision change, publish only this event on the existing stream:

```text
workbench.chat_draft.changed
```

The event contains the scope fingerprint and revision only. It must never carry
draft text.

## 6. Conflict behavior

Drafts cannot use the unread ledger's monotonic merge. Two devices may edit the
same mutable string at the same time.

Use optimistic concurrency:

1. each write includes the revision from which the edit began;
2. the server accepts it only when that base revision is current;
3. a stale write returns `409 draft_conflict` and the current remote record;
4. equal text resolves silently;
5. if the local editor has no unsynced text, accept the remote revision;
6. if both local and remote changed, preserve both and show a small conflict
   banner with `Use this device` and `Use other device`;
7. never silently replace an actively edited draft with a stale background tab.

Do not attempt automatic character-level merging in V1. It can create a
plausible but incorrect prompt, which is worse than asking once.

The client's chosen conflict action becomes a new conditional mutation based on
the latest server revision. A repeated client mutation ID is idempotent.

## 7. Browser behavior

Refactor `composerDraftPolicy` into a local cache plus a remote synchronizer:

```text
keystroke
  -> update React immediately
  -> update local offline cache after current 400 ms debounce
  -> send bounded remote mutation after 750–1,000 ms idle
  -> receive durable revision
  -> publish/update list preview
```

On mount, focus, reconnect and server invalidation:

1. load local cache immediately so typing is never blocked by network;
2. request the service revision;
3. apply remote text only when there is no newer unsynced local edit;
4. otherwise enter the explicit conflict state.

Keep the current conversation-list `Draft:` presentation. Remote updates must
raise the same local draft-changed event so desktop and mobile lists update
without reloading transcripts.

Use the existing Workbench event hub; do not open one EventSource per Agent.
Bound focus/reconnect polling remains the recovery path when an event is lost.

## 8. Send and clear race

Successful send needs a revision-safe clear:

1. capture the draft revision and text that are being sent;
2. clear the visible editor optimistically;
3. submit the message through the existing HASHI request path;
4. only after acceptance, conditionally clear that exact draft revision;
5. if another device already created a newer revision, leave it untouched;
6. if sending fails, restore the sent text only when doing so will not overwrite
   a newer local or remote draft.

This prevents Device A's successful send from deleting text that Device B typed
while the request was in flight.

## 9. Simple Mode compatibility

Simple Mode must continue opening as a clean blank interface, as currently
designed. A synchronized draft must not cause history or draft content to appear
before the user engages.

Recommended behavior after the first user input/focus in Simple Mode:

- if no remote draft exists, synchronize normally;
- if a remote draft exists, show a compact `Existing draft available` action;
- do not inject it automatically and do not overwrite it silently;
- choosing `Restore` loads it; choosing `Replace` creates a new revision.

Standard Chat Mode continues restoring synchronized drafts automatically when
there is no local conflict.

## 10. Privacy and security

Drafts may contain secrets, personal data and unfinished instructions. The
implementation must therefore:

- require the same authenticated/protected Workbench service used by the UI;
- never put text in URLs, query strings, SSE events, telemetry or debug logs;
- ensure general request-content logging redacts the draft-sync body;
- set `Cache-Control: no-store` on every response;
- keep the state file private and excluded from Git, diagnostics and backups by
  default unless the user explicitly includes private state;
- reject unknown fields, oversized text and malformed scope tokens;
- keep connection credentials and HASHI shared tokens out of draft records;
- clear expired records without logging their bodies;
- document that an unprotected LAN/public Workbench URL is not suitable for
  synchronized private drafts.

The current deployment is effectively personal/single-user. If Workbench later
supports multiple users, account identity becomes mandatory in the scope and
server authorization must prevent one account from reading another's draft.

## 11. Implementation order

### Phase 1 — contract and server store

1. Define draft scope, record, mutation and stable error schemas.
2. Implement strict validation, atomic persistence, expiry and quotas.
3. Add conditional update/clear and idempotent mutation handling.
4. Publish content-free change events through the existing event stream.

### Phase 2 — browser synchronizer

1. Preserve current localStorage values as a migration-compatible offline cache.
2. Add revision and pending-mutation state outside `AgentPanel` rendering.
3. Debounce/coalesce remote writes without delaying typing.
4. Subscribe once to draft invalidations and recover with bounded polling.
5. Key the roster-wide initial check by connection, endpoint and the stable Agent-ID set; status/metadata refreshes must not repeat it, hidden Chat surfaces must not initiate it, and concurrent equivalents share one request.
6. Record content-free phase timing for debounce, queue, transport, parsing, store processing, local persistence and next-paint application.

### Phase 3 — UI integration

1. Feed synchronized text into the existing composer and `Draft:` list preview.
2. Add unobtrusive saving/offline/conflict states.
3. Implement conflict choice and race-safe post-send clear.
4. Preserve clean Simple Mode entry and attachment-local messaging.
5. Add required English, Japanese, Simplified Chinese and Traditional Chinese
   strings; frozen locales continue using the English fallback.

### Phase 4 — migration and adoption

1. On first sync, upload an existing legacy local draft only if the server has
   no record for that scope.
2. Never let an old browser's localStorage overwrite an existing server draft.
3. Keep the legacy cache during rollback compatibility.
4. Adopt through the normal Workbench service update without changing HASHI.

## 12. Focused validation

Required automated and browser evidence:

- legacy local draft migrates only into an empty server scope;
- two tabs and two separate browser contexts receive the same draft;
- desktop edit appears in a mobile conversation list and composer;
- mobile edit appears on desktop after event delivery and after reconnect;
- offline typing remains local and synchronizes later;
- simultaneous edits produce a conflict without losing either version;
- stale tab cannot overwrite a newer server revision;
- successful send clears only the sent revision;
- failed send restores text without overwriting a newer revision;
- service restart preserves drafts;
- expiry and capacity limits are deterministic;
- attachment objects and local paths never enter the server record;
- draft text never enters SSE, URLs, telemetry, logs or diagnostics;
- repeated Agent status refresh does not trigger another roster-wide draft request;
- diagnostics distinguish save, pull, delete and batch refresh while containing only counts, lengths, status and durations;
- changing the selected HASHI endpoint prevents cross-target leakage;
- Simple Mode opens blank and does not silently overwrite a remote draft;
- all existing composer, list preview, unread, search, mobile and build checks
  remain green.

Run a real-device acceptance with one desktop and one phone connected to the
same Workbench service. A two-browser test on one machine proves protocol logic
but not mobile background/resume behavior.

## 13. Acceptance boundary

V1 is complete when:

- text drafts synchronize across browsers/devices using one Workbench service;
- typing remains instant and works offline;
- no concurrent edit is silently lost;
- send/clear is revision-safe;
- the existing desktop/mobile `Draft:` preview remains correct;
- Simple Mode remains clean on entry;
- private draft content is absent from observability and event payloads;
- HASHI source and protected Core remain unchanged.

V1 does **not** claim synchronization between independent Workbench services.
That requires a later shared Workbench sync service with a real user identity,
transport authentication and private-data retention policy.
