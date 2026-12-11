# Nonproduction repair review — 2026-11-14

The active repair scope consists of whiteboard permission discovery, voice/backend availability, warm-cache startup, connection-authentication explanation and landscape chat space. Previously implemented release/acceptance cards are excluded. The native Windows bulk-input card remains diagnostic; this change does not claim to fix the target control's text corruption.

## Behavior

- Warm-cache validation isolates malformed records and preserves valid namespaces. An aborted IDB transaction settles even if its request callback never finishes. Optional restoration never gates verified online startup; a late cache cannot overwrite live messages. Cached baseline messages remain distinguishable from new concurrent input during authoritative reconciliation.
- A failed idle voice preflight no longer appears as a recording operation failure. Failed discovery recovers with one in-flight request, capped backoff, cancellation and visible/online wake-up. Healthy idle does not poll. Authentication failures retain a cooldown and known unsupported voice is not repeatedly probed. Actual recording/confirmation failures retain their existing state machine.
- Permission discovery does not invent an approval card when no request was discovered. Existing requests remain blocked during failed discovery. Only the read is retried with bounded backoff; decisions are never replayed.
- SSE bootstrap cookies are named by the listening port because cookies themselves ignore ports. Two local Workbench services no longer overwrite each other's session cookie. This is consistency isolation, not a new browser security boundary between mutually untrusted same-host services.
- The PWA cache admits verified Workbench shell HTML and MIME-matching static assets, rejecting login HTML, redirects and MIME mismatches even when browser filtering hides Set-Cookie. Offline Canvas/private-route exclusions remain intact. No site data or user content is cleared.
- Instance reachability and authentication failure are distinct. The UI explains which connection requires credential/clock checking without declaring expiration. API login HTML and 401 retain a typed authentication reason; a healthy probe clears it. Normal policy denials remain policy failures. An authentication failure cannot keep an online stale-cache projection writable.
- A surface at most 1399 px wide and 600 px high uses the existing compact chat/list/details/controls presentation. Auxiliary rows scroll within bounded shares of short screens, leaving message and composer space. The textarea stays mounted, and existing IME, rotation and actual-navigation focus behavior is retained. No new permanent refresh loop is introduced.

## Evidence and limits

New failing cases were exercised against real repository owners before their fixes: cache abort, voice/permission discovery, port-cookie collision, PWA login/MIME rejection, authentication classification/presentation and real-CSS Chromium/WebKit landscape layout. A broader cache/controller check exposed a late-cache baseline regression during implementation; that regression was fixed and the retained canonical-history assertions now pass.

Local validation records are retained outside the repository with exact commands, exit status and logs. Selected browser checks use isolated services and temporary data, not the user's installed services or browser. A Node process allocation failure during an early red test and a Python test-import collection failure are retained as execution failures, not counted as passing or valid red assertions.

The companion Hashi PR removes Exchange SQLite lock waits from async request handling and clarifies Remote HMAC rejection. Private connection credentials and production installations are unchanged. These PRs are for review only; physical-iPhone behavior, production adoption and historical incidents are not asserted by local tests.

## Final local checks

271 focused UI/server/connection/cache/event-hub checks passed (167 discovery/offline/auth/presentation checks plus 104 canonical-history/cache/event-hub checks). Separately, 67 Chromium/WebKit checks passed: 31 drafts, 27 IME, 2 stream recovery, 3 mobile recovery and 4 real-ChatMode landscape/rotation checks. None of these successful groups skipped or cancelled selected cases. A combined browser invocation exceeded its 240-second driver deadline; it is not counted as passing. The files were then executed independently to completion and the complete logs retained.

Hashi companion: https://github.com/Bazza1982/HASHI/pull/164. Its 95 focused checks passed. Its separate three-flow Exchange lab integration is blocked before ingress by the existing independent server lacking the client-required message_freshness_v1 capability; no protocol guard was relaxed.

## Review follow-up — 2026-11-15

Only P1 warm-restoration ownership changed in this follow-up. Late IDB completion
must match the per-Agent selection epoch and all known exact Session/generation
identities before changing visible history or poll offsets. A selected empty
loading Session is not eligible for takeover by an older cache.

Three deterministic delayed-IDB cases failed on the reviewed source: switching
to a different Session, reselecting the same Session while its transcript is
pending, and a newer known context generation. They now pass. The complete
controller-transition, warm-storage/recovery, scope and Session-view regression
selection passed 61 checks, with no failures, skips or cancellations. Tests use
local DOM/storage fixtures and do not operate the production browser or desktop.
All other PR52 implementation changes are preserved.
