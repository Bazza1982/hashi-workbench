# Chat experience: Workbench-only behaviour

A fresh desktop profile opens Chat Mode. Explicitly saved layouts remain in place;
an unsupported saved layout falls back to Chat Mode. See the
[user guide](USER_GUIDE.md#chat-and-notepad) for the normal entry points and
[recent changes](RELEASE_NOTES.md#chat-files-and-media) for compatibility.

## Agent Notepad

The Notepad opens from the header of Agent Overview and from the Agent menu.
Each Agent has a list of notes, with the first line as the label. Notes with
Markdown such as headings, lists, code or tables display in place. Edit opens
the Markdown source in the same area. Copy uses the selected text or the
whole active note's source. Edits synchronize automatically through the Workbench
service after a short pause. Notes are scoped to the connection, endpoint and
Agent, independent of the current Session. An existing single note opens as
the first entry.

Paste an image or choose Add image from the notebook. Supported clipboard
formats are PNG, JPEG, WebP and GIF up to 5 MB. A thumbnail opens the image
viewer with zoom and a remove action. Inline image references synchronize
with the note. Image files stay in Workbench storage and are scoped to the
same Agent and connection. Removing an image edits the note reference.

Full screen expands the note editor on desktop and phone. Add to draft
appends note text and attaches its Workbench images to the same Agent's
chat draft. Existing text and attachments are preserved. Sending remains
a separate action in the chat composer.

The Workbench state directory is the authoritative owner. Opening, editing
and synchronizing notes make requests only to Workbench and never send the
note to HASHI. The shared event stream carries only a scope fingerprint and
revision. An unsaved edit is kept in its browser tab across dialog reopen or
reload. On a conflicting save the editor preserves local text and lets the
user inspect the saved version, adopt it, or explicitly save their own version
against the latest known revision. The browser check runs against a built
Workbench with the real note store and event stream via `npm run test:e2e:agent-notepad`.

## Commentary message actions (2026-11-04)

Visible commentary supports right click, Shift+F10/the context-menu key and
touch long press. Public text actions are independent of canonical-history
eligibility; streaming commentary remains commentary. Reply and pin snapshots
retain source Session, context generation and stable activity reference.
Transient pins require that stable reference. Internal thinking/control records
and optimistic sends remain excluded. Existing read-only, clipboard, speech and
pin ownership rules still apply.

Desktop Chat Mode and mobile Chats share the same conversation summary and
scroll behaviour. Agent registry and Lineup panel ordering are unchanged.

## Request polling lifetime

Activity replay and answer feeds retain a polling lifetime for the same verified
connection/authorization namespace while any retained Session view still needs
that source. Completing one request changes the work set; it does not cancel
other requests in the same batch. Callbacks still read current state, preserve
their exact Session/Run/context scope and retain existing per-read budgets.

Connection changes, disabled polling and unmount cancel that lifetime, abort
queued/in-flight transport reads and prevent the remaining batch from sending
more requests. Missing retained progress remains an explicit replay gap even
after a terminal cursor is settled; it is never relabelled as recovered content.

The actual compiled Controller tests exercise three activity replays and three
answer feeds, with the first result committed before the next response arrives.
Each ID is read once, all three results survive, and existing connection,
background/unread and final-delivery tests remain required.

### Background request recovery

Frontend Connector background metadata reads have a 30-second wall-clock budget
covering queue wait, fetch and response-body consumption. A shared one-shot
deadline exists only while requests are pending; successful reads remove their
budget immediately. Lifecycle return and new work also check wall time, so a
mobile suspension cannot indefinitely retain an expired transport when its
timer or native abort callback did not run. Native header/body completion also
checks that budget before the resilience wrapper commits connection or cache
state, even when completion runs before the page lifecycle event.

Expiry removes queued work, releases a blocked slot and rejects the owning read
even when the transport ignores cancellation. Transcript, activity and answer
read batches cancel their remaining obsolete work without cancelling their
long-lived poller. The existing foreground catch-up then reads current cursors.
Already accepted results retain their scope fences and are not rolled back by
another read expiring. Connection changes and unmount cancel transcript batches
as well as activity and answer batches. A cancelled projection cannot update
connection identity, cached history or the offline circuit later.

A deadline never transparently replays a POST. Its caller retains ownership of
any uncertain write and subsequent synchronization. Expiry emits the
content-free `network.request_expired` operation/path/duration evidence.
The scheduler uses one background dispatch by default. A foreground read can
pause and resume a reusable GET or HEAD that has not returned its headers; it
never replays a background write or an opaque Request. The power profile now
checks the focused transcript and conversation preview more often than the prior
profile, so its idle request volume can increase. There is no idle watchdog,
background keepalive or timer-based attempt to prevent OS suspension. Fully suspended mobile pages cannot execute
polls; this contract guarantees bounded recovery when execution resumes, not
continuous execution while the OS has suspended the page.

Focused checks include `backgroundRequestRecovery.test.js`, the actual Controller
regressions and `tests/regression/polling_energy_guards.test.mjs`. Run
`npm run test:e2e:background-refresh` for Chromium/WebKit HTTP-header and body
stalls. Its optional test-only `HASHI_WORKBENCH_REFRESH_BASELINE_REF` reads the
same modules from a local Git revision without changing the checkout, allowing
the same recovery scenarios to fail on the pre-fix implementation.

## Long activity and warm conversations

Long thinking keeps the previously supported bounded source text, while its live
view shows only the beginning and offers a local copy of all available text. If
the source omitted content, the notice says so; a shortened answer preview is
labelled as a preview, not an activity log. Settled activity and browser cache
remain bounded and do not claim that omitted content was recovered.

Warm conversation snapshots remove temporary UI and media values at every depth
and count nested content when enforcing their storage budget. Oversized snapshots
are not reported as saved and cannot leave an older row for the same key.
Conversation metadata is scoped to the existing connection and Session.

Insight section preferences use the shared event connection rather than a
15-second preference poll. The initial stream open and each reconnection
reconcile preferences in case an event was missed; collapsed summary data still
refreshes on its normal schedule.

## Connection confirmation and lifecycle recovery

Offline reading distinguishes an unconfirmed connection from a confirmed outage.
Before the first status arrives the banner says Connecting and writes remain
gated. An explicit bridge-offline result or browser-offline event shows the
offline state and prevents remote submission. Available cached history can
still be read and drafts can be edited locally. A verified online bridge
clears the submission gate. Cache scope and the
existing refresh frequencies, concurrency and service-error backoff are unchanged.

An Agent activation receipt can outlive its page observer. Before admitting an
opposite lifecycle intent, the server reads the exact frozen target and settles
the prior receipt only if its desired state is actually observed. Unknown,
unavailable or mismatched observations retain the fence. A repeated pending
intent never repeats a mutation; elapsed display time does not clear it.

## Conversation list

- Newest real user/assistant message or admitted, enabled public commentary
  determines order, displayed timestamp and preview. Commentary remains
  presentation-only: this does not make it canonical conversation history.
  A continuing commentary block uses its supplied latest update time. Hidden,
  disabled, internal, thinking, control and tool activity cannot promote a row.
  Opening a chat, status polling and system notices cannot promote a row either.
  Missing times stay missing; tied/undated rows retain their incoming order.
  Browser and durable preview-index projections use the same eligibility rule;
  loading, refresh and restart must retain the same scope and exclusions.
  The source `agents` array is never sorted in place.
  An exact-request final supersedes its answered input and public commentary even under clock skew;
  this causal ranking never changes the answer's displayed source time.
- Previews collapse whitespace and common Markdown presentation markup without
  changing the original message. Telegram HTML uses the existing inert parser.
- A reordered list retains its visible agent anchor instead of jumping to top.
- Loading, failed, successful-but-empty and inactive transcript states are
  distinct. Empty means no records received by Workbench, not no Telegram history.
- Clicking the conversation row, including its blank space, opens the Agent's
  chat. A new Agent can receive a first message even before any records appear.
  The separate more-actions button continues to open the Agent menu.
- A profile-local preference controls whether inactive Agents appear in Chat.
  It defaults to visible for compatibility, lives in mobile Settings and in a
  compact desktop sidebar control, and does not hide active-but-offline Agents.
  A successfully stopped Agent is shown as stopped until this filter hides its
  row; an unexpected offline Agent remains visible. Transcript polling stops
  for a stopped Agent, so shutdown does not turn into a false history error.
  Hiding a selected inactive or stopped Agent removes only its list row; it
  does not close or replace the current conversation. The Agent Registry's
  inactive filter includes stopped Agents and offers the start action.
- The current request lifecycle is authoritative for the working preview. An
  exact final, failed or cancelled request clears the localized moving dots even
  if a delayed Agent snapshot still says it is generating. Snapshot activity for
  a different or unidentified request remains a busy signal, so concurrent work
  is not hidden. This reconciliation adds no poll and does not change the refresh
  cadence, conversation order, unread state, timestamps, lifecycle state or the
  stored message preview.

## Transcript loading

A failed snapshot preserves cached messages and request/cancellation state.
A successful snapshot remains authoritative while preserving concurrent local
sends and independent request activity, including after execution ends. Initial failures retry using the existing
snapshot endpoint; polling failures back off for five seconds. Overlapping
messages use authoritative IDs where available, without collapsing distinct
repeated messages. Cursor zero is valid; a lower cursor causes a new snapshot.
When a modern snapshot repeats the same Session, generation, byte offset and
message cursor, Workbench preserves the existing transcript state and message
identity instead of reconciling the same rows again. Request activity remains a
separate reconciliation step. Legacy projections without the complete cursor
contract continue through the full authoritative merge.
Connection generations reject late reads after backend changes, including a
connection changed by another Workbench window.

This does not read Telegram directly or manufacture missing history. If the
HASHI transcript API successfully returns an empty array, Workbench cannot
reconstruct Telegram-only history. Cached data during an error is explicitly
marked stale; no cross-device history guarantee is introduced. Workbench read
state has its own service-owned synchronization contract below and does not
manufacture missing transcript history.

## Reading and latest messages

At the live edge, new messages and content/viewport resizing follow the bottom.
Starting a vertical touch pan toward older messages prevents automatic following
from pulling the transcript back while a reply is streaming or the viewport changes.
Scrolling away from the live edge pauses following and displays a temporary SVG
jump button above the composer. Any newly visible output or visible revision changes its accessible
label; list recency remains independent. Clicking the button, scrolling back to the edge or explicitly sending a
message resumes following. The button focuses the message region, not the phone
keyboard. Hidden mobile panes do not reset the reading position.

Opening a conversation at the visible live edge immediately clears all of that
conversation's Workbench-local unread items received by that instant, including
items outside the bounded display window or whose bodies are no longer replayable.
The read covers the source revisions and compatibility fingerprints captured at
that instant. Later versions remain unread until the conversation is viewed
again. Group reads clear their badges immediately. If synchronization rejects a
group read, any read confirmed independently in the conversation still applies.

The same Workbench service owns one unread ledger per canonical Session and
context generation. A read from a desktop list, direct chat route, mobile Chats,
or Workspace panel merges into that ledger and publishes a content-free
invalidation to every connected Workbench client. The browser keeps no second
persistent unread store, and numbers remain hidden until the service has loaded
the scope. Independent Workbench deployments remain independent.

While paused, the visible window is a frozen, bounded snapshot of up to 80
messages, so the controller's 200-message bound cannot evict the passage being
read. New arrivals become visible on return to latest. This is not infinite
history or persistent history storage. Draft keystrokes remain outside the
memoized transcript path; scroll events do not update the whole Workbench.

### Workbench repair acceptance, 2026-11-12

Frontend Connector owns these presentation and unread-client repairs; HASHI
execution, Core, Session ownership and delivery idempotency are unchanged.

- A leftover local typing flag is retired only by an authoritative execution
  terminal record for its exact active request, Session and generation. A newer
  local or runtime request remains busy. A rendered answer alone cannot prove
  execution has ended; existing exact-runtime terminal projection is retained.
- After three consecutive unread-sync failures, the warning describes pending
  synchronization and the risk of losing this page's new changes on reload.
  Service polling retries and recovery clears the warning. The Workbench service
  remains the sole persistence owner. The client validates the entire committed
  response before advancing any revision or write acknowledgement, so a
  malformed later scope cannot suppress retry of an earlier scope. Diagnostics
  retain only safe failure code, HTTP status, operation and scope count, never
  ledger content, Session tokens or a server error body.
- Compact transcripts use the shared mobile layout threshold. Tapping a path
  or URL copies its admitted original text as plain text, preserving case,
  Unicode, backslashes and existing percent escapes. Markdown and inert
  Telegram HTML retain link targets before HTML/URL canonicalization. Plain
  targets are recognized conservatively; paths with spaces need a whole line,
  inline code or an explicit link destination. Unstructured inline Windows
  paths with further text after whitespace stay ordinary selectable text,
  without a partial copy target. Desktop resource opening,
  ordinary text selection, whole-message rich copy and code-block copy remain
  available. Copy denial is visible and retryable; LAN HTTP can use the native
  plain-text fallback. Copy feedback is fenced against changed targets and
  unmount. Resource writes explicitly carry only `text/plain` when the browser
  supports ClipboardItem. A document-local receipt permits the composer to
  restore only the exact URI-encoded form of the Windows path just copied;
  selection replacement uses the original text without a general URI decoder.
  Plain text takes precedence; a URI-only paste is eligible only when it has
  exactly one non-comment URI matching that receipt.
  A later copy invalidates the receipt, failed or stale writes cannot create
  one, and other documents cannot use it. Normal web URLs, literal percent
  escapes, external paste and file attachments keep their existing handling.
  Native selection fallback focuses and verifies the temporary text selection,
  then restores the previous composer focus. No resource-opening permission is widened.

Focused red/green coverage lives in `conversationPolicy.test.js`,
`unreadRemoteStorage.test.js`, `useConversationUnread.test.js`, and the
actual-renderer `chatMessagePresentation.test.js`. Resource clipboard receipts
and selection replacement are covered by `resourceClipboardPolicy.test.js`;
`tests/resource_clipboard_browser.test.mjs` retains native Chromium clipboard
roundtrips and WebKit URI-flavoured paste coverage, plus exact boundary copies
through Markdown/Telegram and native/encoded paste into the real controlled
AgentPanel, including its unchanged send value. Nonproduction deployment
must also pass `verify:deployment` against its real URL and authenticated
backend. Browser phone-width checks do not establish physical iPhone clipboard
acceptance.

## Message actions

Stable user and assistant messages expose actions through one contextual menu:
right-click on pointer devices, Shift+F10/Context Menu from the keyboard, and a
stationary long press on touch layouts. There is no persistent action row below
the message and no action chrome over message text. Simple mode keeps Copy
message but omits Canvas pin actions.

Copy message is available only for stable user and assistant messages. It writes
both rich HTML and plain text when the browser supports that contract, removes
Workbench controls and status chrome, and falls back to plain text. Commands,
commentary, thinking, meter, control, transient activity and optimistic messages
are deliberately excluded. The composer expansion control is also absent while
the composer is empty, so it cannot reserve or cover input space.

### Read-aloud playback (2026-10-15)

Selecting **Read aloud** is an explicit request to play the selected message,
not merely to prepare an audio attachment. Once synthesis returns, Workbench
attaches that audio to the native player and immediately requests playback. The
sound preference and power-saving presentation do not add a second confirmation.
Ordinary audio attachments remain deferred until the user chooses Play.

If the browser rejects automatic playback, Workbench names the browser-policy
cause and keeps a manual Play recovery. Other playback-start failures include
the browser-provided reason.

- Approval: the user explicitly requested immediate playback after selecting
  Read aloud, independent of power-saving presentation.
- Implementation: `debug-voice` changes only the Workbench Frontend Connector;
  HASHI Core and HASHI4 are unchanged. Focused red/green coverage records the
  former zero-play defect and the corrected single action.
- Live verification: Chrome against HASHI3 completed a 7.2065-second generated
  clip after the one Read-aloud click (`readyState=4`, playback reached the end)
  with no manual-start button. This observation is separate from source, test,
  build, publication, and HASHI4 adoption status.

## Agent task and local prompt management (2026-10-28)

The Agent details panel can pause or resume one Scheduler task and request deletion
of one task, all displayed tasks, or all displayed disabled tasks. It can also
delete one or all configured local system prompt shortcuts. A confirmation lists
the exact items and their state; global and permanent instructions are excluded.
Deleting enabled items stops their future effect.

Deletion requires a revision supplied by the owning HASHI Functions. Each request
is fenced to the selected connection and Agent. The owner refuses changes made
after confirmation; disabled-only deletion also rechecks the state. Changed items
are retained, partial results are shown, and a lost or ambiguous response stops
the batch without an automatic retry. Older HASHI generations without the
guarded endpoint cannot offer deletion and never fall back to unguarded commands.

Approval: the user requested all seven Workbench improvements and authorized a
production Workbench restart for testing. Implementation and offline tests are
in the development checkout; production adoption and live verification remain
separate pending steps.

## Instance restart operations

The obsolete manual Refresh action is not exposed in Workbench. Settings on
adaptive layouts and Agent management on desktop expose two explicit actions:
Hot restart invokes `/reboot max`, while Cold restart invokes `/restart` through
HASHI Remote. Each action names the current instance, explains its consequence,
requires confirmation, and is enabled only when an online active Agent advertises
the corresponding command. Theme, language, Canvas, Console and backend
interfaces are reused.

## Operational convergence

An Agent lifecycle mutation that reaches a gateway timeout has an unknown
outcome, not a safe retry. The local service returns a pending result and fences
duplicate or opposite mutations while Workbench performs read-only Agent
snapshot reconciliation. The browser never resends the mutation automatically;
it reports success only after the requested state is observed, and otherwise
shows a bounded failure.

Command submission likewise renders only authoritative messages or explicit
result text returned by HASHI. A successful response with no displayable content
does not manufacture a local “command applied” chat message. The normal
authoritative refresh still runs.

## Agent model and effort selection

The shared HASHI backend catalogue is a compatibility baseline. Each Agent's
public `allowed_backends` metadata supplies its instance model opt-ins:
`models`, `model` and `default_model`. Ordinary Engine model choices derive
from both sources before a model is selected. An explicitly supplied account
availability list still constrains choices. The current-model fallback keeps
the active selection visible, but never substitutes for the Agent's full list.

Agent `model_efforts` overrides take priority over shared per-model or Engine
defaults, including an empty override for a model with no selectable effort.
Workbench displays and submits these HASHI identifiers unchanged. Backend
default selection uses the same Agent projection. No Agent opt-in mutates the
shared catalogue or another Agent's choices. HERV3 retains its Provider/model
projection and the legacy fixed-role controls retain their sentinel behaviour.

### Model catalogue alignment FYI, 2026-10-04

WB-039 records the approved Workbench-only repair and reload. The original
menu ignored the Agent's `models` list; a new model appeared only after the
current-model fallback added it, and its effort menu used shared defaults.
The focused policy and actual React panel reproduce the missing unselected
model on the original code and pass after the repair. Build and running-client
adoption are recorded separately in the tracker.

### Catalogue and preview connection-scope decision, 2026-10-21

Backend catalogues and conversation previews are derived views owned by the
selected HASHI instance. Every asynchronous read is bound to the canonical
connection ID, endpoint, authorization namespace, authenticated instance and
connection epoch captured before the read. A response may complete for its
original caller, but it cannot populate a different connection or a later epoch.
The same rule covers returning A after A→B→A and replacing an instance behind
the same URL. If identity cannot be freshly verified, Workbench reports the
read as unavailable and never presents a prior instance's catalogue as current.

The server deduplicates catalogue reads only inside one complete scope and
epoch. Failed reads are not cached; TTL starts at successful receipt. The
browser independently compares the response scope with its established config
snapshot before changing runtime or Agent-creation selectors. Abort remains an
optimization, not the ownership fence. This decision changes only Workbench
Frontend Connector projections; HASHI source, configuration and Runtime are
unchanged. Branch implementation and offline verification are recorded
separately from running-client adoption.

### Request cancellation scope decision, 2026-10-21

Stopping a request remains an exact request operation: the POST path carries the
request ID and its body carries the canonical Session and Run. Workbench freezes
the selected connection identity, Agent, Session, context generation, request and
Run before sending. Every response, activity wait and React state update must
still match that complete operation before it may change typing state or append a
notice. Switching connection or Session, advancing the context generation, or
starting a newer request makes the old browser operation stale; the original
backend cancellation continues to converge through canonical activity and
transcript reads, but its late UI result is discarded.

Cancellation notices and state changes commit in one scoped pure update. Notices
carry their captured Session, context, request and Run and use a stable
request/run/outcome identity, so React replay cannot duplicate them. If an
admission omitted the Run, cancellation may fill it only from one matching live
request in the canonical transcript; ambiguous or mismatched identity is
rejected rather than guessed. This is a Frontend Connector ownership repair and
does not introduce a second request ledger or an Agent-wide stop fallback.

## Verification

```
npm run test:ui-policy
npm run build
npx playwright install chromium
node scripts/chat_experience_smoke.mjs
node scripts/chat_experience_smoke.mjs --desktop-only
node scripts/chat_unread_sync_smoke.mjs
```

The browser check uses the built, real React application with synthetic,
intercepted APIs in Chromium. It covers the three existing themes, desktop and
mobile layouts, sorted/clean previews, cached-error recovery, paused reading,
bounded-window rotation, jump/send/resize behaviour, pinned-message DOM order,
inactive-Agent visibility and persistence, list working animation, the absence
of the retired Refresh control, exact Hot/Cold restart command mapping and
themed confirmation, desktop message-action placement and real clipboard copy,
plus rejection of late responses on backend switch. It
never connects to HASHI or sends a real restart. It is not a substitute for
real-device iOS keyboard testing or a live transcript diagnosis.

New copy is maintained in English, Japanese, Simplified Chinese and Traditional
Chinese, with English fallback for frozen locales. Existing Vite/Cloudflare
settings, draft storage, avatar and notification-service boundaries are unchanged.

## Chat UX decision, 2026-09-12

Source timestamps retain their meaning: JSONL `ts` is recorded time; a command
without a source time has an explicitly labeled local receipt time. Offset-free
legacy values remain unknown. Device calendar/timezone controls presentation,
while source order and source identities control reconciliation. Markdown v10
and inert Telegram HTML share exact-text code copying and horizontal scrolling.

A full transcript refresh preserves retained local commands and activity around
their known source-message anchors, including acknowledged local sends. It does
not append all local blocks after the refreshed history. Their observed relative
order remains stable. For legacy records without anchors, only a dated command
and an entirely dated, monotonic source may supply a cross-stream placement hint;
time never supplies identity or reorders the authoritative transcript.

Request execution and final-message synchronization are separate. Only an
explicit matching provisional/final answer identity may be upgraded. Independent
thinking/commentary survives final arrival, snapshot refresh and menu updates.
Accepted text/media requests and authenticated current-Session Run discovery use
the same activity subscription. Missing capability, missing request identity,
replay gaps, failure and awaiting-final are distinct facts.

Visible commentary and reasoning carry the same channel markers as the messaging
frontends: commentary bodies begin with `💬` and admitted thinking/reasoning
bodies begin with `💭`. Workbench adds the marker at the final presentation
boundary, without changing transcript content or reconciliation identity, and
does not add it twice when an upstream body already contains it. A marker alone
never manufactures reasoning for a backend or mode that did not publish it.

The cross-entry synchronization decision of 2026-09-13 supersedes the earlier
origin-scoped, browser-only persistence boundary; message counting and the
click-to-read high-water semantics remain unchanged.

Workbench unread state belongs solely to Workbench and remains independent of
HASHI, Telegram, WhatsApp, and every other frontend receipt. Visible incoming
thinking, commentary, answer, verbose, control and command blocks count once
per logical identity; visible growth after reading reopens that block. Outgoing,
typing, heartbeat, hidden internal and transport-only acknowledgements do not.
The visible conversation captures a body-free, conversation-wide received
high-water and acknowledges it only after foreground presentation at the live
edge. The Workbench service atomically stores bounded identity/version/read
metadata under account/instance-name/Agent/canonical-Session/context
scope; browser origin is deliberately absent. Service writes merge received and
read maxima and retain the first accepted baseline, so stale or offline clients
cannot move either watermark backwards. The shared Workbench event stream
invalidates other clients immediately, with focus and bounded polling as
recovery. IndexedDB keeps the same metadata only as an offline cache. Existing
origin-scoped IndexedDB rows are opportunistically merged into the service on
first use after migration. Neither store contains transcript bodies or
credentials, and no operation writes another platform's receipt.
An authoritative service refresh adopts the service baseline but never lowers
a browser read watermark that advanced while that refresh was in flight, so a
reconnect cannot make already-read items unread again.

### Persisted unread reconciliation decision, 2026-10-27

An explicitly non-unread current projection repairs a matching stable identity
that an older Workbench release already persisted as unread only to the extent
proved by its source version and lifecycle metadata. Authoritative exclusion
such as `historyEligible=false` for ordinary presentation traffic, deletion,
or source-owned presentation suppression can clear the matching legacy version and content marker; it does
not reset the ledger or delete unknown history. A provisional or
presentation-only projection by itself is not lifecycle proof and cannot
acknowledge a formal final, even when its revision and visible text happen to
match. If the current projection also contains an eligible version of the same
stable identity, that eligible version wins and remains unread. Because a
proven repair is monotonic, a stale browser can merge its older ledger without
resurrecting the discarded badge, while genuinely newer or unproven formal
content still remains unread.

- Approval: on 2026-10-27 the user reported long-read messages returning after
  reload and requested an immediate Workbench repair.
- Implementation: the Frontend Connector unread projection performs the
  reconciliation; HASHI Sessions, Core and other frontend receipts are
  unchanged.
- Verification: focused red/green coverage includes persisted Telegram
  long-message fragments, a presentation-only command card, a genuine new
  answer, same-revision provisional/formal twins, an older browser merge and an
  eligible same-identity version.

### Preview public-admission repair, 2026-11-12

Preview eligibility checks message semantics before transient hints or stream
markers. Thinking/reasoning, control, internal and hidden messages cannot
replace a conversation preview, including raw, normalized and persisted forms.
Commentary requires an explicit positive presentation/admission flag; a source
name, emoji, channel label or absent exclusion flag alone does not admit it.
The request-activity projector carries its accepted public admission forward.
Explicit exclusions dominate positive flags and survive normalization.
Final replies retain their existing scope and timestamp rules. This changes
the preview view only, without making progress eligible for model history.
The disposable preview index advances its schema version so old summaries
created under implicit admission are rebuilt before being shown.

### Background formal report decision and FYI, 2026-10-31

Frontend Connector owns this Workbench-only unread correction. A completed
Agent activity is mirrored into the Conversation as an assistant final with
source `agent_activity.result`, kind `final` and channel `final`. Its exclusion
from model history does not exclude that visible formal report from unread.
The narrow exception does not admit progress, fragments, provisional messages,
empty results or explicitly hidden/internal messages. Normalization retains
the source's explicit presentation/admission exclusions before counting.

The activity publisher idempotently mirrors the final Message, so its canonical
message reference remains the unread identity. Retried delivery and replay count
once; distinct executions remain distinct even with identical text. No job name,
body hash, new identity scheme or second read-state writer is introduced.
The existing service ledger preserves Session/context scope, initial baseline,
captured read high-water and stale-browser merge behavior. Hidden retained
transcripts and historical previews do not acknowledge reports.

- Approval: the user requested the background-report undercount repair and its PR.
- Implementation: Workbench normalization and unread eligibility only; HASHI
  Core, activity publication and model-history eligibility are unchanged.
- Verification: four realistic report/persistence regressions failed before
  the repair and pass after it. The actual Controller/ChatTranscript scenario
  checks hidden arrival, visible acknowledgement and a completed repeat poll.
- Runtime adoption and physical-device acceptance are recorded separately;
  offline verification does not establish a release pass.

Ordinary history is bounded at 200 and the existing display window at 80.
Settled activity body retention happens after unread observation, with object
identity fences against concurrent updates: 1,024 blocks / 16 Mi characters.
A single live activity body is limited to 8 Mi characters; truncated content is
labeled and shown as partial plain text. Its currently received version can be
acknowledged, while any later source revision reopens it as unread. Event
ID compatibility is bounded at 256 with source sequence as the replay high water.
Known unread facts survive body reclamation. Replay completeness remains
internal metadata; it does not add a conversation-list hint, alter the unread
number or enter its accessible label. A positive received unread count displays
`N` (capped visually at `99+`). With no unread items there is no badge or unread
emphasis, including after acknowledgement, reload or missing Session identity.
If both IndexedDB and service synchronization fail, the separate page-only
persistence notice remains. An IndexedDB failure alone still uses the service;
a temporary service failure leaves the IndexedDB cache usable and its monotonic
state is merged when Workbench reconnects. Service synchronization is coalesced
to at most one attempt per second and retries after five seconds. One transient
failure does not produce a conversation-list warning; the device-only notice
appears only after three consecutive failures and clears on the first successful
synchronization.
This follows the user's 2026-09-12 22:29 AEST correction, superseding the earlier
`N+` and neutral uncertainty hint. It does not create missing historical events,
a second canonical transcript or infinite history.

Transcript and request-activity polling are deliberately asymmetric. The
selected or currently working Agent stays on a one-second transcript lane;
idle background Agents refresh every five seconds. A single transcript miss
retains the last good state without customer-facing failure copy. The stale
notice appears only after three consecutive misses and clears on the first
successful response. Request activity recovers the current/latest identity and
up to six identities per Agent. A terminal request is replayed only when its
transcript final supplies a stable historical insertion point; its public
commentary is inserted before that final rather than appended after the live
edge. Terminal requests without a transcript final remain excluded, and
historical replay never becomes fresh completion feedback. Retries use bounded
backoff capped at five seconds, with no more than twelve activity requests in
one browser poll batch. A transcript request explicitly marked
`superseded` is terminal and does not become a permanent queued activity poll.
Reselecting a conversation returns its existing reading view to the live edge,
so the list preview and opened body can be compared without discarding drafts.
An unverified request identity, unavailable activity projection or stale Agent
generation snapshot is silent in the open conversation. Only request-bound
progress can render a status row, so Workbench never shows a pre-send
“generating; it will appear once complete” fallback or reserves space for it.

Recording supports press/release and an explicit start/finish action in the
attachment menu, with cancellation and lifecycle cleanup. The first gesture
starts capture once microphone permission is granted; ending a pending hold
cancels rather than starting late. On an eligible live chat, an Agent becoming
busy does not interrupt the recording or hide the input action. A completed
recording follows the existing queue/admission path. Existing text and attachments remain in the
composer when a separate voice message is sent. The voice-only Node route binds
one file, canonical Session/context,
connection snapshot, MIME and idempotency key through the existing authenticated
HASHI proxy. Complete tail bytes precede upload. Only an explicit valid acceptance
identity confirms delivery; unknown outcomes never auto-retry. Basic HASHI voice
uses the existing local STT and SessionStore owners. Workbench press-to-talk is
always transcript-first: Safe Voice off submits the local transcript normally;
Safe Voice on shows the Worker-owned transcript with **Confirm and send**,
**Keep and edit**, and **Discard** actions. Keeping first saves the transcript
in the current session's composer draft alongside existing text and attachments;
it does not submit a message. Keeping an already displayed transcript can save
the local draft while the Agent is offline. If the server has not confirmed
the keep or discard decision, the card reports that fact and allows the user
to decide again after reconnection; it does not resend voice or text automatically.
A failed or uncertain decision preserves the saved draft and does not auto-retry.
An Agent request can be created only after
the user submits confirmation, and the UI claims delivery only after it receives
the canonical request identity. Expiry, page/session/connection changes,
discard and turning Safe Voice off never auto-submit pending text.

The confirmation card sizes itself from its transcript, status, and actions;
short text does not reserve an empty flex row. Pending recording attachments
stay in the Safe Voice confirmation flow. Once the canonical transcript contains
the sent user message and an addressable recording, the conversation presents
the recording with expandable text. The media element uses the authorized
attachment download route so long recordings can exceed the inline size limit.
Confirm and send refreshes the scoped transcript, so the message appears without
a reload. Ordinary audio attachments and automatic Agent voice replies use the
same in-chat controls. A saved automatic reply references the final answer when
its message reference is available. Audio pauses when its live chat is left.
Manual reading continues in the bottom dock. The waveform is a progress display
and segmented speech labels the current part. Its time display and seek control
use that part's range while progressively generated audio plays.

The browser sends no transcript, authority, owner or Session choice in a
decision. The Node service uses the selected authenticated HASHI connection and
a versioned reserved Worker envelope; the Worker derives the current
`workbench/default` Session and rechecks its context generation. A pending
record lasts at most ten minutes in Worker memory and holds no raw audio.
Unknown confirmation outcomes remain visibly uncertain and are not treated as
successful delivery. Native audio capability never bypasses this press-to-talk
policy.

The task authorizes local source and isolated verification; production adoption
is separately unverified. See [the investigation](chat-ux-20260912/INVESTIGATION.md),
[change summary](chat-ux-20260912/CHANGE_SUMMARY.md),
[test report](chat-ux-20260912/TEST_REPORT.md) and
[local adoption instructions](chat-ux-20260912/LOCAL_ADOPTION.md).


### Targeted chat projection adoption (2026-09-12)

The Remote-connected transcript routes prefer the current Agent Worker's
versioned, read-only chat projection over the existing authenticated admin
command transport. The Worker derives the Session and owner; the browser
never supplies a filesystem path or authority. Current Session, message identity
and recent Run discovery therefore adopt with one Agent `/reboot min`, without
changing Core, shared ingress or the Supervisor. Public request activity keeps
using the existing Worker poll route.

During partial adoption, an older Worker retains the existing transcript read.
An unsupported capability is cached briefly per connection and Worker generation;
a new generation is probed immediately after its registry snapshot arrives.
Authorization failures do not fall back. Late results from a changed connection
are discarded. This transport does not enqueue messages or invoke a model.

### Integrity decision, 2026-09-18

An upload with one or more browser files is one typed Frontend Connector Session
Run. Workbench preserves attachment order and never falls back to the legacy
multipart bridge, because that bridge cannot preserve a same-message attachment
group. An older or unqualified HASHI therefore receives a clear rejection rather
than a silently split delivery.

Composer draft text is private request content: it is excluded from generic
debug body logging, URLs, events and diagnostics. Both the browser cache and
service draft scope include the configured endpoint fingerprint as well as the
connection name and Agent, so repointing a saved connection cannot recover or
sync a draft to a different HASHI. The composer can clear its text while retaining
attachments; Undo restores that text only while the same editor is still empty.
Both actions use the existing scoped draft synchronization and conflict rules.

The endpoint fingerprint is itself a canonical connection identity when it
comes from an offline snapshot; it is not fingerprinted a second time. A
read-only offline conversation never writes composer state during unmount. On
reconnect, an unsynchronized local edit or clear is sent when the service
revision is unchanged; if both sides changed, Workbench preserves the local
state and exposes the existing conflict choice instead of silently restoring
older remote content. These rules change composer convergence only: cached
transcript bodies remain readable throughout a network outage.

The active editor owns text and attachment IDs while a draft request is in
flight. Each logical local edit advances a scope-local sequence before React
state is scheduled. A save acknowledgement advances only the confirmed server
baseline; it cannot replace a newer editor snapshot. A pull re-reads the live
editor after the response and adopts remote content only when the owner,
sequence and baseline remain unchanged. Draft invalidation events carry only a
bounded list of opaque scope fingerprints, and the browser validates the native
SSE `MessageEvent.data` before pulling matching registered scopes.

Leaving the live edge freezes the current 80-message window. A later live
update may refresh existing message presentation but cannot expand that window.
Only an explicit top-of-transcript history page reveals one preceding batch,
with the current reading anchor restored afterward. This applies equally to
touch and wheel scrolling.

The image viewer is portalled outside the chat panel. On desktop it opens as
a large movable and resizable window; outside-click or Escape closes the
unpinned view, while pinning permits interaction with the conversation behind
it. On narrow screens it fills the viewport and keeps touch gestures. Fit,
original-size, zoom, pan and an overview are available for image inspection.
Copy image writes image data when the browser supports it; file sharing sends
the selected attachment itself and never silently falls back to a private URL.
The current HASHI transcript contract does not expose an instance-local file
path, so the path action explains that no path is available.

The unpinned image dialog contains keyboard focus in both Tab directions and
redirects attempted background focus. Disabled or hidden controls are skipped.
Closing restores the still-visible launcher; a hidden or detached launcher is
never focused, and an intentionally focused background control keeps its focus.
Pinned image regions permit background interaction. Unpinning restores modal
containment, and a newer dialog owns focus above retained pinned windows.
StrictMode replay does not cause premature focus restoration.

Entering a Simple conversation applies the engaged panel class that owns its
short arrival animation.

### SYS control visual refinement, 2026-09-20

Follow-up approval covers only the Workbench presentation of the already
approved SYS action. The Frontend Connector now presents it as a labelled,
semantic switch: a 40px keyboard and pointer target contains a compact 36×20
track, while localized text states whether the slot is enabled or disabled.
The pending state stays inside the switch, focus remains visible, and reduced
motion is respected. Command routing, confirmation, and authoritative refresh
semantics are unchanged.

Focused command/design-system verification and the production build passed.
The current Windows Workbench service was restarted normally, returned HTTP
200, and a read-only live browser check confirmed the localized switch at
desktop and narrow sidebar sizes. No SYS state was changed during verification.

### Contrast and native-feeling motion refinement, 2026-09-20

The same Frontend Connector presentation layer now treats the visible SYS
state as interaction text rather than subdued metadata: it uses the primary
foreground at label size while the enabled state retains its success cue. The
design-system contract checks the actual card and enabled-state backgrounds in
every Workbench theme, alongside secondary text on button-control surfaces.

Approved motion is intentionally perceptible but bounded: wide Agent changes
settle over 260ms from 28px, regular/iPad changes over 280ms from 36px, phone
push and pop transitions use 320ms/full-width and 280ms/30% respectively, and
new messages arrive over 200ms from 10px. The mobile chat header participates
in the same navigation transition as its conversation. CSS fallback and View
Transitions use the same phone timing. Reduced-motion preferences still disable
these effects.

Focused motion, command, and design-system checks plus the production build
passed. The current contract measures the 260ms wide, 280ms regular, 320ms push,
and 280ms pop transitions. No SYS control is activated during verification.

### Agent overview actions decision and FYI, 2026-09-20

Approval is limited to a Workbench-only change on `main` and adoption by the
current Workbench service. It does not authorize a HASHI source, configuration,
job-state or Runtime change.

The Chat Mode overview now routes only established full slash commands through
the existing authenticated command path. A configured SYS slot toggles with
`/sys <slot> on|off`; an unrestored parked topic uses `/load <slot>`; Cron and
Heartbeat expose their existing `run` command; and an enabled Nudge exposes its
existing `stop` command. Scheduler state is never changed optimistically. Where
HASHI has no stable one-shot enable/disable command, **Manage** opens the
authoritative `/jobs` or `/nudge list` menu instead of manufacturing a toggle.
Nudge is also presented as its own kind rather than being labelled Cron.

Implementation verification is separate from live adoption: the command-policy
red/green test, all 533 UI-policy tests and the production build passed. The
current Windows Workbench service was then normally restarted and served the new
bundle with HTTP 200. A read-only browser check confirmed the localized action
buttons, 320px sidebar layout and no horizontal overflow. No live action button
was pressed, so this verification changed no HASHI prompt, topic or scheduler
state.

### Chat header and instance action ownership, 2026-09-22

Instance operations are not conversation actions, so the Chat list header stays
reserved for navigation and search. The former Refresh control is retired rather
than moved. The existing Hot restart and Cold restart controls live in Settings
and Agent management, use the exact commands above, and retain their explicit
confirmation surface. Regression coverage guards both command mapping and the
absence of legacy Chat-header actions.

### Platform attachment, resource metric and connection transition decision, 2026-09-22

Approval covers the Workbench Frontend Connector only. Attachment actions are
capability-driven rather than viewport-driven: a browser or installed PWA shows
only **Upload files**, while the Electron desktop client shows **Reference
files** and **Reference a folder**. Unsupported local-path actions are absent,
not disabled, and the desktop client does not duplicate them with an upload
action.

The compact header always describes the Windows host: CPU is whole-system CPU,
and RAM is host used versus host total. The selected HASHI process-group CPU,
memory and process count remain available in the hover detail under the
explicit **HASHI usage** label. Missing data renders as unavailable rather than
mixing the two scopes.

Changing HASHI connections is a guarded workspace transition. Workbench blocks
the former workspace, names the target, and reports connection, Agent/session
loading, and workspace preparation phases. It reveals the target only after
the authoritative connection selection and probe, configuration, system,
session, catalogue, transcript and first-paint gates complete. A failed switch
automatically restores the former server route and UI snapshot before offering
Retry or Return; a later switch cannot commit an older result. The latest local
draft and attachments are flushed synchronously before a connection-scoped
composer unmounts.

The transition uses opacity and transform only, reports unusually long waits,
and becomes static when reduced motion is requested. Implementation
verification and live adoption are recorded separately in the FYI tracker.

### Offline and attachment stability audit, 2026-09-24

Offline reading remains opt-in, read-only, connection/endpoint/session scoped,
and available after a network-offline page reload. Cache retention limits and
message sanitization are unchanged. Snapshot batching performs one eviction
scan per batch and keeps eviction atomic with concurrent writers. Disabling
or clearing offline reading invalidates older asynchronous restore results.
Service-worker navigation must not persist private API responses as the app
shell. Existing unread high-water and draft conflict/clear handling are unchanged.

Attachment size enforcement now happens during transfer rather than after
unbounded buffering. Failed upstream attachments cannot render executable HTML
inside the Workbench origin. No new action or visible feature is introduced.
Regression evidence and release state are tracked under WB-037.

### Transient send and draft convergence decision, 2026-10-27

An already-online chat submission that receives a retryable gateway response or
transport error enters the existing connection-grace queue instead of being
declared failed immediately. Replay preserves the original idempotency key,
origin time and source-message identity. The queue therefore does not bypass the
late-message guard: a delivery that outlives the safe window still requires the
existing user confirmation. Offline read-only mode remains mutation-free, and a
client with no prior healthy connection does not manufacture an online state.

While queued, the optimistic message remains visibly in progress. If delivery
still cannot be confirmed, the UI describes the uncertain result and asks the
user to inspect the conversation before retrying; it does not diagnose the
whole bridge as offline from one failed request. A draft-sync failure likewise
reports that the local draft is waiting to sync rather than claiming an
instance disconnect.

If a failed chat admission races its own background draft save, a newer draft
revision is not by itself a conflict. Matching text and synchronized attachment
identities mean the save converged and the local draft is restored without a
banner. A genuinely different remote draft or deletion marker remains an
explicit conflict. Source verification, service adoption and live UI acceptance
remain separate checkpoints.

The composer uses the send route to decide how to handle a failed submission.
A command with an unconfirmed receipt, including one typed with an `@` suffix,
stays out of the composer. The existing version check clears only that sent
draft so a refresh or another tab cannot bring it back over a later edit.
An explicit refusal restores the retryable command. Ordinary messages,
including slash text sent with attachments, retain their normal failure recovery.

### Offline commit projection and history-version decision, 2026-10-21

The offline reader publishes one in-memory projection of rows that the existing
IndexedDB transaction actually retained. A batch receipt identifies committed
rows and scopes removed by the same prune transaction; successful commits merge
into the current account/connection/endpoint marker immediately. A storage read
started before that commit cannot replace the newer projection. Pending,
non-optimistic live rows may bridge the visible online-to-offline handoff, but
they do not become restored durable rows until the transaction confirms them.
Disable and clear continue to invalidate queued and in-flight work before the
database is cleared.

Selecting a conversation may display its cached messages while loading. That
view becomes eligible for offline snapshot writes after the server confirms the
Session and context generation for the latest selection in the same connection
and Agent lifecycle. A pending, rejected, or superseded selection preserves
the existing snapshot even if primary Session metadata is missing. A confirmed
alternate Session can be cached while the Agent's primary Session stays selected
on the server.

Conversation history versioning is canonical by connection, Session, context
generation and navigation revision. A newer context generation may legally
reset its cursor to zero and wins over a late older generation. Cursor numbers
are never used as a global version across generations or connections. The
existing cache, retention, sanitization and per-Agent message limits remain the
only offline persistence contract.

### Restart recovery convergence decision and FYI, 2026-09-26

Workbench reads Remote's peer directory without requesting a liveness refresh.
Steady discovery checks saved routes and new advertisements; old alternate and
bootstrap addresses are retried at bounded intervals. This prevents routine
discovery from amplifying Remote registry writes after a HASHI restart.

Chat recovery replays recent completed requests only when there is a current
presentation reason to do so. Requests completed more than 24 hours ago do not
resume activity polling. A completed request whose final answer is already in
the transcript does not request another full snapshot. Empty transcript polls
with unchanged request state do not rebuild the conversation view. A genuine
cursor rewind still obtains one authoritative snapshot. Current in-flight
activity, unread accounting, and explicit older-history navigation remain live.

Implementation and live service adoption are separate checkpoints; the latter
requires observing the running Workbench after it loads this source.

### Presentation echo convergence decision and FYI, 2026-09-27

Workbench may observe one public request activity both as a live block and as
a history-ineligible presentation record. It renders these observations as one
block in either arrival order, using scope, channel, visible text, and a bounded
time window; separate repeated presentations retain separate identities. This
applies to commentary, thinking, and matching control notices. Final answers,
command receipts, and user send echoes keep their own identity rules.

Focused red/green coverage and the UI policy suite passed. The production
bundle was rebuilt; the Workbench service and desktop client were reloaded.
The service served the new bundle with HTTP 200. A fresh live commentary event
has not yet been observed through the relaunched desktop client.

### Frontend Connector answer streaming decision and FYI, 2026-09-27

Workbench renders answer previews only from the authenticated FC v2 Session
feed. It never consumes raw provider text deltas as an answer. Preview chunks
append to one provisional Markdown message; the durable FC final, identified by
its canonical Message ID, replaces that preview in place. A transcript final
arriving first performs the same replacement.

Durable and ephemeral cursors are independent. Duplicate and out-of-order
events are ignored, and an incomplete ephemeral replay removes the provisional
answer instead of presenting a suffix as complete. Existing thinking,
commentary, and Telegram display paths are unchanged.

Focused red/green tests and the production build passed. Running Workbench and
HASHI adoption remain unverified because this implementation did not restart or
replace either service.

### Unread instance identity decision and FYI, 2026-09-28

Within one Workbench deployment, the authenticated HASHI instance name is the
only connection identity used by unread state. A route change between loopback,
LAN, or another authenticated address for that instance must preserve the same
read ledger. Agent, canonical Session, and context generation boundaries remain
unchanged.

When the service first reads older route-bound records, it merges every address
alias for the same instance and conversation using the existing monotonic
received/read rules, writes one canonical record, and advances its revision.
Different instance names remain isolated.

### Agent identity and unread single-owner decision and FYI, 2026-10-14

This supersedes the unread scope identity above. The durable HASHI Session and
context generation are the complete conversation identity; route, Workbench
account, connection label and Agent display metadata do not create separate
read ledgers. On first service load, legacy route/account/Agent-bound records
for the same conversation merge into one record. Legacy sources used
incomparable byte offsets and source ordinals, so the newest durable record
supplies the active numeric position while exact visible-content markers carry
read and baseline credit across sources. Changed content stays unread. The
original file is archived once outside the live unread state. At startup,
Workbench reclaims expired migration copies only when each saved scope has an
equivalent durable unread ledger at the same or a later revision. A read or
validation failure keeps the copy eligible for a later check. A rebuilt shard
with a reused revision leaves any different recovery data intact. Before
retiring the active legacy snapshot, Workbench requires a shard for each live
scope and preserves the snapshot's original ledgers in a new archive or verifies
that they are recoverable from the shards and the existing archive.

Marking a roster group read is one durable update across its conversations,
even when the request is sent in batches. Workbench saves the prior scope
records before replacing any of them. If publication and rollback both fail,
the service still reads the prior records after reopening. The next write
retries rollback before applying new changes. The unread count and
invalidation advance only when the whole group commits.

The Workbench service file is the only unread persistence owner. Browser
IndexedDB and runtime migration/adoption state are retired. The page first pulls
the service state without uploading a local candidate, hides the badge until
that pull settles, and then sends monotonic updates. A read action publishes its
high-water immediately so a reload cannot restore an already-read count.

For remote HASHI connections, Agent `display_name` and `emoji` come only from
the connected HASHI Agent response. Workbench no longer merges its local Agent
registry into that response or applies an in-memory metadata projection after a
save. Until HASHI returns the roster, the UI shows loading or the stable Agent
ID rather than an older local name.

### Header telemetry removal decision and FYI, 2026-10-02

The user removed CPU and RAM indicators from the Workbench header. This
supersedes only the resource-metric display decision from 2026-09-22 above.
Workbench no longer samples host CPU or memory, or the selected HASHI process
group, for the header. The `/api/system` response keeps connection status and
the selected instance identity used by existing controls; GPU data remains an
independent response field. Connection switching and the status indicator are
unchanged. The retired presentation policy, labels and UI test fixtures were
removed with the display.

### Final-message convergence decision and FYI, 2026-10-03

The durable FC final and the transcript final are two projections of the same
Run. Both arrival paths use the transcript merge owner, matching Session,
context generation and exact Run identity, never equal answer text alone.
The compatibility `session-api` Run-final projection may omit `canonical`;
it must not erase the canonical final's managed attachments or identity aliases.
Separate Runs and independently published deliverables remain separate.

An isolated real tool-using reply exposed a late compatibility projection that
created two bubbles after the initial pure-text repair. Two focused red checks
reproduced duplication and attachment loss; 74 owner/direct-consumer checks
passed after correction. The actual reply now has one bubble both live and after
reload. This does not claim successful attachment delivery when the Agent lacks
the attachment tool; that remains a separate live acceptance result.

### Conversation-preview completion decision and FYI, 2026-10-03

A final answer supersedes its own accepted user input in the conversation-list
preview. Match the exact request ID and reject conflicting Session, context
generation or Run identities. Client/server clock skew, missing answer timestamps,
and feed/transcript arrival order must not leave the answered input as the preview.
The input time may rank that completed request against other messages, but the
displayed timestamp still belongs to the selected answer; missing time stays
missing. A newer separate request remains eligible, as do the existing draft and
working-state overlays. Transient activity never becomes a completed answer.

WB-038 / HN-20261003-006 track verification. This is a Workbench presentation
change only, not a HASHI clock, transcript, Core or voice change. The user-provided
HASHI4 screenshot was not investigated by accessing Ying or HASHI4; regression
and live checks use isolated HASHI2/3 QA conversations.

### HERV3 runtime controls decision and FYI, 2026-10-05

The user approved updating and reloading Workbench. The Frontend Connector
client owns these controls; HASHI still owns configuration validation,
persistence and runtime adoption. No HASHI source or instance reboot is part
of this change.

Selecting HERV3 submits the bare `/backend her-v3` command. Its Model menu
projects available Provider/model pairs from the existing HASHI catalogue,
displayed as `Provider · Model`. Equal model names on different Providers retain
different identities. Effort choices derive from that exact pair; effective
`none`/`zero` map to HERV3's `off` choice. Legacy HER and CLI controls retain
their existing contracts.

One selection uses existing authenticated commands in sequence and reads the
current public Agent metadata after each mutation. Changing Provider can reset
the model, so the chosen model is applied only after that readback. HTTP success
alone cannot confirm a selection. All three controls stay locked until the
selection settles. Failures reconcile the actual partial configuration once,
without retry or rollback; missing readback is explicitly unconfirmed. A changed
connection fences remaining commands and old responses.

The real panel regression failed before the change because it submitted
`/backend her-v3 shared-model`. It now passes. All 65 focused owner, real panel,
real controller and direct design-system checks passed, including semantic
denial with HTTP 200, response loss after persistence and connection changes.
These are offline checks; production artifact and running desktop adoption
remain separate checkpoints.

Adoption FYI: the production build from implementation commit `650620b1602a`
passed. The existing Workbench service served the new shell, entry JavaScript
and CSS with HTTP 200 and matching file contents. The desktop was gracefully
reopened through the existing launcher from the reviewed clean worktree, with
its existing profile and service; `renderer.dom_ready`, `window.loaded` and
the new runtime identity were observed for the same launch. Its public API
selected HASHI4 and exposed three available HERV3 Providers. Other checkout
edits were preserved, and the final HASHI protected-Core check passed.

This confirms client adoption. Live mutation of a user Agent's Provider/model
and an actual Provider request were not part of this verification; the 65
checks above remain offline behavioral evidence.

Model availability decision (2026-10-05): enabled ordinary backends inherit all
HASHI catalogue choices plus Agent opt-ins. A selected model does not narrow
that list. If HASHI projects `available_models` on an Agent backend row, it is
authoritative, including an empty array. The client preserves that restriction
and does not re-add a current/custom model around it. PAO owns the effective
catalogue; Workbench neither discovers native models nor stores policy copies.
The focused merge regression failed before this change. Source checks and
running client adoption are recorded separately.

### Stable conversation startup decision and FYI, 2026-10-12

Conversation headers render their Phone and video Call positions together as
soon as the panel exists. Capability discovery changes only enabled state and
accessible wording; it must not insert controls later or shift the header.
The retired conversation-share action is absent from both desktop and mobile
headers. Workbench-level sharing in Settings is a separate utility and is not
affected.

Initial hydration gives the presented Agent first access to transcript and
command data, yields a paint before background Agent hydration, bounds polling
work, and coalesces avatar requests. Routine browser stalls below 250 ms are
summarized instead of persisted as thousands of individual telemetry events.
These changes preserve authoritative HASHI state and only alter Frontend
Connector loading and presentation order.

Avatar resolution is required identity presentation, not optional idle work.
It remains coalesced and concurrency-bounded, but it must not enter the
interruptible background-transfer queue used by prewarm and diagnostics. A
busy conversation may preempt speculative work; it must not leave configured
avatars showing initials for minutes. Deployment acceptance scrolls the roster
and verifies that every image-backed avatar has decoded successfully.

Red live evidence showed capability requests queued behind a startup fan-out
and controls arriving several seconds apart. On the repaired HASHI3 client,
both controls appeared together in 315 ms even when all relevant capability
preflights were deliberately delayed by eight seconds; both remained disabled
and marked loading. A normal cold chat view exposed the controls in under one
second. Retired-share count, browser errors and failed requests were all zero.
Responsive Chromium review passed at phone, tablet and PC widths. Source tests,
production build, service-served artifacts and HASHI4 user adoption are recorded
as separate checkpoints.

The follow-up HASHI3 production-build check loaded the service-served candidate,
selected HASHI3 through the supported connection contract and rendered Search,
Phone, video and More in the same mutation frame, 502 ms after navigation. The
four control timestamps had a 0 ms spread, both Call controls were ready, the
retired conversation-share count was zero, and no page error, failed API request
or HTTP 5xx response occurred during the ten-second observation. This qualifies
the frontend loading/rendering candidate; physical Call media remains separate
acceptance evidence.

### Workbench-owned conversation preview index, 2026-10-14

Conversation-list previews belong to Workbench presentation. HASHI, Telegram and
WhatsApp do not maintain or consume this index. Workbench stores one bounded
latest-message summary per Agent and connection scope in its private server state;
the browser receives only the display summary. Opening a conversation continues
to load the authoritative transcript and also updates the index from that same
response, without a second transcript request.

Normal and high-refresh modes fill missing previews in a serial background queue
and then reconcile them incrementally at their existing background transcript
cadences: five minutes in normal mode and one minute in high-refresh mode. Only
one upstream read may run at a time. The conversation list reads the small index
while that queue works, so it never waits for every transcript. Remote Desktop
cancels the queue while conversation polling is paused.

Power mode is cache-only: it performs no preview transcript refresh, creates no
preview timer, and cancels an existing preview queue. A device with no cached
summary keeps the explicit “open to load conversation” state until that
conversation is opened. An authoritative loaded transcript always replaces the
indexed summary, including an empty transcript, and connection or Session changes
fence stale summaries.

#### Canonical primary preview correction, 2026-11-02

The index follows PAO's `frontend_session_id` and
`frontend_context_generation` when available. The legacy Engine session stamp
is only a compatibility fallback. A canonical primary change invalidates a fresh
cached summary immediately; an unchanged Engine session cannot keep it current.

Every preview read resolves the live primary without selecting the cached
Session. This also covers metadata that temporarily lags behind PAO. A changed
Session, context, transcript generation or reset drops the prior candidate and
cursors. A newer primary request fences an older in-flight read even if that
read ignores cancellation and later completes.

Explicit history browsing never overwrites the current-primary index. An
explicit current-primary transcript may update it. Preview reads do not
acknowledge unread messages, and original message timestamps retain their
existing meaning; refreshing a cache does not relabel an old reply as “now”.

Five regression scenarios failed before their respective corrections. The
preview index, real HTTP route and existing authenticated projection tests pass
together (10 tests). Server CI includes the new route test through its existing
`server/*.test.js` selection. This records source verification; adoption and
real-instance acceptance of this correction are separate steps.

### Demo Site Profile consolidation, 2026-10-19

The isolated Demo now has one presentation-only Site Profile owner. Its built-in
`hashi-demo` Profile preserves the existing four maintained language catalogs and
wordmark. A deployment may provide one ignored local JSON Profile to change its
wordmark and existing interface copy without changing the Demo protocol, the
normal Workbench, Agent selection, credentials, retention, or HASHI runtime.
Agent knowledge and answering rules remain in the separately bound Agent.

The service reads and validates the Profile for each page load through the same
Demo origin. Missing optional configuration falls back to the built-in Profile;
an explicitly configured invalid Profile fails closed without disclosing its
path or contents. On iPhone-sized layouts, opening Settings focuses the dialog
rather than a native select, so iOS does not open a picker before the user chooses
a control.

The consolidated main passed 34 Demo source tests, the production Demo build,
and ten Chromium journeys covering phone and desktop composition, the Settings
focus path, conversation isolation, security boundaries, attachments and IME.

### Refresh backpressure and transient-preview decision, 2026-10-27

Frontend Connector owns this Workbench-only repair. Ephemeral answer previews
remain visible while a Run is active, but they are presentation state rather
than durable unread events. Only the durable final answer advances the unread
ledger. Pull-only unread reconciliation reads the current immutable snapshot;
it does not clone the complete server state before deciding that nothing changed.

Fallback polling is demand-driven. Pending confirmations and questions retain a
short cadence, while empty question reads, confirmation discovery and an
unavailable idle Call target back off within the selected refresh mode. Hidden
pages remain paused. One authenticated gateway report that HASHI is unavailable
is presented as a slow response and retried; a consecutive report is required
before the selector disables that instance as offline.

Instance health remains authoritative, but an Agent-scoped Telegram warning is
shown only for the named affected Agent when all shared services are ready and
no Agent failed. It is not repeated as a global failure on every unrelated Agent.
This repair changes neither HASHI Core nor message delivery authority.

The connection-grace queue remains limited to the ordinary message protocol;
voice uploads are never adopted by that queue. Queue completion is projected
with the original connection, Agent, Session, context generation and source
message scope. Workbench retains a bounded result inbox so a completion that
arrives before queue registration, or while its Session is not selected, is
reconciled exactly once. Cancelling a request ends local replay ownership and
never strips its signal to resend it. Selecting another connection discards the
old replay and settles its optimistic message as outcome-unknown: Workbench
does not claim that the former backend definitely did or did not accept it.
Each chat request freezes its original connection and endpoint scope before
dispatch. Once a connection change is observed, its late retryable response or
transport failure cannot degrade the replacement connection or enter its
replay queue; an unconfirmed delivery remains outcome-unknown.

### Agent management shortcuts, 2026-10-28

Avatar management is available from the Agent registry and remains available
from the conversation list menu. The overview no longer repeats the avatar
manager. The list menu is available on touch devices and routes name and
Telegram settings to the selected Agent on the current connection. Group moves
reuse the same revision-checked roster state as the Control Panel; a conflict
leaves the saved layout intact and is shown to the user.

## Composer feedback

Sending or explicitly discarding a recording or transcript leaves no receipt above the composer.
Short takes, discarded takes after a conversation change, stopped generation and queue hints
clear after three seconds on all layouts. The delayed-message reminder also expires,
but its decision card stays in the transcript. Active recording, transcription and reply progress
follow their operation. Closing a microphone or request error only hides the notice.
Retained audio, uncertain delivery, confirmation, draft conflicts and recovery actions have
no timeout. Finishing transcription must never bring back an earlier send receipt.
