# Mobile idle polling and audio loading — 2026-10-10

## Ownership and authorization

Owner: Frontend Connector, external Workbench presentation/runtime client.
The user reported phone heat and rapid battery loss while listening to chat audio,
and requested refresh/idle inspection. Existing scope includes local browser
verification and narrow Workbench publication. No HASHI Core change or runtime
restart is part of this repair.

## Findings and decisions

- Question discovery ran every two seconds and reboot discovery every second,
  including hidden pages. The visible overview panel also polled while hidden.
- Use serialized, visibility-aware request scheduling. No timer is left while
  hidden or while a read is in flight; return to the page reconciles immediately.
  Idle question discovery sleeps 15 seconds; active Runs and pending questions
  retain two seconds. Reboot discovery sleeps 10 seconds when no live operation
  exists, and uses one second while tracking a nonterminal operation.
- Equal question/overview/reboot data retains identity instead of rerendering.
- Browser preload hints do not enforce an audio resource boundary. WebKit fetched
  all 12 fixture tracks even with preload=none. Inline players now receive their
  source only after explicit play activation. Native playback, seeking and
  background listening remain native; the player is not replaced by polling.
  Four active locale catalogs own the play label.
- History completion could be discarded because its request identity was deleted
  in finally before React applied the queued update. Retain the settled identity
  while clearing its pending flag. Retries remain possible and newer reads fence
  older completions. Explicitly selected Sessions filter aggregate Agent history,
  preserving the existing no-cross-Session view invariant.

## Evidence

The full built app uses isolated local API fixtures and a local HTTP WAV source;
no fixture sends a HASHI or Telegram message.

- Chromium phone baseline: in 15 seconds, 15 reboot discovery reads plus 7 question
  reads, both foreground and hidden. Twelve unused tracks preloaded.
- First polling repair: the same foreground interval fell to 1+1 reads; hidden
  interval had zero reads. Final media gating also passes WebKit phone/iPad:
  zero tracks load before activation, exactly one chosen track loads afterward.
- WebKit exposed an idle history spinner. After retaining completion identity,
  the same scenarios have zero running idle animations and zero hidden reads.
- Playback time advances across visibility changes, the native element survives,
  pause/resume works, and return to visibility immediately refreshes both owners.
  Phone and iPad screenshots were inspected for full-width controls and overflow.
- Question React checks preserve no-default selection, exact retry identity, the
  active-Run cadence, idle backoff, hidden suspension and selection retention.
- Existing controller checks preserve Session selection, stale-send rejection and
  connection rollback. The media presentation check now asserts no URL before
  activation, one play activation, and the existing in-app detail viewer.
- The iPad question rotation/selection/submission regression passes.

## Validation limits

These are desktop Chromium/WebKit browser measurements, not phone temperature,
power or battery measurements. The visibility transition in the fixture exercises
the browser visibility contract; a real connected browser is checked separately.

Playwright WebKit on Windows raises a single native-controls Temporal.Duration
warning. A standalone native audio page without any Workbench code reproduces
the identical controls-engine stack while audio time advances. The browser
regression retains this specific warning separately, requires that it never
repeats, and fails on application errors. It is not presented as physical Safari
verification or suppressed from the evidence.

## Adoption

Source patch commit 716fae7 was reviewed and passed 44 focused tests. The final
build's Chromium phone regression passed with 15-second foreground/hidden
samples, zero unused media loads, native pause/resume and immediate catch-up.
WebKit phone/iPad passed with the documented single native engine warning.
The actual service was updated atomically after backing up its prior entry and
changed sources; prior hashed assets and pre-existing serving changes remain.
No process or HASHI runtime was restarted.

The public browser loaded index-DVKAxPXT.js. Its real hidden document completed
zero API reads in a bounded 15.277-second Resource Timing observation. This does
not measure traffic inside an already-open event stream. The new service worker
was waiting for activation; existing clients were not forcibly reloaded.

The actual local service was opened in phone (393x852) and iPad (834x1194) browser
viewports. Both loaded real chat history (81 message blocks), one transcript,
the composer and deferred audio controls, with no application errors, horizontal
overflow or lingering history spinner. Screenshots were visually inspected.
Public/local asset bytes match the final tested build. H3/H4 protected Core
checks passed; only owning FYI documentation is changed in those checkouts.
Ignored artifacts, screenshots, original-controller backup, native-controls
reproducer and deployment rollback receipt live under the H3 state artifact
folder workbench-power-20261010.
