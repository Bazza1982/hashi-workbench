# Call Ogg playback repair — 2026-10-21

## Decision

The Call Window is the sole Call audio output and must accept every
browser-decodable format emitted by HASHI's configured shared TTS path. The
current supported response set is MP3, WAV and Ogg. MIME parameters are
normalized before admission; Web Audio performs the actual decode.

## Defect and repair

HASHI successfully generated `audio/ogg` speech, but the Workbench media gate
admitted only MP3 and WAV and raised `call_audio_invalid` before decoding. The
gate now admits Ogg without changing Call ownership, TTS fallback or Agent
Presence audio behavior.

The regression uses a real, minimal Ogg/Opus stream in headless Chromium. On
the previous implementation it failed with `call_audio_invalid`; on the repair
it decodes, starts and completes through the production playback path.

Automated validation runs muted and does not claim speaker routing or perceived
sound. On 2026-10-22 the production Workbench service loaded executable commit
`7d4484afe55791a2d480d42d5925093a2a594d84`, authenticated to HASHI3 running the
paired repaired Function generation, and the user confirmed that the live
voice test passed. This closes audible acceptance for that tested
Workbench-to-HASHI3 route; it does not claim iPhone Safari, other devices, or
every voice configuration. The following documentation-only closeout commit
does not change the tested playback path.
