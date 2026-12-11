# Direct Call answering experience — 2026-10-10

Functional owner: Frontend Connector. Engineering layer: Workbench Call media,
feedback and lifecycle. The paired server opening turn is owned by the PAO Call
Function and PCM supplies its effective Persona and spoken context. Core is
unchanged.

## 2026-10-14 time-aware opening and filler rotation

The paired HASHI Call Function now gives the opening model the current local
date/time and the latest user-message timestamp from the same Conversation
Session. Workbench does not choose a greeting; the Agent uses those facts with
its existing Persona and conversation context.

For waiting audio, each locale exposes ten short, ten medium and ten long
fillers. Workbench preserves the existing three latency stages, starts each Call
at a Call-specific point in each tier, and walks all ten choices before
repeating that tier. Filler assets are requested on demand and reused after
preparation. They remain outside captions, transcript history and Agent
answers. HASHI slots 0–9 are short, 10–19 medium and 20–29 long.

## Behavior

A direct Call now has an audible phone lifecycle. Workbench starts symbolic
dial/ringback feedback on the user's activation and keeps it for at least 1.4
seconds while the Agent opening is prepared. It then plays the connected cue,
speaks the Agent's once-only greeting, and opens the microphone. Confirmed
start, turn, snapshot and speech failures play the failure cue; confirmed
hangup plays the end cue. Recovery snapshots preserve an unfinished opening and
never replay a completed greeting.

After a confirmed hangup, the route owner can briefly continue projecting
`busy`. Workbench now performs only two delayed settlement reads (700 and 1800
milliseconds), stops as soon as `busy` clears, and never turns this into idle
polling. The entrance therefore returns from “line busy” without a page reload.

The opening is a server turn with sequence zero. User speech begins at sequence
one. The browser does not fabricate a user message or a transcript line merely
to make the Agent greet.

## Failure boundaries

A failed opening does not strand the Call: Workbench plays the failure cue and
allows the caller to continue after the feedback interval. Brief network read
failures retain the existing bounded recovery policy. Background suspension,
manual mute, camera closure, explicit retry and uncertain audio submission keep
their previous authority and idempotency rules.

## Evidence and publication

The opening, minimum dialing interval, connected/failure/end cues, one-time
playback, recovery, sequence order and retry paths have focused red/green
coverage. The clean Call frontend suite passes 69 checks and the production
build passes.

Source commits are `700ade0`, `85d31b2` and `f9c6104`. The public Workbench
serves `assets/index-Ba3vxzvU.js`; both the active service worker and its
controller report build `f9c6104ba662`, with no waiting worker. Visual inspection of the
public entry measured a 390 by 640 pixel phone-shaped Call surface, observed the
dialing state, and completed a confirmed hangup.

The public static client is adopted without a HASHI restart. The paired HASHI4
opening Function is synchronized separately and still needs an explicitly
authorized shared Function replacement before a live Agent greeting can be
claimed. Automated feedback tests verify browser audio-state behavior; this is
not a physical speaker or hearing acceptance test.
