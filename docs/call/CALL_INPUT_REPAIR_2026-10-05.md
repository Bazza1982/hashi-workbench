# Call input and system audio repair

## Current decision for HASHI3 and HASHI4: original local speech capture

The user's 2026-10-10 instruction restores the original approved capture and
OpenRouter combination for both instances. Reuse the retained local detector
implementation and existing optimizations; the isolated HASHI2 cloud experiment
below is historical and does not authorize its promotion to these instances.
See [approved restoration](APPROVED_RESTORE_2026-10-10.md) for implementation,
preserved fixes, validation and adoption boundaries.

## Historical decision: isolated HASHI2 cloud speech judgment

On 2026-10-05 the user approved replacing the local speech gate with volume
segmentation and cloud judgment/transcription, without selecting a language.
Frontend Connector owns this external browser input and the existing Functions
call contract. It supersedes the local detector decision documented below for
the isolated HASHI2 call experiment.

The client sends possible speech or noise after 800 ms of quiet, retaining
256 ms of onset and a 59.8-second bound. Its microphone path does not import,
load, initialize or run Silero, ONNX or a model Worker; packaged legacy detector
assets remain available to already-open old tabs. PCM processing and existing
browser echo cancellation, noise suppression and gain control remain.
Only an explicit cloud rejection confirms a sealed recording's numeric
background estimate. Cloud-confirmed speech cannot raise the next input gate;
late or duplicate verdicts cannot change or discard a newer live recording.

The paired Functions response separates ignored audio from a service failure.
Ignored input resumes listening once, consumes its turn sequence and creates
no conversation row, Agent Run or TTS. Muting, backgrounding, hangup and stale
snapshots preserve their device boundaries. Native capture failure remains an
error; no partial or stale waveform is submitted. Diagnostics contain numeric
levels and state, never audio, transcript or a claimed local speech confidence.

The prospective instance-local STT target uses a single Gemini 2.5 Flash Lite
audio request for a typed speech flag and verbatim text. Actual gateway probes
accepted Chinese speech and mixed speech/noise, rejected silence/tone, and
kept a synthetic quiet interjection as speech while mistranscribing its words.
Thus short-word accuracy and whole-call speed remain user device acceptance.
Focused checks include actual isolated browser microphone/worklet capture with
model Workers disabled. No normal browser, physical microphone, speaker or
HASHI runtime was changed by those checks.

Paired backend adoption must precede publication of this new microphone path.
New HASHI2 hot replacement is separately approved; source checks, artifacts,
runtime adoption and ordinary-entry physical acceptance are distinct. Deployment
retains old hashed assets and atomically replaces the entry. The Agent model,
reasoning and context are unchanged.

## Previous decision: local speech gate and call sounds

Owner: Frontend Connector. Engineering placement: external browser media
processing through the existing Functions call contract. The user approved
the local speech gate and restored call sounds on 2026-10-05, with no noticeable
extra conversational delay. This repair is delivered through the ordinary
Workbench entry used with HASHI2; the standalone preview is not user acceptance.

The microphone's old RMS-only trigger admitted pure noise to STT. Capture now
requests the existing browser noise suppression, echo cancellation and gain
control, downsamples continuously to 16 kHz, and runs packaged Silero VAD v5 in
a dedicated local Worker. There is no wake word, cloud filtering request, text
interpretation or Agent runtime in the client. A rejected signal cannot produce
a WAV turn. Detection initialization, execution or overload failure pauses
capture rather than silently restoring amplitude admission.

The detector warms during connection, reuses its local runtime across turns,
retains 256 ms of onset audio, requires 96 ms of speech evidence, and retains the
800 ms silence endpoint and 59.8-second bound. Quiet speech, including “嗯” and
“停”, remains valid. The connected sound and ready state wait for microphone
readiness. This detects speech acoustically; it does not distinguish the caller
from another person or television speech.

Dialing, ringback, connected, busy/failure and confirmed hangup use the existing
Phone feedback catalogue. Cancelled/stale connection audio is stopped, and an
unconfirmed hangup never announces completion. No new PAO message, permission,
provider choice, camera rule or persistence writer is introduced.

Validation records are kept with the original call task: capture/feedback red
states, focused green tests, actual browser acoustic inference and synthetic
microphone capture. Noise/knock/tone samples are rejected; short and quiet speech
is retained. Warm frame processing is normally below 1 ms on this PC. Matched
normal samples add 32–96 ms at the endpoint. The old amplitude gate can truncate
quiet syllables; its prematurely early endpoint is not a valid complete-utterance
latency baseline. The 100 ms incremental target and speech-end-to-audible-reply
timing remain physical acceptance, distinct from local computation measurements.

Source, deployed frontend artifacts and user device acceptance are tracked
separately. Deployment preserves old hashed assets for already-open tabs, then
atomically replaces the normal entry. No HASHI instance, Agent or Core restart
is required for this frontend-only repair. Human microphone, real background
noise and listening still require ordinary-entry acceptance.
