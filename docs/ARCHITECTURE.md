# HASHI Workbench V2 architecture

[User guide](USER_GUIDE.md) · [Canvas and HAL](CANVAS_HAL.md) ·
[Updates and recovery](SELF_UPDATE.md)

## Boundary

HASHI Workbench owns presentation and user-authored orchestration state. HASHI
owns agents, models, execution, queues, transcripts, and runtime policy.
The independent [simultaneous interpretation entry](TRANSLATE.md) presents
HASHI-owned direction settings and reuses the existing live media client.
The installation-owned [File Share](FILE_SHARE.md) library stores uploaded files
and explicitly registered host references independently of the selected HASHI.
File preview/download stays local to Workbench; Agent handoffs reuse scoped drafts.
The Frontend Connector owns draft presentation and the existing Workbench draft
store owns its synchronized snapshots. Persistent device edit provenance orders
same-device edits across tabs and reloads; it never grants authority or changes
HASHI Session ownership. See [draft device boundaries](WORKBENCH_DRAFT_DEVICES.md).
Agent overview section visibility is Workbench-owned presentation state, scoped
by connection, endpoint and Agent. Each explicit section change is persisted
independently, shared across devices via advisory events and refreshed on focus.
An uncertain write is not automatically repeated.
A chat sidebar preview skips archived HChat receipts and non-visible messages.
When the newest transcript page lacks dialogue, Workbench reads older owner-scoped
HASHI history using its Session anchor and cursor contract. A bounded or unavailable
history read leaves the preview unverified. Exhausting the canonical pager does
not rule out older dialogue in the legacy transcript. The sidebar keeps dialogue
from a matching index when the open transcript only shows receipts. The
receipt-only label requires a complete transcript or a verified index.
Chat runtime selection uses the configured HERV3 Provider ID from the active
grant when available. A command must read back that same ID before issuing a
dependent model or effort command. Older projections that only report an adapter
name resolve aliases against all configured Providers, including disabled ones.

Agent document editing uses a user-selected external device application. The
frontend exports the selected Agent's document and explicitly imports the edited
file through the authenticated, revision-checked PCM owner; it never assumes
that a device-local copy automatically updates HASHI.

The revision covers the whole canonical document, including HCC temporary
context. An HCC-only refresh during external editing deliberately makes import
return HTTP 409 (`pcm_conflict`), preserving the latest HASHI document. This is
a current usability limitation: reopen the current document, review the changes
and reapply the intended edits before explicitly importing again. Workbench
does not automatically merge or retry the write; automatic merging is outside
this change.

Canvas handoff presents the chosen content and target before sending. An ordinary
valid selection can be handed off without an additional approval step. An
unassigned Agent placeholder in the chosen content is advisory: the receiving
Agent can help complete the plan. Missing required resources or approval details
are identified with corrective actions; the existing Canvas checks preference
controls the blocking check.

Workbench may compile a user design into a request, but it must not select a
model, agent, action, approval outcome, or retry policy on the user's behalf.

Workbench is a standalone product: startup, navigation, local presentation and
installation-owned storage must not depend on HASHI availability, Agent Presence,
or a selected Agent. Features that actually call a HASHI runtime report that
specific dependency when it is unavailable; they must not disable unrelated
local features. New features inherit this boundary by default.

Canvas documents and the most recently opened Canvas belong to the Workbench
installation. Explicit Canvas navigation updates the shared recent selection.
Opening Canvas on another device resumes that selection; an already open
Canvas is left in place. Saved changes invalidate the Canvas list and open
document through the existing authenticated Workbench event stream. Reconnect
and foreground recheck revisions. Unsaved inspector edits keep their original
revision and may be saved as a copy if another device won the write, including
drafts for nodes the other device removed. Reload discards those drafts only
after the current document has been read successfully.

Offline authoring and local package operations never require a HASHI process.
Runtime operations report unavailability for their own connection. Remote
Desktop uses an installation-owned native component and the local Windows
interactive session. Each installation owns its own preview and input lease.
HASHI and Agent Presence do not gate this service.

## Connection contract

```text
Browser/Electron (loopback only)
        |
        v
Workbench Node server
  - connection registry (no secrets)
  - shared-token HMAC signer
        |
        v
HASHI Remote /workbench/v1/*
  - requires hashi-shared-hmac-v1
  - same hashi_remote_shared_token as inter-HASHI traffic
  - no Workbench-specific roles/scopes/pairing
        |
        v
Local HASHI Workbench API (loopback)
        |
        v
HASHI agents and runtime services
```

