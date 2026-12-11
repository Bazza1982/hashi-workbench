# Mobile call-entry layout — 2026-10-13

Status: merged into GitHub `main` through PR #6. Continued work uses `main`;
see the [main closeout](main-closeout-20261013.md). Historical live boundaries
below remain unchanged.

Owner: Frontend Connector. Layer: Workbench presentation and interaction. The
user approved this layout on 2026-10-13 for branch `debug-call`: compact chat
removes Phone and video from the header, preserves a centred Agent identity,
and exposes separate voice and video actions in the existing composer More
menu. Desktop header controls remain unchanged.

## Decision and implementation

The compact header now uses equal two-control-width edge rails. Back occupies
the left rail; Search and agent controls occupy the right rail. The Agent name
and model therefore remain centred on the viewport at supported phone widths.

The composer More menu groups Upload and Commands above a divider, followed by
Voice call and Video call. Each action keeps its existing independent route:
voice starts `/phone`, while video starts direct `/call` and requests camera.
If camera startup fails, the existing direct Call behavior continues by voice;
it does not fall back to `/phone`. The active call's entry changes to Return to
call and remains usable. Capability and busy state still come from the existing
call launcher rather than copied UI state.

No HASHI runtime, Core, call protocol, persistence, desktop header, provider or
model behavior changed.

## Offline evidence

Before implementation, focused checks failed because compact chat still
rendered the header call controls and the More menu had no video action. After
implementation:

- focused menu, call-launcher, locale and mobile-layout checks passed 80/80;
- real Chromium geometry passed at 320, 390 and 430 CSS pixels;
- the complete UI policy suite passed 729/729; and
- the production Workbench build completed successfully.

## Live verification

This record covers source and offline browser/build verification only. HASHI4
adoption, service restart and physical-phone observation were not performed and
remain a separate explicitly authorized operational step.
