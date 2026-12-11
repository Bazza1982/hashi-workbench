# /call implementation and local handover

This is the independently implemented, opt-in **second path**, not a replacement
for `/phone`. The PRD is beside this file. Both repositories use `feature-call`.
No main merge or deployment is part of this change.

## UI delivered

The normal chat header now has a distinct call/chat icon beside the existing
phone icon. `/call` and `/call settings` open the same compact preflight/settings
card; `/call end` ends its media session. These are explicitly client-local
commands, intercepted before Message submission, not new Telegram commands.
The existing single-recording microphone remains separate.

Desktop /call uses a **340 px floating card**, positioned inside the central
conversation area's edge, above the composer; it does not reflow the chat or take
over the center pane. Title-bar drag is constrained to the viewport. Minimize
leaves a small floating strip with identity, timer, microphone and end/restore.
The left list, right information sidebar, main transcript and input remain usable.
Styles use existing theme tokens under `.call-*`, never `.live-call-*` overrides.
Mobile follows the existing full-screen/safe-area convention and can minimize.

Audio mode shows Agent avatar, status, turn captions and three primary controls
(mic, end, camera). A manual "Done speaking" control complements automatic VAD.
The camera adds a real user preview with "Use this frame"; it is **not an animated
Agent/person video**. A pinned frame is used once on the next speech turn.
Captions appear after the utterance (batch STT), not a fabricated realtime stream.
Only stable final Agent text is spoken. Stop playback is distinct from ending
the call or cancelling an accepted Agent task.

## Configuration and transport

Set `HASHI_WORKBENCH_CALL=1` in this test Workbench's ignored `.env`; leave
`HASHI_WORKBENCH_LIVE_VOICE` unchanged. Restart only the intended client process
when authorized. The normal server mounts `POST /api/call/operation` after the
existing provenance guard and before the large general body parser. It pins the
selected connection and uses existing HASHI Remote/HMAC via the gateway client.
The client checks `GET /api/call/availability` and hides its entry and card when
the server flag is off. Open tabs recheck every five seconds; changing `.env`
requires reloading the Workbench server. Ending an existing call remains
available while the flag is off.
No provider key, arbitrary model URL, native model process, new pairing protocol,
or second inference engine is added to Workbench. Demo builds get no fallback.

On the paired HASHI host configure its ignored `call_profiles.json` using
`examples/call_profiles.example.json` and `docs/call/IMPLEMENTATION.md`. Local
means **the HASHI host**, not necessarily this browser's computer. The shipped
adapter supports OpenAI-compatible STT/TTS/vision endpoints from cloud vendors
or local sidecars. Other protocols require an adapter. The HASHI2 experiment
uses OpenRouter's Gemini 3.8 TTS speech style metadata through HASHI's adapter.
Example IDs must be replaced with real
model/voice IDs. The main reasoning model follows the selected Agent/session.

Settings expose STT, TTS and optional visual observer targets, voice IDs, and only
options explicitly declared by each target. Saving uses the server configuration
revision; changing target clears incompatible options. A cloud-consent checkbox
is required for the selected cloud stages at each new call. No silent cloud
fallback. Privacy level 2/unknown on HASHI blocks unqualified cloud media.
The trial voice menu shows each Gemini voice's documented style descriptor,
and a separate speaking-style field is available when the target declares it.

Call availability in the service setup is projected from the existing availability
refresh. A verified enabled or disabled response is distinguished from an unknown
result and from a previously verified result whose refresh failed. The last known
value does not become a new permission gate, and showing the status adds no
polling or media operation.

## Lifetime, permissions and recovery

The root controller is independent of `/phone`. It pins connection, Agent,
Session, context generation and call ID. Navigating to another Agent merely
leaves the original call floating; it cannot redirect audio to the new chat.
Changing backend connection or context generation closes media. /phone and /call
cannot own the foreground simultaneously; HASHI also enforces an interlock.

