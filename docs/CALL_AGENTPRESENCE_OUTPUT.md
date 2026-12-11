# AgentPresence video output in the Call Window

Functional owner: Frontend Connector Call presentation and transport.
Workbench owns the browser window; HASHI owns Call/PAO and service selection;
AgentPresence owns character assets and video-reply audio/video presentation.
No Core, PCM, inference, or Phone pipeline changes are required here.

The upstream contract is HASHI's
docs/HASHI_CALL_AGENTPRESENCE_VIDEO.md (call-output/1). This document records
the window implementation, not a second protocol authority.

## Behavior

- The proxy preserves the upstream output capabilities, presentation receipts
  and public voice-service projection. Existing Remote HMAC and connection
  binding remain authoritative; control requests cannot add owner/URL/key fields.
- A capable context adds call-output/1 to the frozen start request. An external
  AV answer is never passed to browser audio decoding. Browser dialing,
  connected cues, speech and fillers yield before speech_commit.
- Commit acceptance remains preparing. Only a matching playing receipt changes
  the window to speaking; completion advances the segment queue and resumes VAD.
  Call ID, AP context, utterance and output generation must match.
- The browser has no acoustic reference for AP's separately played audio.
  Input is therefore paused during external playback. Stop speaking explicitly
  interrupts AP, then resumes listening after acknowledgement. Automatic
  acoustic barge-in against external AP audio is not claimed.
- Background suspension and repeated snapshot failures interrupt the scoped
  AP turn. Late receipts and reconnection cannot replay that answer. Hangup
  during preparation cannot commit a late result.
- An invalid or failed external presentation ends the bound call rather than
  playing a separate audio fallback or silently reopening input.
- Legacy browser audio and its existing echo-aware barge-in remain unchanged.
  Camera input is independent of avatar output. Phone is not exercised by
  the live video-output validation.

## Verification and adoption

The focused external-output regressions were observed failing before the fix.
The complete Call directory currently passes 159 checks, including the native
Chromium window/media checks. Desktop and narrow-screen controls remain visible
with the translated AP playback notice.

These are component/browser checks. They do not establish live PAO admission,
physical microphone/speaker acceptance or a completed normal /call.

Adopt a compatible HASHI Call Function and this Workbench candidate together.
A read of the running Call context must advertise call-output/1 before an
AP-linked live acceptance. Source commit, build identity and actual process
adoption are separate evidence. Never bypass target_busy or cold-restart Core
to make an acceptance pass. Keep VideoTTS disabled until both consumers are
actually ready.

PowerShell, from this checkout:

    node --test src/features/call/callExternalOutput.test.js

Full Call component/browser checks:

    $callTests = Get-ChildItem .\src\features\call\*.test.js | ForEach-Object FullName
    node --test --test-concurrency=2 @callTests

The HASHI3/Workbench release gate remains docs/NON_PRODUCTION_ACCEPTANCE.md.
A scoped video-output check is not a release-pass for that entire suite.

## Rollback

The change adds no dependencies or persisted Workbench settings. Revert the
owning Workbench change and rebuild its approved frontend/backend candidate.
Use the upstream revision-checked Call configuration interface if disabling
VideoTTS; do not replace configuration files or reset user state. Keep an
active call bound until its normal end is confirmed.
