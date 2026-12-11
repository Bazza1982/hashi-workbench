# Call control selected and focus visuals

Date: 2026-10-10
Owner: Frontend Connector / Workbench
Layer: external frontend presentation
Core change: none

## Observation

When the camera was active, the camera control showed a large selected pill
around the whole icon-and-label column. Keyboard focus added a second outer
ring. The result looked like an oversized oval behind the circular control and
could overlap the label, especially in the compact call panel.

## Cause

The shared button design system paints hover, active, pressed, and focus state
on the button element. A call control uses that button as a tall layout wrapper
around a separate circular icon and its label. The generic state therefore
painted the wrapper instead of the intended circle.

## Decision

Keep the complete icon-and-label button as the accessible interaction target,
including its existing `aria-pressed` state. Keep that wrapper transparent in
hover, active, pressed, and focus-visible states.

Render the visible state on the circular icon:

- pressed controls use the selected surface and focus-coloured icon border;
- keyboard focus uses the standard focus ring around the icon;
- hover continues to affect only the icon;
- labels remain outside all backgrounds and focus rings.

The same rule covers camera-on and microphone-muted controls.

## Focused validation

A real-browser regression test first failed against the reported defect because
the pressed camera button had an opaque wrapper background. It passed after the
style change.

The test renders the real call control in Chromium at PC (1440 x 900), pad
(820 x 1180), and phone (390 x 844) viewports. It verifies a transparent,
borderless, outline-free wrapper; a square circular icon; an icon-scoped focus
ring; no icon/label overlap; and viewport containment. The three resulting
screenshots were also reviewed visually.

The selected call checks pass 47/47, including the existing responsive call
window and React behavior. The production Workbench build succeeds.

## Adoption

The qualified build from source commit `735d4af` was published to the current
Workbench service by copying hashed assets first and replacing the HTML entry
last. The served entry references the new CSS and JavaScript assets, and a live
HTTP range read of the stylesheet contains the icon-scoped state and focus
rules.

The Workbench process remained running. Already-open pages need one reload to
adopt the new assets.
