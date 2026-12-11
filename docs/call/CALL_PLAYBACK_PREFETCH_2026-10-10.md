# Call next-segment preparation — 2026-10-10

Frontend Connector owns this external client correction. Previously each
segment finished playing before the next synthesis request started, adding a
provider wait between segments. The controller now starts exactly one next
segment when current audio is ready, without awaiting it before playback.
A failed prefetch is observed immediately and shown only when reaching that
segment; explicit retry, order and call/playback lifetime fences remain.
There is no additional polling loop or increased refresh rate.

Two focused cases reproduced the old delay. All 30 controller cases pass,
including slow prefetch, hangup and failed-prefetch retry. The production
client build passes. The backend's optional short first phrase uses the same
existing speech-segment protocol and is independently qualified in HASHI3.

The paired Call voice menu was also checked in full built-app fixtures at
320/390 phone widths and 834/1194 iPad sizes. Localized voice buttons remain
44px and audio time advances on the MP3 sample. Windows Playwright WebKit's
known native-controls Temporal.Duration warning is retained in the evidence;
these checks do not claim physical iOS performance or whole-call latency.

Publication is limited to this controller and its built hashed assets, keeping
unrelated serving changes intact. Source, entry-asset hashes and local/public
HTTP verification are recorded in the ignored Call audit receipt. Old hashed
assets are retained for open pages. No HASHI backend or Core restart is required
for the static client; open device pages need a reload.

Grok STT configuration is a separate instance change. The backend voice menu,
sample publication and short first phrase still require the qualified Functions
generation to be adopted; they must not be inferred from this client build.
