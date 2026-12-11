# Lifecycle observation

Workbench owns presentation and observation, while HASHI owns lifecycle results.
Command submission returns the durable operation as soon as admission succeeds.
A single serial observer follows that operation through planned disconnects.
Each receipt read is bounded to ten seconds and cancelled on timeout or disposal.
A timeout leaves the outcome unknown and permits another read of the same
operation and cursor; it never resubmits the reboot command or adopts a late reply.
The discovery poller does not issue duplicate reads while this observer owns the target.
On page refresh, discovery starts after the verified config establishes the route
and identity. A faster connection registry must not consume the initial read and
leave an ongoing operation undiscovered for the idle polling interval.
Idle phone, translation and legacy call preflight probes pause while a lifecycle
operation is pending. Existing calls retain their transport, events and controls;
actual business activity still prevents unsafe cutover.

There is no frontend 15-minute promise deadline. Browser elapsed time cannot
turn an accepted operation into failure. A hidden/frozen page suspends display
work and reconciles the same receipt on return. Connection changes and late
responses cannot update a different instance. Terminal failure remains failure.
Message delta reads retry within five seconds after an Agent endpoint outage.
A brief startup error must not hide the completion notice behind a thirty-second
per-endpoint cooldown. Instance outage backoff, unrelated endpoint protection,
message identity, cursors and command replay policy retain their own boundaries.

For a broad reboot, authenticated health must confirm the local services,
expected shared generation and target Workers. Missing or malformed Worker
status lists cannot confirm max-reboot recovery. Telegram and other external
connector warnings remain warnings. Hard service errors, failed Agents, stale
generations or dead Workers never confirm restoration. Warning completions
remain visible in English, Japanese, Simplified and Traditional Chinese.

UI diagnostics record receipt observation, React commit and visible paint.
The original client UTC and monotonic timestamps must be used: telemetry batch
arrival is not the paint time. Hidden pages never claim a visible paint or
presentation acknowledgement. Refresh/re-entry retains HASHI's authoritative result.

Focused checks cover receipt observation, disconnect/refresh recovery, serial
reads, stale scope replies, connection health, lifecycle banner rendering and
notice layout. NP acceptance must join execution, durable receipt, API, visible
page and refresh for one identity. These checks alone do not claim the complete
non-production release matrix or authorize production deployment.

Cold restart uses the same observer for a typed Remote-owned restart ID. The
source command waits only for durable Remote admission. Its Session storage hint
contains the operation handle and source Agent, scoped to connection, endpoint,
authorization namespace and authenticated instance. It contains no outcome or
credentials. Refresh resumes the exact receipt; an old terminal response cannot
erase a newer handle. Initial discovery retries serially until the first usable
snapshot. Until the verified route returns, a saved hint only pauses idle probes.
Cold restoration additionally checks the new Core PID, instance, generation and
local health through the same frozen route.

The media BFF retains its provenance-checked POST envelope but sends pure Call
route/context and Phone/Translate context to fixed authenticated GET endpoints.
Starts and controls keep their write contracts. A legacy plain router 404/405
permits only these pure reads to fall back to their existing POST endpoint;
typed Session/authority errors and any state-changing operation are never retried.

## Missing or incomplete cold restart evidence

An absent receipt read keeps the frozen observation reference and shows an
unconfirmed outcome. A cold restart with incomplete terminal proof also stays
observable across refresh; later authoritative proof for the same operation
can confirm it without resubmitting the command. Until that deadline, discovery reports the unconfirmed operation rather
than showing a previous result. At the 24-hour boundary, or when HASHI
reports the observation expired, Workbench stops polling the old operation,
clears the pending observation reference and resumes normal discovery.
The last receipt stays visible as **unconfirmed**. Definite qualification
or launch failures remain separate from an expired observation.
