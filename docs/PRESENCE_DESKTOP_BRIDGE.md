# Presence desktop entry

Owner: Workbench Frontend Connector client. Presence owns its optional device UI;
HASHI owns the configured Agent, primary Session, permissions and call admission.
The shared browser and its independently qualified component closure stay here.

The Electron main process connects to Presence's existing current-user,
token-authenticated loopback API. It keeps that credential out of the renderer.
There is one bounded long poll per desktop profile and immediate typed receipts;
state changes are published separately so call controls do not wait for a poll
timeout. The optional client backs off when Presence is absent. Ordinary web
Workbench pages have no Presence IPC surface and open no additional connection.

hashiPresence exposes publish, complete and one fixed onIntent subscription.
Only the actual local Workbench renderer may publish/complete; no raw IPC,
filesystem, token or arbitrary remote-API capability is exposed. The packaged
shell includes presence_bridge.cjs. A previous blanket source assertion banning
all IPC listeners was replaced by a behavior test of this narrow subscription.

An intent contains an id, fixed action, immutable target and expiry, optionally
an exact call id. Actions are open_workbench, start_phone, start_call, hangup and
toggle_mute. Duplicate ids share one operation; changed payloads, expired targets,
ambiguous connections and concurrent distinct dials are rejected. Instance id
comparison follows the existing gateway's case-insensitive identity convention.

Opening Workbench is a local desktop action. It can open the selected Agent
view while HASHI is offline, provided the local route does not identify a
different instance. Saving Browser Worker configuration is also local; actual
use of a browser handoff still needs a valid target and route.

Before dialing or establishing a live Session binding, the consumer selects
an authenticated matching connection and reads `/api/simple/presence/context`
through the existing frozen gateway contract. This preserves Remote HMAC and its
authorization namespace/epoch checks. No Workbench-specific role or pairing
system is added. It compares the HASHI route and primary Session, pins the connection authorization
epoch across asynchronous work, then uses
selectConversationSession only when the currently read Session differs. It
waits for the actual selected Agent/Session and route readiness before invoking
one existing launcher. The existing media owners recheck a local admission guard
and a fresh HASHI context after device permission/setup and before actual call
admission; a late expired intent releases prepared media without dialing. Ordinary
manual calls keep their existing behavior. Video never silently falls back to Phone.

Hangup/mute follow the existing owner's exact call binding even after the user
reads another Agent. Request acknowledgement means delivered/accepted; the
Phone/Call owner's projection alone supplies actual active/terminal media state.
A post-dispatch timeout remains uncertain and is not an automatic retry.

For an explicitly chosen cold-launch app/shortcut, Presence can retain the same
intent until this desktop registers, within its short expiry. Presence does not
guess a production/NP installation or another profile from a directory name.
Several profiles offering the same HASHI instance are treated as ambiguous.

Local configuration, if needed:
HASHI_WORKBENCH_PRESENCE_URL is a loopback HTTP origin; the default follows
Presence's existing local API. HASHI_WORKBENCH_PRESENCE_TOKEN_FILE can explicitly
select its existing current-user token file. Without an explicit origin, the main
process derives ApiPort from Presence's existing settings.json, instead of copying
a second default port. HASHI_WORKBENCH_PRESENCE_SETTINGS_FILE can name that file;
a CLI-only API-port override requires the explicit origin. Invalid optional
configuration disables this integration without stopping Workbench. These are local settings, never
repository credentials or renderer payloads.

Qualification:
- presenceIntentController.test.js exercises navigation/primary selection,
  route changes, duplicate ids, transport choice and exact-call controls.
- presenceContextApi.test.js crosses the real frozen gateway adapter and rejects
  a changed connection. Existing browser-handoff and shell checks remain.
- electron/presence_bridge.test.cjs executes the actual constrained preload and
  main bridge; the local cross-language wire probe uses AP's real authenticated
  HTTP routes with fixture renderer/media owners, without recording audio.
- The wire probe is not a production or microphone/camera call acceptance test.
  Native desktop startup, permission dialogs, physical devices, hide/minimize,
  sleep/reconnect and idle/busy end-to-end latency remain separate release gates.


## Live failure follow-up (2026-11-04)

Actual desktop testing resolved the intended primary Conversation but found that
an unavailable Phone was waiting until dispatch expiry. The consumer now rejects
a confirmed unavailable Phone before media admission, using the Phone owner's
exact instance/Agent/Session and connection authorization scope. A capability
belonging to an older view cannot reject the new target. Missing credentials stay
a configuration failure; there is no silent local-provider fallback.

Dispatch expiry remains the media-admission fence. The Electron fallback waits
one additional second for the renderer's result, and Presence retains the exact
profile-bound receipt for three seconds after dispatch expiry. This is receipt
transport grace, not permission to dial later. Unknown dispatch results retain
their conservative capture exclusion; expired cold intents cannot be delivered.

