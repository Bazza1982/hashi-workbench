# Workbench latency diagnostics and draft-sync load — 2026-09-22

## Scope and approval

The user approved a latency-diagnostics enhancement and asked that draft synchronization be tested as a possible source of perceived delay. Functional owner: Frontend Connector. Engineering layer: external Workbench browser/server. HASHI Core and HASHI instance source are out of scope.

## Baseline evidence

One approximately 42-minute production sample contained about 1,450 draft-sync requests from three renderer sessions. About 1,300 were roster-wide checks with the same Agent set, approximately 32 draft requests per minute overall. The Workbench server processed draft requests quickly (server p95 about 2 ms), while the affected Edge renderer observed draft-request p95 around 7.6 seconds and a maximum around 29.2 seconds. The prior telemetry could not distinguish save, pull, delete or batch refresh, nor queue wait or next paint.

This supports draft synchronization as browser load and a plausible contributor, but does not assign all perceived latency to the draft store.

## Decision and implementation

- Roster-wide draft checks use a stable connection/endpoint/Agent-ID identity instead of the frequently replaced Agent metadata array.
- Hidden Chat surfaces do not initiate the batch check; concurrent equivalents share one request.
- Draft diagnostics classify the operation and measure debounce, queue, serialization, fetch, parse, server processing, local persistence and next paint without recording draft content or scope tokens.
- The Windows service enters through the existing observed server bootstrap, enabling event-loop/CPU/memory samples and inherited request traces.
- Browser-to-Workbench trace identities propagate to the upstream HASHI hop.
- Routine fast requests, ordinary event-delay entries, empty transcript decodes and repeat message replacements are summarized. Slow, failed and user-interaction traffic remains exact.
- Typing is represented by a content-free burst rather than per-character logs, and session-buffer persistence is coalesced.

## Verification status

Focused draft, telemetry, router and observability checks passed. The complete server suite passed 560 tests, the complete UI-policy suite passed 571 tests, and the production build completed. Post-adoption live-rate evidence is recorded separately during release verification; offline checks and live adoption remain separate facts.
