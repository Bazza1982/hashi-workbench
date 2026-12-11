# Production desktop-view recovery — 2026-10-08

Subsequent production phone/external/fullscreen repair and remaining physical
input acceptance are recorded in
[the mobile follow-up](desktop-mobile-external-repair-20261008.md).

The user explicitly requested deployment to the actual running production
Workbench for testing. This supersedes the earlier HASHI3-only frontend scope
for desktop viewing. Functional owner: Frontend Connector. Engineering layer:
Workbench desktop feature, installation configuration and service deployment.

## Implementation and adoption

The existing Windows Workbench service on port 5176 was identified through its
service supervisor, Node entry and runtime repository projection. Its current
checkout and existing uncommitted experience-settings fixes were retained.
Desktop leaves from the previously tested candidate were integrated narrowly;
server wiring, bounded gateway discovery and the desktop mount changed without
replacing the application or its other feature owners.

Desktop configuration and the authenticated physical-host/interactive-session
binding now persist in the installation state directory. Discovery selects a
verified registration for the computer running Workbench, independently of the
selected chat connection. The production desktop currently uses HASHI3's
working Remote transport; chat remains on HASHI4. No HASHI4 code, Core process
or shared runtime was changed or restarted. Existing HMAC and browser-request
guards remain in place. Phone/Call adoption is a separate task.

The production UI was rebuilt from this checkout, preserving all three
pre-existing modified experience files byte-for-byte. Previous hashed UI
assets were retained for already open pages. The Workbench-only supervisor was
recycled with HASHI's managed process tool and its existing service manager
started the new Node process. The new runtime reported the expected repository,
desktop enabled/ready, and HASHI4 still selected for chat.

## Focused red/green and live observation

Before deployment, the live service rejected desktop requests with
`desktop_disabled`. The first candidate check also exposed two regressions:
English fallback object identity changed, and locked-screen polling stopped
after three failures. Stable locale projection and continued low-frequency
locked-screen polling repaired them; the existing behavioral assertions were
retained. The final focused run passed all 39 desktop, gateway, installation
and fullscreen tests, without skips. The production frontend build and server
syntax checks passed.

The actual served page at port 5176, rather than the isolated 5179 page, then
passed a real browser observation:

- All three current monitor selections returned valid JPEGs decoded in the
  visible image surface. Six real frame responses were observed across monitor
  switching, reload, reconnect and a 412-by-915 viewport.
- The loaded entry script matched the newly served production index. Desktop
  remained bound to HASHI3 and chat remained HASHI4 before and after the check.
- No page errors, control acquisition or input operations occurred.
- Screenshots were inspected: the main monitor shows the Windows lock screen;
  the other two monitor images are black. These observations do not certify
  unlocked desktop content or mouse/keyboard input.

This is production-service adoption and local browser verification. The mobile
viewport does not certify a physical phone or external-network login. Anonymous
public-ingress requests encountered the existing access restriction; that
restriction was not bypassed.

## Evidence and rollback

Private evidence and the original source/UI backup are under the ignored
`state/desktop-production-20261008/` directory. It contains the baseline,
desktop-only patch, focused test/build logs, runtime receipts, browser JSON and
four inspected screenshots. Runtime commit metadata names the checkout base;
the desktop patch is currently uncommitted and is recorded separately in the
deployment manifest. Do not describe it as a clean committed release.

Rollback is limited to the desktop-owned source/wiring files, new desktop
leaves, desktop opt-in and prior UI index/assets in that backup. Preserve other
owners' changes, installation/connection state and user data. Any required
Workbench process termination must use HASHI's managed process tools. Physical
input and direct HASHI4 desktop-transport repair remain open in the nightly
inbox; do not close them with this viewing evidence.
