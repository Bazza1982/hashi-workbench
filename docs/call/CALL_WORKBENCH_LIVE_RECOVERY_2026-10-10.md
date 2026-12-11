# Call and Workbench live recovery — 2026-10-10

Functional owner: Frontend Connector. Engineering layer: Workbench browser media,
lifecycle and static publication. No HASHI Core change or runtime reboot is part
of this repair.

## Observed failure

After the HASHI4 reboot, a real Workbench Call opened into a paused microphone,
could not complete voice chat, and used a nearly square desktop panel. The
connected public browser also had three different frontend generations at once:
the loaded page bundle, active service worker and waiting service worker did not
share one build identity.

Two further defects were reproduced through the public entry. Selecting an
inactive Agent executed a controller effect that referenced an undefined
`agentId`, blanking the whole Workbench. Direct `/Call` treated one transient
Cloudflare `502` during audio submission as a permanent microphone failure and
immediately presented a recovery action even though recording itself was live.
Snapshot polling then repeated that failure instead of recovering the existing
Call.

The public browser's microphone also had a low, variable background envelope.
After cloud STT rejected one segment as noise, only its steady floor was learned;
the louder peak was forgotten. The same background could therefore be uploaded
again every few seconds, creating repeated processing delays without user speech.

The deployed bundle had been built from a dirty tree that reintroduced the local
ONNX speech detector. Call waited for that detector before declaring the
microphone ready and treated detector startup or runtime failure as a fatal
capture failure. Its Worker, model and WebAssembly payload add roughly 15 MB and
continuous inference to the browser. This path is unsuitable as a mandatory
mobile admission gate and explains both complete startup failure on unsupported
clients and avoidable delay or power use on clients where it starts.

The visibility lifecycle independently stopped media when the page became
hidden but never resumed it when the same page returned to the foreground.
Finally, Call explicitly requested a 390 by 360 pixel desktop window even though
the original phone-shaped surface was 640 pixels high.

## Correction

- Restore volume-segmented capture with cloud STT as the speech verdict. The
  runtime no longer imports, starts or waits for a local model Worker.
- Keep a failed audio submission uncertain until two authoritative snapshots
  resolve it. Never replay the possibly accepted audio.
- Tolerate two transient snapshot read failures and recover on the next
  successful snapshot; only a confirmed unresolved state presents a manual
  recovery action.
- Resume media once when the same page returns to the foreground. Native Phone
  also auto-mutes while hidden and restores only an automatically muted state.
- When cloud STT rejects a segment as background, retain its highest observed
  frame envelope as the confirmed noise gate. This prevents repeated uploads
  while preserving quiet input that cloud STT classified as speech.
- Clear inactive Agent state with the bound Agent identifier so it cannot blank
  the Workbench.
- Restore the Call panel to a 640 pixel phone-like expanded height, still clamped
  to the visual viewport.
- Publish the complete static build, including the service worker, from one
  committed build identity so new and refreshed pages cannot mix generations.

## Focused evidence

The focused Call suite passes 67 checks across controller, media, browser,
playback, React and polling behavior. It includes transient transport recovery,
quiet speech onset, isolated spikes and learned variable background. Five Call
voice-menu/preview checks and 20 OpenRouter adapter checks also pass.

The committed build is served by the public HASHI4 entry as
`assets/index-CTprggIy.js`. Its active service worker carries the same committed
revision, with no waiting generation and no false update banner.

Public direct `/Call` opened a 390 by 640 panel, reached `可以说话` from one click,
and remained ready for 24 seconds in the final committed build without entering
reply preparation or microphone recovery. The immediately preceding identical
logic remained ready for 47 seconds. Both Calls ended through the public entry.

Public native Phone opened a 386 by 634 panel and received a real Agent greeting.
Hidden/foreground transitions auto-muted and restored the microphone once, while
an explicit manual mute remained muted after the same transition.

HASHI4 configuration selects `openrouter-grok-stt` with
`x-ai/grok-stt-1.0`. A real H4 provider-chain check transcribed the known Chinese
fixture exactly in 3.284 seconds, produced the full Agent reply by 11.098 seconds,
and prepared its reply audio in 1.072 seconds. Configuration and provider-chain
evidence are recorded separately; the response does not echo model identity.

No HASHI runtime or Core process was restarted or modified. This evidence covers
the public browser and real service protocol; it does not claim physical iPhone
or iPad microphone, temperature, battery or hearing acceptance.
