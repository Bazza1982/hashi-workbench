# Production desktop: phone and external access repair

Owner: Frontend Connector. Layer: Workbench desktop connection, renderer and
browser interactions. The October 8 user request authorizes immediate repair
and production adoption. Focused validation owns discovery/error provenance,
private diagnostics, ordered input, phone gestures and fullscreen.

## Findings and decisions

The desktop installation and HASHI3 backend are enabled. Old discovery could
misreport an unrelated instance's disabled desktop as the bound desktop's
policy. Only that bound connection can now report its own policy. A healthy
saved route no longer waits for unrelated registrations. Authenticated physical
host and Windows-session proof are still required.

Unsupported/rejected native fullscreen now uses a page viewport portal with
safe areas, visual-viewport resize handling and a visible exit. Exit preserves
the session and resets this client's held input. Esc does not also reach Windows.
Safari controls its own browser chrome. Slow swipes use displacement from the
touch start rather than individual event deltas, preventing unintended clicks.
Touch/coarse-pointer phones retain their mouse buttons after landscape rotation.

Production observation found an update notice covering the fullscreen button.
Desktop-owned CSS places notices in normal flow only while the desktop view is
open. Notification actions and the three existing experience fixes remain;
those existing source files were preserved byte for byte.

Desktop tab IDs work without randomUUID on LAN HTTP. Login HTML, origin denial,
network failure and service opt-out now have distinct errors. Unknown input is
never replayed. Historic iPhone Safari 503 receipts lack operation/cause; the
exact old cause cannot be established. New failure logging stores only bounded
operation, verified connection ID, code, layer and status. Images, typed text,
leases, sessions and credentials remain excluded; logging cannot break requests.

## Adoption and evidence

The actual Windows Workbench service on port 5176 adopted the backend through
its managed supervisor/NSSM. UI assets were copied before replacing the index;
older hashed assets remain for existing tabs. Final UI build is
production-desktop-mobile-20261008-d. Desktop transport remains HASHI3 and chat
HASHI4. No HASHI runtime or Core was restarted/modified, and no dependency in
a running Core was installed. This is an uncommitted production patch.

Private evidence: ignored state/desktop-mobile-20261008. The initial seven
discovery/API/fullscreen defect checks, slow-swipe check and landscape-button
check failed before their fixes. Actual production notice obstruction has its
own failed receipt; the initial small notice fixture did not reproduce it.
Early gesture recorder failures were corrected to acknowledge fixture input
and await acquisition and are not claimed as defect evidence.

Final matrix: 51 passed, zero failed/skipped; all nine browser cases also passed
on WebKit. Production build and Core protection passed. Served-production
WebKit and Chromium phone contexts decoded real JPEGs, portrait/landscape
fullscreen, visible exit, retained touch controls, reconnect and reload.
Inspected screenshots show Windows lock UI, not an unlocked working desktop.
Two unrelated unread-state telemetry warnings on WebKit reload are explicitly
retained in the report; this is not a clean whole-app certification.

Signed-in connected Chrome separately verified https://workbench.barryli.phd
serves the same production checkout/run, new entry, enabled HASHI3 desktop route
and decoded real JPEG without desktop errors. This certifies that authenticated
browser's public ingress, not the physical phone's own login. Anonymous traffic
encounters existing Cloudflare Access. Direct LAN port 5176 remains unreachable
because the service listens on loopback behind that protected ingress. No public
unauthenticated listener or authentication bypass was introduced. A safe invalid
request also verified the new diagnostic event in the actual running log.

## Remaining acceptance and rollback

Subsequent unlocked physical input, browser-native touch emulation and signed-in
public-input observations passed in
[the input follow-up](desktop-input-repair-20261008.md). Actual physical-phone
and complete credential-login acceptance remain separate. HN-20261006-004 keeps
those boundaries open; HN-20261004-004 retains its
separate HASHI4 transport defect. Phone/Call is a separate nightly item. Earlier
viewing checks did not cover Safari API support, notice overlap or rotation;
those missing cases are now covered. The original service-stop cause remains
unknown. Do not use image/emulation evidence to certify mouse or keyboard.

Source/UI backups and deployment manifest are in the evidence directory. Roll
back only this desktop follow-up; preserve other owners' work, connection and
installation state, user data and the three existing experience fixes. Source,
built assets and running service adoption are separate facts in the manifest.
