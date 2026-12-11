# PR 51 follow-up verification

Reviewed baseline: `5811dced803971c32d6f79124a11c1e8ea7a9a58`.
The earlier rotation-focus, pending-deletion and Keep-this fixes remain.

| Case | Reproduced before | Fixed behavior |
| --- | --- | --- |
| Late clear 409 | Remote reply overwrote newer local text/attachments and made 7 late storage calls | Revalidate scope, local sequence and the operation's own ordered clear after response/IME waits; 0 late writes |
| No-op baseline | 50 unchanged confirmations made 150 storage calls | Compare baseline, snapshot, descriptors and pending semantically; 0 unchanged writes; pending true to false still persists |
| Burst invalidation | One held read plus 50 events became 51 reads | One per-scope read flight and dirty follow-up; queued writes retain order |
| Bootstrap failure | Transient event-session failure left the hub disconnected | 1/2/4/8/16/30-second capped backoff, online/visible recovery, abort/late-result fencing; 401/403 have no timer retry and a 60-second recovery cooldown |
| Expanded read-only | Shipped CSS overrode hidden with flex; Clear/Undo changed draft | Selectors exclude hidden, expanded layout suspends in read-only, disabled controls and handler guards retain the same textarea |

## Real-module regressions

`composerDraftFollowup.test.js` uses the real draft and attachment stores and
client modules. It covers late 409 after new input, after an IME wait, and after
another tab journals input; the text, attachment metadata and complete journal
must remain unchanged. A legitimate own clear still settles/adopts its conflict.

Journal tests preserve the pending acknowledgement write, compare independent
object property order, remove the mirror to recover from the immutable record,
and prevent an older tab rolling back a newer baseline. The write-ahead
immutable-record algorithm is retained.

Read tests hold HTTP while delivering 50 valid invalidations and native-composition
fencing. The dirty follow-up must read the latest remote revision. Two real
staged-attachment mutations execute between the held read and follow-up, with
attachment counts 1 then 2; they are never dropped or coalesced.

The event hub tests transient, capped, offline, authentication and stalled bootstrap
recovery; concurrent subscription/wake storms; final unsubscribe cancellation;
new subscription generations; and late success after abort. Healthy streams keep
background reception. Native EventSource owns its CONNECTING retries; CLOSED
streams return to bounded session bootstrap.

`composer_followup_browser.test.mjs` loads shipped CSS and uses Chromium/WebKit
to expand, enter read-only, attempt Clear/Undo, return and rotate. It checks
computed display/geometry, disabled controls, handler mutation fences and stable
textarea identity. Existing IME, mobile recovery and ChatMode tests remain.

## Operation counts (historical candidate 9808116)

The same fixture and timing windows run against baseline snapshots and the updated
real repository modules. Normal, power and high presentation modes are recorded.
The JSON records remain local review evidence; no user data or credentials enter
the fixture. Counts below summarize the measured runs; key pruning and React
batching can vary by one operation across tabs.

| Two-tab scenario | Before -> after |
| --- | --- |
| Settled 1.2-second idle (all modes) | 0 requests, storage calls, notifications, renders, layouts and style recalculations |
| 50 real SSE events during held read + Chromium IME | 102 -> 4 requests; queue peak 52 -> 1; no mutations |
| Same burst, storage setItem + removeItem | 519-520 -> 11 calls |
| Same burst, notifications / AgentPanel executions | 104 -> 3 notifications; 107-108 -> 7 executions |
| Same burst, textarea style writes / browser layout / style recalculation | 2 / 4 / 6 before and after |
| Hidden reception of a genuine remote change | 4 -> 4 requests; queue peak 2 -> 1; both editors receive new text |
| Visible catch-up without content change | 1 -> 1 request; normal mode 5 -> 2 storage calls, power/high 5 -> 0; 1 -> 0 notifications/renders; 0 layout work |

These are component measurements, not whole-App polling measurements.
`composerFollowupFixture.mjs` bundles real AgentPanel, draft/device modules,
event hub, mobile hooks and CSS with temporary real HTTP/SSE routers/stores.
Instrumentation counts existing queue entries, storage calls, component executions,
textarea style writes and Chromium CDP LayoutCount/RecalcStyleCount; it does not
replace the algorithms. Queue depth includes the active operation. A dirty bit
becomes a subsequent queue entry. Storage counts include unchanged-value calls.
Mode selection applies the actual mode CSS; draft/event modules have no
mode-specific scheduler. Visibility is an injected signal because Windows
automation may leave every tab visible. Foreground catch-up invokes the real
draft pull API, rather than mounting the App/controller.

## Event recovery follow-up

Session success and source construction no longer reset the failure count.
Repeated CLOSED-before-open and short-lived streams retain 1/2/4/8/16/30-second
capped backoff. Ten continuously OPEN seconds establish health. Native
CONNECTING retries, single-flight bootstrap, cancellation/generation fencing and
authentication cooldown remain intact.

An explicit onOpen lifecycle callback and valid native canvas.events.reset
notifications schedule draft recovery. No synthetic draft-changed event is
created. A microtask coalesces notifications; existing per-scope read flights
bound concurrent/follow-up reads. The current ChatMode connection/endpoint/agent
set is read at dispatch time; its known agent drafts and mounted session drafts
recover, while old connections and unmounted historical sessions are excluded.
No permanent polling is added. Existing local-edit, attachment and conflict
rules apply to the recovered snapshots.

Focused regressions cover session-200/CLOSED loops, short opens, stable health,
native reconnection, recreated streams and replay gaps. Real stores verify
A -> outage -> remote B -> recovery with no further edits: one read and one B
adoption. Pending local text/attachment edits remain intact as conflicts.
A 50-reset storm coalesces and a queued recovery respects read-only/scope changes.
The browser recovery test uses real ChatMode, EventSource, HTTP/SSE and drafts.

Zero-write claims apply to unchanged baseline persistence and settled idle.
The committed historical matrix records **two** storage calls for normal-mode
foreground catch-up, **zero** for power/high; all three have zero UI/layout work.
The matrix is retained, rather than relabelled as a new benchmark.

## Local checks and limits

Run `npm run test:chat-drafts`, `npm run test:event-hub` and
`npm run test:e2e:chat-drafts`; retain the existing IME, mobile recovery,
diagnostics, layout and shared event-consumer checks. Baseline substitution for
the browser fixture uses its optional beforeDirectory containing the reviewed
source files; normal tests always load current repository modules.

Physical iPhone Pinyin candidate UI, keyboard geometry, Safari/Home Screen app
suspension and actual device rotation still require physical acceptance.
Chromium native composition and WebKit engine checks do not establish it.
A long combined browser run timed out and is not a pass; engines/files are
verified separately, with every selected case required to complete.
