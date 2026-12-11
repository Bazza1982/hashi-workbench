# Restore the originally approved Call capture

Functional owner: Frontend Connector. Engineering placement: external browser
media processing and instance configuration. Scope: HASHI3 and HASHI4 through
their existing shared external frontend service.

## Approval

On 2026-10-10 the user explicitly required immediate restoration of the
previously correct Call for both instances, including the existing optimizations.
Only the original three approved models through OpenRouter may be used:
Whisper Large V3 STT, Gemini 3.8 Flash Lite TTS, and Gemini 3.8 Flash vision.
The default Gemini voice is Achernar. No direct OpenAI service is authorized.

## Implementation

The retained 2026-10-05 local speech capture at `2b61835` supplies `callMedia.js`,
`speechSegments.js`, and `pcmWorklet.js`. The already shipped detector Worker,
Silero VAD v5, ONNX runtime assets and original capture checks are reused.
The current native PCM processor failure guard is retained unchanged: failed
capture closes its microphone, invalidates stale frames and submits no waveform.

The cloud amplitude experiment was authorized only for HASHI2 Arale; it is
superseded for HASHI3 and HASHI4. The restored client needs no additional
cloud speech-judgment model and no new language setting.

The current running release is the preservation baseline. All unrelated
product source, Session pinning, browsing, camera-denial recovery, fixed Call
entries, availability binding, phone behavior and desktop fixes are retained.
The already restored Functions/configuration keep the original approved models,
Gemini voices and styles, TTS prefetch/reuse, retry without rerunning the Agent,
privacy fences and Call-only playback delivery. Core source is unchanged.

## Validation and adoption

The historical red/green recording comparison is retained in the task evidence.
Focused original capture, current controller/UI and native failure tests run
against the candidate. A pre-existing availability test still asserted the old
unqualified URL; it was reproduced on the current release and corrected to
require the actual bound connection rather than weakening the idle-polling test.

Candidate build, actual Worker inference and microphone/worklet capture are
separate from deployment and real provider Call results. Their receipts live in
the instance-local `state/call-restore-20261010` evidence. Human microphone,
background acoustics and subjective hearing remain physical acceptance.

Deployment retains the prior release and older hashed assets for existing tabs.
No Core restart or Core major-version migration is part of this restoration.
