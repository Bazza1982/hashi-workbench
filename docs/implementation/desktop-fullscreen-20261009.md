# Desktop fullscreen presentation — 2026-10-09

Owner: Frontend Connector/client presentation; engineering placement: external
client UI in the replaceable Functions/client layer. This changes local
presentation state, not desktop leases, capture profiles or HASHI Core.

Approval: the user accepted immersive fullscreen with a small expandable top
handle and requested immediate Workbench publication and reload.

## Decision and FYI

- The desktop surface owns the entire fullscreen viewport. It keeps the full
  frame's aspect ratio and scales using the existing image-coordinate policy.
- Controls overlay the surface. A small top-centre handle reveals the panel
  by mouse hover, click, keyboard activation or touch. Expanded controls do
  not change the image dimensions or reconnect the remote session.
- Controls hide after three seconds away from the panel, unless pinned,
  editing text, using a select or navigating controls by keyboard. A single
  disposable timeout controls this; no new continuous polling or animation.
- Control, display selection, text input and exit are readily available.
  Refresh profiles, zoom, reconnect, disconnect and touch mouse actions are
  under More. Existing non-fullscreen operations remain available.
- UI interactions reset pending remote input without surrendering the lease.
  Panel keys remain local. Esc still exits fullscreen and does not become a
  remote Escape; exiting leaves the existing desktop session open.
- Browser-native fullscreen and the existing phone viewport fallback share
  the same overlay. Safe-area space protects controls, rather than shrinking
  the frame. Four current locales are complete; frozen locales use English.

## Validation

The existing layout failed a browser viewport check: a 1920×1080 fullscreen
session left only 1896×945 for the surface, beginning at (12,100). After the
change, the surface and a matching-aspect frame occupy 1920×1080 at (0,0).

The owning desktop suite passes all 46 checks. Actual component browser tests
verify expanded/collapsed geometry, hover reveal, auto-hide, pinning, select
focus, text-input isolation, normalized remote coordinates, exit continuity,
phone-native/fallback layouts, touch gestures and notice overlap.

Build, publication hashes, actual browser observations and reload evidence are
recorded separately in the private deployment directory. Existing unread and
call repairs are preserved; offline component evidence is not a claim that
every physical phone or browser has been operated.

## Publication and live observation

The candidate was published on 2026-10-09 with build identity
`desktop-fullscreen-20261009`. Local HTTP and the authenticated public entry
both serve the candidate. The desktop Electron window was reopened with its
existing profile, and the public browser was reloaded and verified against
the published entry asset. The Workbench server remained running.

Live Chromium observation used the existing HASHI3 desktop transport and
display 4, without acquiring input control. Native fullscreen filled the
2133.33 by 1200 CSS-pixel viewport; the matching-aspect desktop frame filled
it within subpixel rounding. Actual collapsed and expanded screenshots were
captured. They are evidence of the displayed UI, not a long-run connection
stability result.

During preview, desktop discovery initially failed and recovered on retry.
Later frame requests intermittently failed with `desktop_upstream_invalid`
and `desktop_outcome_unknown` (server HTTP 503). Reconnecting recovered
viewing temporarily. No backend code, Core, gateway authentication or
desktop binding was changed to hide those failures. Connection stability
requires its own follow-up; fullscreen layout validation remains complete.
