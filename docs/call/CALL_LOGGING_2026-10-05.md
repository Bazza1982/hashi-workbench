# Call diagnostic coverage (2026-10-05)

The user reported that changing cameras interrupted a call. Existing HTTP
success records did not establish microphone readiness, media continuity or
the origin of termination. Frontend Connector owns this diagnostic repair in
the browser/transport and replaceable HASHI Functions. Core is unchanged.

## Confirmed gaps and the resulting evidence

| Boundary | New evidence |
| --- | --- |
| Dial and native media setup | Bound attempt/call identifiers, permission result, preparation phases and actual microphone/PCM readiness |
| Camera changes | Requested/confirmed camera state, authoritative epoch/reason, ignored stale responses, microphone and AudioContext state before/after, cancellation and native track events |
| Input continuity and quality | Bounded frame/sample summaries, signal level/clipping, speech probabilities, detector timing, PCM gaps and typed failures |
| Browser lifecycle | Explicit hangup, page background/page exit, scope changes, unexpected track ending and interrupted playback remain distinguishable |
| Workbench proxy | Exact local/upstream error code, status, correlation and elapsed time, including parser rejection before admission |
| HASHI Functions | Call termination reason, camera epochs/fallback reason/last-frame age, frame acceptance, discards/cancellation, STT, PAO admission/Run transitions and TTS stage timings |
| Media provider | Response timing is separate from existing receipt lookup; safe model/provider and request/receipt identifiers are retained |

Camera-off currently stops and reacquires microphone capture. Backgrounding the
page also pauses media. These are observable interruption candidates, not a
proven explanation of the user's earlier failure. Previously absent events
cannot be reconstructed. No original waveform or matched intended utterance
exists for the earlier recognition errors, so sole local/cloud attribution
remains unverified.

Review also found and repaired three diagnostic defects: a fetch logger masked
the original rejection with an undefined-helper error; a late camera rejection
could receive a newly dialled call's identity; a repeated detector failure after
manual input restart could lose its reason. These repairs preserve the original
media, request, cancellation and error behavior.

## Runtime and privacy boundaries

The browser reuses its buffered, durably acknowledged renderer journal. Media
never waits for diagnostic delivery. Aggregates are periodic or segment-level;
there is no per-frame event stream, additional provider request or extra
speech-end wait. Backend diagnostics are best effort and a failing log handler
cannot fail a call. Successful routine polling is suppressed.

Records contain bounded identifiers, state tokens, numeric summaries and typed
errors. They exclude audio, images, transcripts, answers, native device labels,
URLs, credentials and native exception messages. Numeric evidence survives the
real default-content-off writer. It is not a replacement for an explicitly
authorized recording comparison when measuring recognition accuracy.

## Verification and adoption

Focused browser/controller/detector/proxy/telemetry/playback checks passed: 57
cases, followed by the new real Express parser case and its owning 31-case
proxy/telemetry rerun. Distinct frontend coverage is 58 cases. Both production
and Kasumi builds passed. Failure-before/fix-after evidence includes missing
native events, proxy/parser errors, stale call identity, repeated detector
failure, fetch exception masking and durable content-off numeric logging.
Independent frontend review found no remaining high/medium blocker.

HASHI2 backend coverage passed 52 cases (37 existing plus 15 new). The 15 new
boundary cases failed against isolated original modules. Review follow-ups
also failed against the first checkpoint before their repair. The parent
independently reviewed the backend changes; protected Core checks passed.

An offline capture comparison produced identical WAV bytes and measured a
median additional 0.00024 ms per 32 ms frame. This is local instrumentation
cost, not physical conversation latency. Real microphone/camera/recognition,
end-to-end speed and the reported camera interruption remain open acceptance.

Source commits, served browser assets, the Workbench server process and the
HASHI Function generation are separate adoption facts. Browser assets can be
published atomically while retaining old hashes for existing tabs. New server
diagnostics/metric allowlists require server adoption; new backend diagnostics
require an authorized hot Function replacement. Neither is inferred from a
build or commit. No Core restart, main promotion or other-instance deployment
belongs to this task. Ignored receipts are in `state/call-logging-20261005/`;
the existing `hashi2-call-live-20261004` task tracks actual adoption and feedback.

## Approved runtime adoption

On 2026-10-05 the user approved the ordinary Workbench background service and
HASHI2 Functions update. Workbench now runs the reviewed server from an isolated
checkout while serving the existing ordinary browser assets and preserving
local connection/data state and other checkout work. HASHI2 adopted the
qualified corrected call generation on all five Workers; Core PID/runtime and
protected source remain unchanged and health is ready.

The initial backend adoption exposed a real persistence gap: ordinary call
diagnostics inherited filtered console output. A narrow Function repair routes
them through the existing bridge journal. Its real file regression failed
before the fix; the corrected focused backend component passed 53 cases.

An actual ordinary-entry content-free probe reached HASHI2 and received the
expected rejection for a nonexistent camera call. Its call identity and
generation match the durable Workbench proxy and HASHI2 file records. A separate
synthetic renderer event confirmed persisted numeric input summaries with
content logging disabled. No microphone, camera, media or model turn was used;
these prove runtime/log delivery, not camera continuity or recognition quality.
The original selected connection was restored. Ignored operational receipts
retain the initial uncommitted notification timeout and operator-harness errors
separately from the successful native lifecycle and final log evidence.

## 2026-10-12 transport-chain follow-up

Intermittent local `fetch failed` and 502 observations previously proved that a
request failed but not which hop actively closed it. The renderer now records
request, response-header and response-body phases; Workbench records upstream
headers/body, nested socket facts and whether its proxy generated the 502;
Remote records each loopback attempt, caller cancellation, detached completion,
and final ASGI response send; Call records provider completion separately from
speech-cache publication and retrieval. The renderer request ID is propagated as
the bounded correlation/trace identity across all four layers.

These records exclude audio, transcript/answer text, full queries, credentials,
raw endpoints and native exception messages. No new retry is introduced. A
future incident can therefore distinguish caller abort, Remote-to-Workbench
socket failure, local Workbench response failure, proxy-generated error, and
successful backend completion followed by a downstream loss. Earlier incidents
remain unassignable because those boundary events were not recorded then.
