# Workbench Remote visibility — pre-code change map

Date: 2026-11-19 (Australia/Sydney). Branch: `feat/remote-lan-workbench-20261119`.
Companion: `Bazza1982/HASHI` / `feat/remote-lan-observability-20261119` (lan_readiness v1).

## Files planned

Modified:
- `server/hashi_remote_discovery.js` — `sanitizeLanReadiness` (bounded, deduplicated
  projection of the optional `lan_readiness` v1 object); `statusForCandidate` carries
  `lan_readiness` captured **only from the `/health` response already fetched** by the
  existing probe flow. No new request is introduced anywhere.
- `server/hashi_auto_discovery.js` — `statusSignature` includes a compact
  lan-readiness signature so unchanged diagnostics emit zero state-change events;
  bounded `lanReadinessByRoute` cache + `captureLanReadiness`; `manualRecheck()` reuses
  the existing single-flight `refresh` owner. `pruneMissing:false` untouched.
- `server/index.js` — `POST /api/hashi/discovery/recheck` (explicit bounded single-flight);
  `POST /api/hashi/connections/:connectionId/diagnostics` (local Windows Remotes run the
  real doctor once via the new module; remote targets receive copy-command guidance only;
  repair=false default, repair=true runs `doctor -Repair` which presents UAC on that
  machine). No timer, no fetch-on-render.
- `src/features/workbench-shell/hashiConnectionPresentation.js` — pure
  `remoteDiagnosticsView(connection, diagnostics, ui)`: per-scope rows (process, listener,
  firewall, mDNS, external reachability, directed route, gateway), severity, staleness.
- `src/features/workbench-shell/WorkbenchHeader.jsx` — mounts the compact diagnostics
  toggle/panel for the active connection (desktop only).
- `src/features/workbench-shell/workbenchText.js` — new `remoteDiagnostics*` keys in the
  `en` block only (all locales inherit via the existing en fallback).

New:
- `server/hashi_lan_diagnostics.js` — `isLocalRemoteUrl`, `resolveRemoteCtlPath`,
  `buildDoctorArgv`, `buildCopyCommand`, bounded `runRemoteDoctor` (execFile + timeout,
  parse one JSON document), `diagnosticsGuidance`.
- `src/features/workbench-shell/HashiRemoteDiagnostics.jsx` — detail panel; renders cached
  state only; diagnostics fetched once on open; recheck/repair are explicit bounded
  single-flight actions; repair asks for confirmation before UAC.
- `src/features/workbench-shell/remote-diagnostics.css`.
- Tests: `server/hashi_lan_diagnostics.test.js`,
  `server/hashi_remote_lan_readiness.test.js`,
  `src/features/workbench-shell/HashiRemoteDiagnostics.test.js`, plus two new
  `hashi_auto_discovery.test.js` cases (dedup, manual recheck coalescing).

## Event/timer ownership

New periodic tasks: **zero**. The existing 60 s auto-discovery interval and 300 s peer/
configured cadences are unchanged; the panel adds no interval/timeout recurrence, no
fetch-on-mount-for-status, no browser probes. Manual actions are single bounded requests
coalesced by the existing `inFlight` guard.

## Schema

`lan_readiness.schema_version:1` passthrough pinned in the HASHI branch; older Remotes
omit it (UI shows not-provided), unknown codes/schemas pass through verbatim, strings are
bounded, no token material is ever stored or logged.

## Risks

- Running the doctor from Workbench requires `HASHI_WORKBENCH_HASHI_CTL_PATH` or
  `HASHI_ROOT` env to locate the local controller; otherwise the UI falls back to
  copy-command guidance (honest, still actionable).
- Repair path opens UAC on the user's desktop — only after explicit confirmation.
- Two-machine acceptance is not available on this host and remains manual.
