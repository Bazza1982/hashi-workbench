# Mobile Call entry and latency follow-up — 2026-10-10

Frontend Connector owns this external Workbench presentation repair and the
paired HASHI3 Functions observation-wait correction. The user's report concerns
overlapping phone/Call icons, automatic Chinese recognition and response delay.

## UI decision and failure evidence

The compact chat grid assigned both independent call buttons to column 3, row 1
and centered both. Both measured x=297, y=9.5, width=44, height=44 in the 393-pixel
WebKit fixture; the phone target was covered by the Call target. This is a layout
bug, not an absent Call capability.

Use a shared inline-flex group for the existing two entries, with its own mobile
grid column. Back, the flexible Agent title, search, call group and tools each
have separate space. Existing labels, locales, call actions and configuration
remain the source of truth. /phone and /call remain separate, and /call starts
with its camera off.

The full-app fixture now advertises valid Phone and Call capabilities; earlier
question-layout checks omitted both, which left this combination untested.
Regression assertions check both 44-pixel hit targets with elementFromPoint,
non-overlap, and preservation across responsive changes. They do not submit a
real Call, open a microphone or send an Agent message.

## Language and latency conclusion

HASHI3's owning audit is `docs/repairs/CALL_LANGUAGE_LATENCY_20261010.md`.
Its small actual-provider test reproduced short Chinese mistranscription with
the configured Whisper model. Scribe v2 recognized the two short Chinese samples,
a longer Chinese sentence and an English sentence with language left automatic.
These were synthesized samples, not the user's original failed recording.
No recognition model, hard language setting or capture pipeline is changed here.

The reported call's two complete reply-audio syntheses took about 5.1 and 7.6
seconds, exceeding STT's 0.75–3.25 seconds. Current playback starts after the
complete Agent answer and complete audio synthesis. A faster STT model alone
cannot remove these stages. The paired Functions repair wakes a camera-enabled
turn when a usable observation is published instead of waiting for the
continuous observer task to finish. Its existing 2.5-second wait limit and
freshness checks remain; HASHI4 adoption is separate and not claimed.

## Validation and publication

The pre-fix browser regression failed on overlapping hit targets. The focused
Call entry/launcher checks pass (7). The production client build passes.
All 21 phone/tablet/desktop cases pass, including eight rotation/split changes,
using the complete built app with isolated APIs and both configured entries.
Their geometry, screenshots and results are private ignored repair receipts.
Browser simulation does not establish physical iOS microphone or hearing results.

Client patch 140f4ff is published to the existing Workbench service. A complete
source comparison confirmed only the three client files differ from its prior
serving copy. The local service and authenticated public entry return the new
JavaScript and stylesheet; public asset hashes match the build. Old hashed
assets remain available. Existing browser tabs still need a reload. No service
or HASHI runtime was restarted. Unrelated checkout work and the earlier
power/question fixes were retained. HASHI4 backend adoption remains pending.
