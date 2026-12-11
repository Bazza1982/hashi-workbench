# HASHI connection refresh reconciliation — 2026-09-18

## Approval

The current user requested that Workbench shared-token authentication adopt
the same refreshed discovery/handshake behavior as HASHI Remote. Scope is the
`main` working tree of HASHI Workbench V2 and its Windows service on port 5176.
No HASHI Core migration was authorized or required.

## Implementation

- Every automatic discovery cycle reauthenticates saved and advertised routes
  with shared-token HMAC and exact instance identity matching.
- The authenticated Remote directory is requested with `refresh=1`.
- A working saved route remains preferred; a failed saved route is replaced by
  a newly authenticated route for the same instance ID.
- Once at least one instance reauthenticates, absent entries are removed while
  the active instance is preserved when still live. A wholly empty scan keeps
  bootstrap routes so a trust-domain outage cannot erase recovery state.

## Verification

- Focused red state: 4 failures reproduced the missing reconcile behavior.
- Focused green state: 20 passed, 0 failed, 0 skipped, including a real
  loopback server scenario that adds an instance, changes its address, and
  removes an offline entry without restarting the test Workbench.
- Running Windows service adopted the change. After two automatic refresh
  cycles, only HASHI1, HASHI2, HASHI3, and HASHI4 remained; all four HMAC probes
  were authenticated and online, HASHI4 remained selected, and its Agent
  catalogue returned 20 Agents.
- HASHI protected-Core check passed; no protected HASHI source was changed.
- A broader Workbench server run was attempted but did not qualify as green:
  five unrelated workflow-run tests timed out. The focused connection and HMAC
  component suites passed.

## 2026-09-19 mDNS bootstrap completion

Workbench now directly browses HASHI Remote's `_hashi._tcp.local` DNS-SD
service on each local IPv4 interface. Broadcast instance IDs, addresses and
ports are untrusted route hints only; the existing shared-token HMAC status
probe and exact identity match remain mandatory before reconciliation.

This removes the fixed-instance bootstrap dependency: a newly advertised
HASHI5, HASHI6, HASHI7, or another valid instance ID can be discovered without
adding a Workbench port or path. Endpoint files, saved routes and compatibility
ports remain recovery fallbacks rather than the primary live-discovery source.

## 2026-09-27 discovery timeout and status audit

### Approval

The current user approved aligning Workbench discovery waits with the ordinary
gateway request timeout, fixing the missing before/after and failure-reason
audit data, and presenting Remote-online, gateway-handshake, and temporary
timeout as separate states. Scope remains the Workbench V2 Functions layer;
HASHI Core and HASHI instance processes are out of scope.

### Implementation

- Discovery waits at least the configured ordinary gateway timeout (30 seconds
  by default), bounded to 120 seconds.
- Authenticated Remote health keeps a discovered connection enabled when only
  the Workbench gateway request times out; gateway-unavailable and
  authentication/identity failures remain distinguishable.
- The API exposes per-route discovery status for presentation without storing
  volatile probe state in `connections.json`.
- Automatic probe and reconciliation audit events record trigger, previous and
  current status/enablement, HTTP status, timeout, latency, and reason code.
  Manual connection API changes have a separate audit event.
- mDNS listening remains enabled by default; the explicit
  `HASHI_WORKBENCH_MDNS_DISCOVERY=0` switch allows isolated test environments to
  avoid consuming broadcasts from unrelated live HASHI instances.

### Verification

- Focused discovery, connection, route end-to-end, mDNS, UI presentation, and
  design-system checks passed: 78 tests, 0 failed.
- The complete `test:ui-policy` suite passed: 602 tests, 0 failed.
- `node --check` passed for the changed server modules; `git diff --check` and
  HASHI protected-Core verification passed.
- Live Workbench adoption was not performed. HASHI instances were not restarted.

## 2026-09-27 backend selector labels and status

### Approval

The current user requested that the backend selector show the instance name
from the Remote identity without environment/test annotations, and keep normal
ready status out of every option. Scope is the Workbench Frontend Connector;
HASHI code, configuration and runtime are out of scope.

### Implementation

- Selector labels derive from the canonical connection instance ID rather
  than the descriptive `display_name`, avoiding a hardcoded instance list and
  labels such as `(WSL)`, `(Windows)`, or `Test`.
- A ready gateway adds no option text. Timeout, authentication, unavailable,
  and other attention states remain visible.

### Verification

- Focused regression was red before the fix: ready status rendered
  `Instance online · Workbench ready` instead of an empty label.
- Focused UI test: 3 passed, 0 failed. `npm run build` passed; Vite reported
  existing chunk-size and mixed static/dynamic import warnings.
- Live UI adoption was not performed; the open Workbench window has not been
  refreshed. No HASHI instance was changed or restarted.

## 2026-10-31 correction of selected-route retention

### User direction and Agent FYI

The user rejected the temporary-outage exception that pinned the selected
instance. Restore ordinary authenticated discovery and connection selection;
wait for a recovered instance to authenticate before choosing it again.
This correction is scoped to non-production Workbench. The independent
Telegram credential controls and command-permission fixes remain in place.

Do not change connection reconciliation to compensate for a runtime outage.
Repair runtime availability under its own owner, then use the existing
discovery, probe and selection flow.

### Implementation

- Remove the selected-instance exception from missing-route pruning. The
  connection owner now uses exactly its pre-exception implementation.
- Preserve the existing empty-scan bootstrap recovery and live-selection rules.
- Rediscovering a recovered instance makes it available without overriding
  another current selection; explicit selection persists through reload.
- Keep the original backend-specific request, queue and response fences.

### Verification

- The focused persistence/recovery regression failed with the pinned-route
  implementation and passed after restoring the original pruning behavior.
- Connection registry, authenticated discovery, route end-to-end, recovery
  observation, browser transition/queue isolation, Telegram settings and
  command-error suites passed: 132 tests, no failures or skips.
- Non-production build adoption and actual authenticated selection are separate
  operational facts recorded on the owning shared task.
