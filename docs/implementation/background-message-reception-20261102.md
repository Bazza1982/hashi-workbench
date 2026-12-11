# Background message reception

Owner: Workbench's frontend reception layer. HASHI remains authoritative for
Session, Run, messages, input decisions and ordered events. This is client
scheduling work, with no HASHI Core change.

## Decision

Browser visibility controls presentation work, independently of message
reception. Hiding an open page no longer disables receiving. A displayed
conversation discovers unknown incoming messages on a one-second high-mode
or two-second normal-mode cadence, including after quiet periods. Empty
successful reads do not back off that discovery path. Error backoff and
single-request scheduling remain, and power mode retains its slower policy.
Other Agent discovery uses one shared preview request every five seconds in
normal/high modes. The server checks each active conversation at most once per
five seconds, serially with cursor deltas; it does not reload every full history.
A changed canonical preview wakes only that conversation's catch-up, including
one never opened locally. Native Engine session IDs must not replace canonical
conversation IDs. Runtime/roster coordination and display retain their own
budgets. Focused reception is counted separately (at most 60/30 reads per
minute before request time, per displayed conversation). Discovery intervals
are scheduling bounds, not a delivery SLA: queue length, upstream latency,
request time and browser throttling add delay.

A settled real non-production normal-mode check exposed 49.9 seconds of
additional delivery delay after the model had finished, despite eventual
background delivery. The old 60-second quiet transcript cadence caused it.
Rendered Controller regressions now introduce an unknown final after a
genuine empty idle read while hidden and require reception within five seconds
without an outgoing UI send or a visibility event. High and normal modes are
covered; this does not qualify physical-browser timer throttling.

The shared scheduler has two consumers:

- Display polling pauses while hidden and reconciles once on return.
- Message polling continues while hidden, with a minimum background timer of
  one second. It awaits the actual request before scheduling another, retains
  caller backoff, and coalesces foreground/reconnect catch-up behind a slow
  request.

Page departure and browser freeze suspend timers. Page return, thaw and an
online event reconcile from existing cursors. Disposal removes listeners and
prevents late work from restarting the scheduler. Browser/OS suspension,
discarded tabs and closed applications still require server push for delivery
while JavaScript cannot run; an open-page timer is not that guarantee.

Reception covers transcript deltas, conversation previews, request activity,
the frontend answer feed, input confirmations, Run question discovery,
permission request discovery and unread synchronization. Existing connection,
Session, context generation, cancellation and response-identity fences remain
in their owners. Permission/question reception never submits a decision.

A hidden receipt is not a read receipt. The transcript renderer acknowledges
only its visible live edge. Existing system notification preferences and
permission checks consume live completion events once; foreground catch-up
must not repeat them. Presentation-only polling, animation and telemetry may
continue to sleep. Remote desktop keeps preview discovery active and permits
one serial message catch-up only when a preview changes. Quiet transcripts,
command catalogues and activity presentation remain deferred, reserving sockets
for desktop input. Power mode keeps its existing slower/no-preview policy.

## Latest visible message projection

Conversation rows and the server's preview index use the same conversation
summary policy. Public user/assistant messages include system-origin notices,
rendered command inputs/results and cron/heartbeat completion messages. A
command receipt's presentation-only or transient marker describes its runtime
or model-history lifetime; it does not hide a receipt already shown in chat.
The selected message supplies both preview text and displayed timestamp, using
the existing request-causal ordering and verified source/receipt time rules.

Explicitly hidden, disabled or unadmitted content, private/control/thinking/tool
activity and provisional answer streams remain excluded. Public commentary
still requires positive presentation admission. Disposable preview schema 3
invalidates older summaries and cursors together, allowing an unopened chat to
reread notices skipped by the old filter without rewriting transcripts or unread
state. Session, connection and context-generation boundaries stay unchanged.

## Regression evidence

The pre-fix shared scheduler passed its three display tests but failed all four
new reception scenarios: initially hidden normal/high/power pages made no
request, and hidden cadence disappeared after an in-flight request completed.
The revised scheduler passes those scenarios and the existing display tests,
including one active request, coalesced catch-up, departure/freeze, reconnect
and disposal.

The actual React Controller/list/transcript scenario originally timed out
waiting for a hidden arrival. It now observes activity and durable unread
updates while hidden, preserves unread through body compaction, clears only
after visible rendering, and sends exactly one simulated system notification
for a request accepted through the real send entry. Notifications use an
injected browser service-worker boundary; this is not physical-device proof.

A separate real Controller test receives a canonical durable final through
the frontend feed while hidden, reaches complete, and keeps one final after
foreground reconciliation. Question and permission component scenarios catch
the previous hidden pause, retain an existing answer selection and discover a
later pending request without submitting any answer or approval.

Offline component results, committed build identity, live non-production
adoption and user device observations are separate evidence. This decision
does not declare production deployment or a full release acceptance pass.

## Refresh delay evidence (2026-11-11)

The existing renderer diagnostic journal also records its compiled build ID,
effective refresh mode, initial visibility/discard status and freeze/resume
events. Reception pollers report suspension, catch-up waiting behind an
in-flight callback, and timers that run at least one second late. These are
observations of the existing scheduling policy, not a new retry policy.

An opaque network operation ID joins priority-queue wait/dispatch with the
existing per-HTTP correlation ID. JSON consumption records body-and-parse
time, total request-to-parsed time and available native resource timings.
Identical concurrent resource entries are explicitly unassigned rather than
guessed. Query strings, bodies and credentials are excluded. A JSON read or
diagnostic failure preserves the original result/exception; response bodies
are not eagerly read or cloned. Telemetry uploads do not observe themselves.

Transcript snapshots/deltas, request activity and answer feeds carry their
receipt timing through the existing state owners using weak references.
React's post-commit effect records acceptance; a still-selected visible view
may record a subsequent double-animation-frame paint opportunity. This is
not a screenshot or proof of physical display. Hidden commits never imply
read acknowledgement or a paint. Fast empty work remains summarized; slow
queues, failures and content-bearing arrivals retain individual timing.

Production logs demonstrate delays outside server processing but do not yet
distinguish browser suspension, native transport waiting and Workbench queue
blocking. These diagnostics close that evidence gap; their presence alone
does not establish or repair the user's recurring refresh delay.