Capture uses a tiny WebAudio AudioWorklet and PCM/WAV encoder, not a local model.
It needs a secure browser context (HTTPS or localhost), microphone permission and
AudioWorklet support. VAD uses a conservative 800 ms silence threshold; a manual
finish button is available. No-audio segments are not submitted. Capture stops
during inference. During Agent playback the microphone remains open only for the
local barge-in path. The first two seconds after playback starts are a hard
no-interrupt collection window. After that window, only locally confirmed speech
whose waveform is explicitly classified as non-echo may stop playback. Strong
playback matches are echo, clearly weak matches are non-echo, and the confidence
band between them remains indeterminate instead of being treated as caller
speech. Known echo and unavailable/indeterminate comparisons keep listening.
Barge-in additionally requires eight consecutive 32 ms admitted speech frames;
the local speech probability, loudness floor, two-second collection window and
400 ms acoustic-delay search remain unchanged. Once barge-in is confirmed, the
remaining user utterance is captured normally. A camera is
requested only when enabled; closing stops its tracks. A hidden page suspends
capture and requires an explicit user action to resume; background audio/device
support is not promised.

Server-side generation/sequence/idempotency protect an uncertain upload from
creating a duplicate Agent Run. Polling resolves accepted results; it never
resubmits a recording. On reconnect/lease expiry, inspect the text chat before
starting another call. Ending call media leaves accepted reasoning running in the
normal chat. Failed TTS is retried independently. Raw media is not stored in
IndexedDB, service worker caches, client drafts or debug-body logs.

Call speech playback accepts the shared TTS platform's browser-decodable MP3,
WAV and Ogg outputs. MIME parameters are normalized before admission (for
example `audio/ogg; codecs=opus`), while the browser's real Web Audio decoder
remains the format authority. Unsupported or oversized payloads still fail as
`call_audio_invalid`; the Call Window remains the sole Call audio output.

## Local commands

```bash
npm ci
node --test src/features/call/call.test.js src/features/call/callReact.test.js
node --test src/features/live-call/liveCallPolicy.test.js src/features/live-call/liveCallApi.test.js server/request_privacy_policy.test.js
npm run build
git diff --check
```

Use Node 22 as required by this repository. The focused UI test renders the actual
React component; it is not a live browser/device acceptance test.

## Required local acceptance

1. Verify `/phone` start, captions, mute, recover/end and original settings first.
2. Enable only this test /call, choose endpoints/voice, save and start. Confirm
   cloud disclosure or all-local mode accurately describes every media stage.
3. Speak Chinese, English and mixed technical terms; compare actual latency and
   transcription to the existing CPU path. Do not claim better quality from
   network location alone.
4. Verify narrow floating card, drag/minimize/restore, unchanged sidebar, usable
   composer, captions scroll without snapping back while reading older lines.
5. Enable camera, allow/deny permission, pin a frame, move the object away before
   speaking, and confirm the pinned frame is the one used. Close camera and check
   the browser/OS device indicator turns off. There is no generated Agent video.
6. Stop speech, mute, end during STT/reasoning/TTS, change Agent view/context/
   connection, expire the lease, close/reopen page, and deny autoplay. No double
   admission, orphan capture or automatic cloud/model fallback is allowed.
7. Test mobile Safari/Chrome separately. Validate safe area, permission lifecycle,
   captions, background suspend and explicit resume; no blanket compatibility claim.
8. Capture results and fix within feature-call. Do not merge main without approval.

## Scope not claimed

Streaming STT, word timestamps, continuous video, Agent animation, native image
Engine delivery, auto-installed local models and provider-directory voice browsing
are future capabilities. Current voice menus use the trusted target catalogue.
A profile editor is implemented; an idle paid-provider voice audition is not.
This release does not publish dollar cost estimates. Use provider billing for a
bounded canary and record actual measurements before broad rollout.