Every configured instance belongs to the same user-defined shared-token trust
domain. A connection record contains only `id`, `display_name`, `remote_url`,
and `enabled`. The active connection is a presentation/routing choice, not an
authorization class. The server resolves the Shared Token from the
environment, private Workbench storage or the inherited HASHI secrets file,
in that order. System Settings exposes a mask, fingerprint and probe result.
The connection registry holds no credential.

The private source launcher also keeps authenticated discovery active while
Workbench is running. The Node server browses HASHI Remote's
`_hashi._tcp.local` DNS-SD service on every local IPv4 interface and treats each
broadcast address and port only as an untrusted candidate. It also retains the
existing endpoint registries and compatibility ports as bootstrap fallbacks.
Every candidate must pass the existing shared-token HMAC probe and exact
instance-ID match before it can enter the connection registry. This supports
new instance IDs and changed Remote ports without a Workbench configuration
edit and does not grant authority to an mDNS sender.
The listener is enabled by default; `HASHI_WORKBENCH_MDNS_DISCOVERY=0` disables
only mDNS browsing when an isolated environment requires it. Authenticated
endpoint-file and compatibility-port discovery remain separate mechanisms.

The advertisement's TXT record may also declare its transport (`tls=0/1`, or
`protocol=http|https`); that selects `http://` or `https://` for the
candidate while an advertisement without the hint keeps the plaintext probe.
A scheme mismatch is reported as `remote_tls_mismatch` and an untrusted
certificate as `remote_tls_untrusted`, so an http/https mismatch is never
reported as a generic `remote_connection_failed`. A Remote that publishes no
hint at all is the one case Workbench verifies by itself: when the plain-text
socket is dropped (the shape of a TLS listener answering plain text) it probes
the same origin once over https with normal certificate validation, so an
older publisher neither looks like a network outage nor gets its certificate
check bypassed. A published hint stays authoritative and is never overridden.

A single request may ask for a wider deadline than the connection default, and
the admin command proxy does exactly that for the commands that fetch, verify or
restart before they answer (120 seconds, see `server/command_ui_proxy.js`). The
Remote paces each relayed route with its own budget, so the same request also
declares that deadline to it (`x-hashi-gateway-budget-ms`, honoured for
`POST /api/admin/command` and clamped to the same 120-second ceiling). Without the
declaration the Remote would keep its 30-second default and answer a timeout
while the command is still running; ordinary traffic declares nothing and keeps
that default.

Discovery uses the ordinary gateway request timeout as its minimum wait
(`HASHI_WORKBENCH_REMOTE_TIMEOUT_MS`, default 30 seconds), with an upper bound
of 120 seconds. A gateway timeout does not erase evidence that the Remote
instance itself is online: authenticated Remote health, gateway authentication,
and transient timeout are exposed separately as an ephemeral `discovery_status`
view and are not written into the durable connection configuration. Automated
probe records include the trigger, prior/current status, enablement before/after,
and the probe's HTTP result or failure reason; manual API changes are logged
separately from automatic discovery changes.

After the first authenticated Remote is available, Workbench reads the
Remote-owned `/peers` view without forcing a peer liveness refresh. A saved
route is authenticated first; alternate addresses for the same instance are
probed only if that route fails. Failed addresses have a bounded retry delay,
and configured bootstrap addresses are scanned every five minutes while a
known route remains available. mDNS changes trigger an immediate discovery
pass. A newly verified route replaces a failed saved route by authenticated
instance ID. Once at least one instance reauthenticates, the registry is
reconciled to that live verified set
while preserving the active instance when it remains available. A recovered
instance becomes selectable after authentication; rediscovery alone does not
override the current selection. A completely
empty scan retains bootstrap routes so a temporary trust-domain,
credential-source, or multicast outage cannot erase recovery paths. Discovery
does not create a second trust or pairing mechanism.

The gateway accepts only `/api/*` targets on the local HASHI Workbench API. It
cannot proxy an arbitrary URL. Remote HMAC headers are terminated at HASHI
Remote and are never forwarded to the local API. If a personal HASHI instance
uses its existing local Workbench admin token, the gateway injects that token
on the loopback hop without returning it to Workbench.

Workbench's command panel can offer an admin token saved for the selected
connection over HTTPS or loopback HTTP. Saving requires the address displayed
in Settings and returns a conflict if the connection has moved. The saved
token is bound to that address. The panel reports a Remote shared-credential
failure separately from admin-token and transport failures.

