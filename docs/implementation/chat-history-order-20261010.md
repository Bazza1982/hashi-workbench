# Workbench delayed failure history order

Date: 2026-10-10
Owner: Frontend Connector / Workbench
Layer: frontend history projection and presentation
Core change: none

## Observation

A historical provider failure appeared below newer chat messages after Workbench
loaded the current conversation. The canonical transcript itself remained in
chronological order.

## Cause

The earlier history repair ordered canonical transcript deltas and delayed
durable final answers. A durable Frontend Connector error follows a separate
feed path, so it was appended after the current transcript. A later snapshot
refresh could also reuse that local tail position.

The previous repair was still present and active. The failure was an uncovered
adjacent event type rather than a rollback.

## Decision

Treat a non-transient durable `frontend-feed:error` record as historical in the
same way as a delayed durable final answer:

- merge it by its original event time;
- preserve the resulting position when a canonical snapshot refreshes;
- keep transient activity and ordinary local UI messages on their existing
  paths.

## Focused validation

A regression test first reproduced the incorrect `5, 15, 10` minute order.
After the change, focused history and presentation checks pass, including
snapshot refresh. The full selected set passes 75 checks and the production
build succeeds.

A read-only replay of the reported conversation data places the historical
failure between its actual neighbouring messages while the current final
message remains last.

## Adoption

The public service's previous main bundle was byte-identical to a clean build
of the parent source apart from build identity and hashed lazy-chunk names.
This established the deployment baseline before replacement.

The clean fixed build was published with the HTML entry replaced last. A live
HTTP fetch returned the new main asset with the same SHA-256 as the qualified
artifact. The Workbench service process remained running; already-open pages
must reload to adopt the new JavaScript.
