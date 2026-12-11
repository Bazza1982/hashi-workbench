# Conversation switching and offline images

Opening an already visited Agent previously requested a full transcript through
`selectTelegramAgent`, unmounted the previous panel, and recreated private
`no-store` image requests. Offline Read stored text only and did not provide an
online first paint. These independent behaviors combined into visible reloads.

The renderer now keeps up to six visited conversation panels. Hidden panels are
not presented, do not acknowledge unread, and pause display-only work. Reading
positions, frozen history windows and image elements survive normal switches.
Clicking the currently selected conversation explicitly returns to latest.

Opening a cached conversation requests a foreground delta from its byte/message
cursors, bypassing a busy background scheduler without discarding cached text.
Cursor/session/generation resets still require a new authoritative snapshot.
New preview metadata and increased unread counts wake transcript synchronization.
This uses existing synchronization transports; it does not promise delivery to a
fully closed application or replace upstream polling with server Push.

Images share an application-owned Blob URL across inline previews, the viewer,
and conversation revisits. Authenticated HTTP responses remain private/no-store.
Memory caching works without Offline Read. Offline Read is enabled by default;
users may disable it. When enabled, viewed images can be written to IndexedDB. Keys include account, connection, endpoint fingerprint,
authorization namespace, instance, Agent, Session, generation and attachment IDs.
No credentials or local filesystem paths are copied into the cache.

The reusable memory cache targets 64 MiB/256 entries; currently displayed leases
remain valid until released. Persistent images use a 128 MiB/512-entry LRU and
30-day expiry. Storage denial/quota failure falls back to memory and identifies
the failed image read or write to the user; memory alone is not reported as
successful offline persistence. Conversation read, write, preference and clear
failures likewise identify their own operation. Clearing or
disabling Offline Read clears persisted image bytes and invalidates outstanding
writes. Unviewed/evicted images still require a connection. Audio, video and
arbitrary files are not persisted by this image cache.

Persistent payloads use ArrayBuffer because WebKit ports can reject Blob
structured clones. A separate metadata store avoids copying every image during
LRU pruning. Existing offline snapshots retain only safe image identifiers and
display metadata; new snapshots can also provide online text while the matching
Session's first live read is pending. Cached text is never authoritative command
or unread state.

## Offline Read and pending sends (2026-10-29)

Offline Read controls cached conversation persistence and restores a read-only
snapshot when disconnected. If earlier messages were not retained, or history
completeness is unknown, the cached transcript says they may be unavailable
until reconnection. A shortened message is labelled in the transcript. History
completeness is part of the snapshot fingerprint so a changed observation is
persisted even when the visible messages are unchanged.

Its preference does not change the transport policy
for a live composer send. Ordinary replayable chat requests use the existing
in-memory recovery queue with the preference either enabled or disabled,
including when the preference changes while a message is already queued.

Pending messages own one recovery wake-up using the existing 2/5/15/30-second
connection backoff. A healthy system probe resumes delivery without waiting for
the normal or power-saving idle refresh interval. Failed probes do not replay
chat; a slow replay does not start additional probes. Idle refresh profiles keep
their existing cadence. Delivery completion, cancellation of the final pending
message, backend departure and uninstall stop the owned work. A newer healthy
probe supersedes an older pending-send probe, including its response-body read.

Replays preserve the original idempotency key, source message identity and
`originated_at`. Retry waiting contributes to the original message age; the
existing HASHI freshness gate still decides whether confirmation is required.
HASHI retains admission and durable deduplication authority. The queue remains
memory-only, and voice uploads retain their separate cancellation/replay policy.

## Shared IndexedDB connections

Offline snapshots, warm conversations and cached images may reuse an open
connection within one browser context. Identity and account scoping remain in
the existing records and keys. A version change closes the old handle; a
blocked upgrade rejects promptly rather than leaving a pending operation. An
open that emits neither a result nor a blocked event fails after 30 seconds.
Until an abandoned native request settles, another open for that database fails
promptly instead of joining an indefinitely blocked queue. A failed blocked
request cannot later perform an unobserved upgrade, and a later explicit request
may retry. A closed or failed handle is removed from the connection cache.
Writes are not automatically repeated. Image-cache writes abort their transaction
if preparation fails, and unavailable storage is reported as a failure. A write
receipt reports whether the image survived the cache limits.

The connection manager is exercised with real Chromium and WebKit pages using
two tabs, version changes, blocked upgrades, storage failures and separate
account scopes. Offline-read and warm-cache changes from their own PRs still
need combined verification before this change is merged.

## Validation

- `npm run test:chat-cache`: cache ownership/deduplication, scope isolation,
  IndexedDB recovery, clear/write races, quota fallback, actual React panels,
  image viewer reuse, reading positions, and hidden-panel unread protection.
- `npm run test:offline`: offline snapshot/storage/hook, pending-send recovery,
  backoff, original message age, cancellation and connection ownership contracts.
- `npm run test:ui-policy`: existing UI, draft, search, pin and runtime regressions,
  including foreground priority and cursor reset integration.
- `npm run build`, then `npm run test:e2e:chat-cache`: full production UI with
  synthetic local APIs in Chromium desktop and WebKit phone layouts. Real image
  decoding, three A/B revisits, no additional full transcript reads, one total
  image download, and offline recovery in a new document are asserted. The real
  composer also recovers automatically from a synthetic 502 with Offline Read
  enabled, preserving one message identity across both network attempts. Chromium
  reloads; WebKit opens a fresh document to avoid its Windows-port cancellation
  of unrelated telemetry on teardown. Two-frame timings are readiness samples,
  not click-to-display latency or real-device performance guarantees.

Linux/Windows cache and offline tests and a Linux Chromium/WebKit browser job are
included in the main PR regression workflow. These fixtures do not connect to
HASHI or deploy/restart an installed service.

## Optional warm restoration ownership (2026-11-15)

A warm read captures the per-Agent Session selection epoch. Before adopting a
result, the controller checks that epoch and the exact known Session IDs and
context generations from the captured target, current selection and visible
state. An empty, still-loading selected Session already owns its view; selecting
the same ID again also invalidates an older read. Rejected cache results change
neither the visible state nor transcript poll offsets. Existing unselected
startup restoration, optional-storage failure handling and live reconciliation
retain their behavior.
