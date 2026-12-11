# Restored Call: cold detector startup and recovery

Functional owner: Frontend Connector. Engineering layer: external browser media.
The user authorized review and correction of the restored original OpenRouter
Call, followed by verified delivery for HASHI3 and HASHI4.

The restoration at the beginning of this review already reuses the October 5
local speech detector, segmentation and PCM capture. The same sustained-noise
fixture ends at 3.328 seconds; the rejected cloud-trial amplitude gate never
submits within 40.2 seconds. Existing controller, Session and camera fixes,
voice/style catalogue, TTS preparation/retry and sealed Call playback are retained.

A fresh real HASHI4 Call exposed an additional startup/recovery failure. The
actual local detector assets returned HTTP 200, but the first Worker readiness
arrived after 18.783 seconds. The fixed 15-second deadline had already rejected
the shared preparation promise. Its late ready event could not resolve that
rejection, and explicit microphone retry reused the rejected promise forever.
This timing is an observed cold browser result, not a universal startup estimate.

The detector now permits a bounded 45-second cold startup, without changing its
real-time frame queue or acoustic thresholds. Failure fences and terminates the
failed Worker, clears pending state, and permits a fresh preparation on explicit
retry. Late messages from that Worker cannot join the new microphone. Successful
warm Workers remain reusable; no amplitude fallback or alternate cloud model is
introduced.

Both new failure-boundary scenarios fail before the change and pass afterward.
The focused detector/controller/media/UI scope passes 43 checks. Full build,
actual acoustic Worker/file microphone and real-provider Call verification are
separate receipts in the ignored HASHI3 voice repair evidence directory. Live
fixtures include a declared quiet lead-in for cold startup, like waiting for the
microphone-ready cue, and are not physical-device/hearing acceptance.

This patch records only the detector recovery change, its focused tests and this
decision. The paired checkout's pre-existing restored capture and unrelated
product work remain intact. Publication retains old hashed assets for open tabs;
no HASHI Core restart is involved.