Regression evidence covers the original never-settled unavailable Phone, stale
configuration scope, a real hook projection with unavailable credentials, and
late receipts. Removing the Electron grace makes its behavioral test fail.
See ignored live evidence for current runtime identities and hardware results;
a configuration failure is not a successful media connection.

A confirmed unsupported direct Call route is likewise rejected before media
admission, using the route reader's frozen Agent/Session and connection scope.
This neither substitutes Phone for video nor turns an old view's route into
authority for a newly selected conversation.

## Confirmed Phone termination (2026-11-04)

Phone hangup retains its original call binding before awaiting transport closure.
The real transport can report its terminal phase and clear the live binding before
the end promise resolves. The confirmed terminal projection must still name that
same call, so Presence releases its capture exclusion and enables the next dial.
Missing telemetry and unconfirmed hangup continue to retain capture exclusion.

The React controller regression follows this real callback order and checks the
inactive Presence media projection. It fails before the repair; the controller,
transport, intent and Electron bridge component checks pass after the repair.

## Captions and resident desktop media (2026-11-05)

The fixed preload also exposes caption snapshots. Main authenticates their sender
and forwards only validated public fields to Presence's existing token API.
Captions are disposable views of the actual conversation/call owners; they never
acquire a microphone, synthesize speech or persist another transcript.
The direct Call owner's real scope carries a connection identity rather than a
duplicate instance identifier. Caption matching reuses the existing authenticated
media snapshot to resolve that identity; an unknown or different connection remains
ineligible. A real known-WAV Call turn exposed the earlier missing projection;
the focused regression uses the actual scope shape instead of adding test-only fields.
The context adapter compares the same instance identity without case sensitivity,
matching existing gateway authentication; it preserves the canonical returned
identity and still rejects a different instance. Both uppercase native entry and
lowercase authenticated caption refresh use this same route. The real lowercase
refresh exposed a second 502 rejection; HTTP regressions cover both cases and a
different-instance rejection.
The caption wire projects only the five canonical target fields, excluding HTTP
response metadata before the strict native IPC boundary. A rejected or unavailable
caption receipt cannot become a successful deduplication baseline; an unchanged
live caption remains eligible for retry. Initial history is suppressed once per
complete desktop target; only an applied receipt advances the delivered baseline.
One serial 500 ms refresh loop retries failures and follows active playback without
requiring React renders; context requests never overlap, cleanup stops the loop,
and ordinary web/mobile pages without Presence IPC start no timer or connection.
Real hook regressions cover initial history, new text, failure, autonomous recovery,
post-success deduplication and active Call updates with no forced rerender.

Changing the authenticated primary Session, context generation or route ends the
previous text caption before empty/history-only paths return. Initial history
is baselined only from a matching, ready transcript; later hydration is not a
new caption. Revisiting a target rebaselines its current history. Active media
defers the initial text baseline until text is visible; ending playback releases
its media caption without replaying the history that was hidden behind it.

An ended snapshot is confirmed only by ok=true and applied=true. Failed, rejected
or missing receipts retain the uncertain snapshot. Recovery uses three attempts
per burst (500 ms then 1 s backoff) and a 10 s cooldown, without requiring a
React render. Confirmed success deduplicates terminal updates; a confirmed fresh
replacement may retire the old pending end. Phone/Call playback can replace an
uncertain old text caption through the same media owner. Teardown stops refresh
and makes one best-effort, receipt-aware terminal attempt.

Caption sequence numbers belong to the existing main-process producer, so a
renderer reload cannot reset them into the native stale-event fence. Camera
toggles use the exact active direct Call's existing videoToggle owner; Phone and
stale call identities fail without conversion or a second media admission.
The stop_speech intent is pinned to the exact active call and invokes its output
owner. Phone stops detach playback and fence late audio until explicit playback
resume; microphone, public text and the Agent task remain intact.

The fixed media lifecycle preload carries desktop power policy. Main validates
renderer/frame/origin. Hide/minimize/close-to-tray keeps media running. Lock/sleep
releases inputs and requires an explicit resume after unlock. Quit requests real
owner shutdown and waits for inactive media, with a bounded process exit fallback.
Missing/uncertain shutdown telemetry never proves capture was released.
Ordinary web/mobile pages keep existing visibility behavior.

The Workbench companion and its exclusive character/wake runtime are retired.
Old opt-ins cannot revive it. Staging preserves the pinned shared-browser dependency
closure, required helpers and notices; avatars, files, tray and browser handoff
remain in Workbench. Runtime packaging includes the media lifecycle module.

Qualification includes real React hook rendering, public caption filtering,
native-output fences, trusted power policy, browser behavior, bridge identity,
and the retained shared-browser closure. Physical hardware and OS power-event
observations remain distinct from component and simulated-event evidence.
