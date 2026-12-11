# Simultaneous interpretation

Status: implementation candidate; assigned non-production Workbench and HASHI6
qualification in progress. This is not a production or physical-device pass.

## Ownership and entry

HASHI PAO owns translation preferences, frozen direction, admission, durable
subtitles, recovery and confirmed provider release. The Frontend Connector owns
authenticated command and API transport. Workbench owns the direction dialog,
buttons, browser microphone/playback and presentation. Compute owns inference.
This feature uses Functions and the external client; it changes no HASHI Core.

The chat header exposes a simultaneous interpretation button beside Phone.
The add menu exposes the same action in normal, Simple and mobile chat. Both
open the direction dialog without capturing audio. Phone remains an Agent
conversation, and video remains the existing direct Call entry.

Direction choices and selection markers come from the authenticated
`/translate` command menu. Workbench submits opaque menu/button identifiers
with their revisions through the existing command UI adapter. It does not copy
the model catalogue or persist a second direction setting. An uncertain or
rejected direction write disables Start until an explicit canonical refresh.
The interface includes English, Japanese, Simplified Chinese and Traditional
Chinese. Frozen locales use the existing English fallback.

## Media and privacy

Starting interpretation uses the existing browser WebRTC transport and live-call
controller with a fixed Translate entry. The same mute, reconnect, event polling,
autoplay recovery and close-confirmation behavior is reused. Translation has
its own secret-free recovery hint; clearing it does not clear Phone recovery.
Recovery attaches only to the matching product entry. A foreign foreground
binding still blocks new capture until it is closed.

A shared root admission gate prevents overlapping browser start attempts.
An active Phone, Translate or direct Call also blocks another foreground start.
The canonical HASHI interlock remains authoritative across clients. An unknown
close outcome remains active and retryable; stopping local audio is insufficient
to permit a new call.

The call window is titled Simultaneous interpretation, shows its frozen
direction and labels source/translation subtitles. It does not show an Agent
avatar, camera control or Agent task actions. A target-only service produces
only translated rows. Subtitle preview/confirmation follows the shared live-call
policy. Changing saved direction does not change an active call.

Translation sends no persona, chat history or tool definitions, and does not
automatically publish translated speech into the ordinary chat transcript.
The browser stores no raw media, subtitles or provider credentials in its hint.

## Fixed transport

The existing provenance guard and bounded JSON parser protect both routes:

- `POST /api/live-voice/operation` forwards only to `/api/v1/live-voice`.
- `POST /api/translate/operation` forwards only to `/api/v1/translate`.

Both use the configured Remote HMAC gateway, explicit connection identity,
canonical Session/context generation and existing transport epochs. The server
selects the product entry; a browser cannot supply a route root, provider URL or
entry override. No direct service connection or alternate pairing is introduced.
Wire names `phone_revision` and `phone` remain compatibility fields.

For a pre-Translate backend, a plain router 404 on the read-only context query
projects unavailable capability, without inventing a Session binding or routing
to Phone. Typed application errors, authentication failures, service errors and
write outcomes retain their ordinary failure/uncertainty semantics.

## Focused verification

Run from the assigned Workbench checkout:

```text
node --test src/features/translate/*.test.js src/features/live-call/*.test.js src/features/call/callLauncher.test.js server/live_voice_proxy.test.js server/command_ui_proxy.test.js
npm run build
git diff --check
```

The deterministic checks protect fixed routes, cross-entry recovery, independent
hints, foreground admission, canonical direction callbacks, uncertain writes,
React cleanup, translated subtitle rendering, locale controls and Phone
regression. Browser layout checks use an isolated fixture, not a running HASHI
or physical microphone/speaker qualification.

A live pass additionally requires the committed pair of versions to be adopted
by the assigned HASHI6 and non-production Workbench, authenticated target
identity, both real directions, audible output/subtitles, mute, reconnect,
product switching, confirmed release and final Core/source invariants.
Synthetic service probes, browser fixtures and physical observations are
separate evidence. Required lifecycle operations follow their existing explicit
authorization boundaries; they are not test shortcuts.
