# Durable reply replay and conversation order

Functional owner: Frontend Connector. Engineering layer: Functions, external
Workbench presentation. User approval on 2026-10-10: validate on HASHI3 first,
then adopt for HASHI4. No additional resident tasks, polling or reconnect loop.

## Problem and decision

An old completed request can remain the latest interactive request while
automatic monitor messages continue. After its final leaves the 60-message
snapshot, the existing delivery catch-up reads it again. Its timestamp is
correct, but it has no transcript source ordinal. Appending it put yesterday's
answer below today's monitor messages while the sidebar still showed today.

Use the existing historical ordering for durable frontend finals as well as
sequenced transcript deltas. Keep canonical source order when clocks differ.
Do not re-anchor an ordered durable frontend final as a local UI event when a
concurrent snapshot completes. History pagination continues to use actual
transcript ordinals; no invented ordinal, expanded snapshot or extra read is
introduced.

Delivery catch-up still drains the frozen endpoint and stops at its existing
terminal boundary. Consume durable events only beyond the existing watermark,
and do not revive provisional previews after the final has been received.
Repeated replay therefore preserves state identity and avoids a new render.

## Validation

Five synthetic regression scenarios cover a completed latest request outside
60 messages, refresh, snapshot races, historical page/feed arrival order,
delayed versus current finals, duplicate replay and reconnect epoch changes.
Before the change, four failed and one passed. After the change, all five pass.
The owning policies pass 54 tests; eight direct-consumer suites pass 85 tests,
including request presentation, Session switching, history and unread behavior.

The private saved Kurage snapshot reproduces the same case offline. After the
fix, the old final is in history, the current tail matches the sidebar, one
existing delivery catch-up completes, subsequent feed reads are zero, and
duplicate replay preserves the render state. This check performs no network
requests. The candidate build passes.

The current published Call restoration, unread and fullscreen changes form the
preservation baseline. Publication receipts record static adoption separately
from source checks. HASHI3 and HASHI4 share the same external Workbench frontend;
the promoted client applies to each instance through the existing connection
boundary. No Core source change or backend restart is required.