Workflow runners use a narrower operation allowlist inside that gateway. A
runner bound to one Session may submit and inspect its own Run, read its own
events, cancel that exact Run, and read one delayed-ingress confirmation under
`/api/v1/sessions/{session_id}/ingress-confirmations/{confirmation_id}`.
The confirmation read is GET-only, has no query parameters, and must use the
runner's bound Session. It does not authorize a confirmation decision POST or
any other Session API. A temporary confirmation-read failure preserves the
waiting workflow state; recovery reads the same confirmation and resumes the
original Run without a second admission.

## Compatibility

### Security and resource bounds (2026-09-24)

Browser provenance is checked for every normal `/api` request before body
parsing, in addition to route-owned validation. Explicit cross-site Fetch
Metadata and foreign Referers cannot inherit originless loopback-client trust.
Native loopback clients and existing same-origin phone/reverse-proxy clients
remain supported. This is request provenance, not a replacement for the
existing trusted-proxy deployment boundary or HASHI shared-token authentication.
Signed gateway/discovery requests reject redirects rather than forwarding
authentication headers to a different destination.

In the Electron desktop, closing a window releases its native file selections.
Normal quit waits until each resulting revocation is saved for replay at the
next start or confirmed by the Workbench service. If both are unavailable, the
desktop keeps the pending revocations in memory and offers a retry.

Attachment downloads enforce the existing size limit while reading decoded
bytes, with a finite body deadline. Upstream attachment errors are downloaded
with `nosniff`, never rendered as same-origin HTML. Both Node entry points use
the same opt-in, byte/time-bounded HTTP content observer. Hardware discovery
returns cached data while one asynchronous refresh runs. Slow SSE consumers
are disconnected before their outgoing buffer exceeds 256 KiB; existing event
replay/reset semantics recover on reconnect.

Offline transcript snapshots stay in their existing isolated IndexedDB schema.
Batch writes and expiry/size eviction share a transaction, preventing stale
eviction decisions from deleting another tab's fresh write. Disabled/cleared
caches reject late restoration results. The service worker caches static
resources and non-redirected HTML shells only, not private API navigation.
See `implementation/workbench-security-stability-review-20260924.md` and WB-037
for approval, reproduction evidence, and verification boundaries.

`BRIDGE_U_API` remains available as the direct local API adapter. Workbench
configuration uses `HASHI_WORKBENCH_*`; an active V2 Remote connection takes
precedence over the direct API target.

HASHI agent records use their native snake-case wire fields, including
`display_name`. The Workbench Node boundary accepts that shape and projects the
browser-facing `displayName` alias. The browser also normalizes either spelling
before updating presentation state, so a metadata save and a later refresh have
the same visible result without changing HASHI's contract.

Some active HASHI runtimes may acknowledge a persisted metadata change while
still projecting the previous in-memory identity. Workbench therefore retains a
bounded, connection-scoped projection of each confirmed write until HASHI's own
agent snapshot converges. The projection never writes an alternate configuration
store and is discarded as soon as the authoritative snapshot matches it.

HASHI and the private HASHI Workbench are separately versioned components.
Deployment code may configure both, but neither repository is nested inside or
hard-bound to the other.

## Remote Desktop

The current `remote-desktop` layout opens the Workbench installation's
local Windows desktop component. This capability stays independent of the
active Chat backend. The host binds capture and control to its current
interactive user session and accepts scoped input through Workbench's private
routes. The same-origin stream prefers WebSocket keyframes and delta tiles,
with an HTTP polling fallback. Frames are memory-only. An unknown input
outcome is not replayed.

Engine tiers are a capability of the binding, not of the browser alone: the
viewer only offers Turbo Tiles once the binding answered the protocol, and only
offers GPU video when that tier can run as well (a binding that cannot serve
Turbo Tiles cannot serve the higher tier either). When the binding refuses a
tier the stream settles on the tier it reports, and the picker follows that
tier and withdraws every tier above it, so the control plane and the frames in
flight never disagree and a refused tier cannot be selected again. The transport
adopts the settled tier too: a display switch re-bases the same stream from that
tier, so a refused one is never asked for again.

The installation setting controls desktop availability. External access
through the existing protected Workbench ingress has a separate operator
policy. The `virtual-desktop` layout and `/api/desktop/*` aliases exist for
migration. Actual Windows availability, controls and limitations are in the
[Remote Desktop guide (zh-CN)](remote-desktop/README.zh-CN.md).

## Automation ownership

Workbench saves or edits the Canvas document and proxies HAL operations for
a verified owning HASHI instance. HASHI runs the rule and returns durable
receipts. A cross-instance prompt uses the owning HASHI's authenticated peer
path. Canvas can be saved while that runtime is offline. Existing HEA rules
use the explicit per-rule migration path described in
[Canvas and HAL](CANVAS_HAL.md).
