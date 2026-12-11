# Complete Workbench read-aloud

Workbench sends manual and automatic speech through its existing authenticated
HASHI Remote gateway as sequential short requests. The selected instance, Agent,
language, voice policy, privacy controls and native admission remain owned by
HASHI and the configured speech service. Workbench does not choose another voice
or provider, change native concurrency, or require a Core/model-service restart.

There is no separate utterance character cutoff. The internal 128 UTF-16 code-unit
budget keeps each authenticated request inside existing provider, IPC and gateway
contracts. It never truncates the message; surrogate pairs and order are preserved.
Ordinary HTTP input limits and available resources still apply.

Each returned Ogg segment is validated against its request ID, signature, size and
digest. FFmpeg remuxes all segments into one complete Opus/Ogg asset, retaining the
existing encoding. Encoder delay can leave short pauses at boundaries. FFmpeg must
be on PATH or selected by the instance-owned HASHI_WORKBENCH_FFMPEG_PATH setting.

## Short HTTP delivery

The browser posts the existing speech route with delivery set to job and receives
202 plus an operation ID promptly. It polls that Agent's speech/jobs operation
and downloads the finished asset in requests of at most 256 KiB. No browser
request waits through the complete synthesis, and no HTTP response carries the
whole large Base64 asset. The original player receives the complete verified
asset after download. A browser with Web Crypto also verifies the final digest;
all browsers validate the declared total, offsets, chunk sizes and Ogg signature.

The existing synchronous route remains for compatible callers. Older Workbench
servers that ignore delivery still return their synchronous response; that is
compatibility behavior, not evidence that a long request survives an external
proxy. Both the server and frontend must adopt this change. Serving the new build
from one URL does not prove that another installation or cached build adopted it.

Operation IDs identify transient delivery, not a new role or permission system.
Creation and access retain same-origin checks, the selected connection, Agent,
and existing Remote HMAC authentication. Switching connection invalidates an
operation. At most eight transient operations are retained, including cleanup
that has not settled. This does not add native CPU/GPU seats.

Closing a page requests cancellation and stops later segments. An abandoned
operation expires after 60 seconds without polling; finished or failed delivery
expires after 120 seconds without access. An in-flight native segment keeps its
ordinary completion barrier. Processing audio is temporary, removed after
delivery, failure, cancellation or expiry for legacy transient clients. The saved-reading protocol separately preserves complete published parts and style facts until explicit deletion; see [Saved reading results](SAVED_READINGS.md).
Cleanup failures retain their admission slot and are retried without logging
input, audio, credentials or filesystem paths. A process crash is not proof that
its temporary files were removed.

An incomplete segment fails the operation rather than publishing partial audio.
HTTP and typed provider errors remain explicit. Legacy code/error and current
error_code/error_message envelopes are both preserved.

## Verification and adoption

Focused checks cover 2000/5000 Han characters through a proxy that rejects the
synchronous route, a final asset above 9 MiB, complete-byte digest, cancellation,
expiry, connection/Agent binding, and real Opus remux/decode. The proxy tests use
fixture audio and do not establish real voice or production playback.

Native HASHI /say separately consumes PAO VoiceManager and its configured service.
A Workbench transport fix does not upgrade that Function or remove its configured
request limits. Adopt and qualify the corresponding shared voice change for
that consumer, without changing protected Core.

Real acceptance must load the exact candidate build through the user's entry,
invoke its original control and /say, and verify complete delivery and playback
for both text sizes. Source tests, local-only success and direct Compute success
do not establish acceptance at another entry. No release-pass claim is made by
this document.


## Recovery boundaries
With speech-reading-selection-v1, preparation also binds the effective voice
and generation parameters in HASHI when direction is off. Current readings
continue with that frozen selection if settings change; new readings use the
new settings. Expired selection references explicitly require a new reading.

Explicit retry creates a new attempt only for a confirmed failed HASHI task,
using retry_of and a stable successor ID. Unknown/in-progress work retains its
identity and is queried, never duplicated. Successful subsegments are retained
until their playback batch is saved; persisted recordings survive failures and
cancellation. A failed storage operation rejects that save but does not poison
later saves. Generation slots are released after failure, and retry/persistence
errors remain observable without unhandled promises. Application status is
aggregated over every generated subsegment, including those joined into one
playback batch.
