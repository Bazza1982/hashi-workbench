# Workbench Remote visibility and recovery — implementation plan

Date: 2026-11-19 (Australia/Sydney). Status: **planning-only handover**, no runtime code changes.
Repository: `Bazza1982/hashi-workbench-v2`.
Branch: `feat/remote-lan-workbench-20261119`, based on `main` at `58f11ffc837bbfd4783a50de966208c6bfb6066a`.
HASHI dependency branch: `Bazza1982/HASHI` / `feat/remote-lan-observability-20261119`.
Authoritative HASHI contract and performance plan: https://github.com/Bazza1982/HASHI/blob/feat/remote-lan-observability-20261119/docs/implementation/REMOTE_LAN_OBSERVABILITY_2026-11-19.md

## 0. Outcome and strongest performance boundary

Improve the Backend Selector and Remote detail panel so known instances cannot quietly vanish and users can diagnose: local Remote, TCP route, mDNS, authentication, identity and Workbench gateway **as separate observations**. Show last successfully verified time, last known address, failed layer and an actionable *local* firewall repair/copy command. A failed optional diagnostic must NEVER disable an otherwise working connection.

**Do not add any periodic polling, UI intervals, fetch-on-render, duplicate discovery task, browser-side probes, TCP port scanning, or repeated log writes.** The last Remote/Telegram/Workbench decoupling and idle-power work are protected. No extra startup wait, foreground stall, Core call, full app-wide refresh or persistent heartbeat writes.

This is a focused Workbench server/UI contract change, not a rewrite of discovery, connection registry or HASHI Core. No production, main, automatic merges, paid CI runs or deployment.

## 1. Current code baseline — do not “fix” what already works

Before coding inspect:
- `server/hashi_auto_discovery.js`: existing `HashiAutoDiscovery` has one guarded `inFlight` refresh, a default 60,000ms auto-discovery interval (existing `boundedInterval`); `CONFIGURED_SCAN_INTERVAL_MS=300000`, `PEER_SCAN_INTERVAL_MS=300000`, route failure handling and status-by-route; **currently calls `reconcileDiscovered(...,{pruneMissing:false})`**. This already preserves saved connections missing in discovery. Never change this to pruning.
- `server/hashi_connections.js`: durable connection registry with `id`, `display_name`, `remote_url`, `enabled` and active selection; one logical instance ID per saved connection; explicit user edit/remove is different from discovery.
- `server/hashi_remote_discovery.js` and `server/hashi_mdns_discovery.js`: authenticated candidate probes, mDNS interface listener, route precedence, failure backoff; avoid a duplicate transport.
- `server/index.js`: existing connection API exposes per-route transient `discovery_status`.
- `src/features/workbench-shell/hashiConnectionPresentation.js`: already distinguishes ready, timeout, authentication_failed, retrying, identity_mismatch, network_error, workbench_online, gateway errors.
- `docs/ARCHITECTURE.md`, `docs/implementation/hashi-connection-refresh-reconciliation-2026-09-18.md`: history may describe earlier pruning; **current code is source of truth**, correct stale docs only when modifying associated behavior.
- Existing test suites: `server/hashi_auto_discovery.test.js`, `server/hashi_connections.test.js`, `src/features/workbench-shell/HashiConnectionTransition.test.js`, `src/features/workbench-shell/authenticationPresentation.test.js` and response-power/browser-cache tests.

Workbench holds the shared HMAC token only on the Node server; browser never sees it. Existing HASHI Remote HMAC and expected instance ID remain mandatory. Workbench is a thin client/proxy; it must not directly write HASHI `agents.json` or invent new pairing, role/scope or token systems.

## 2. State semantics and UX

Separate:
- **Local Remote ready**: authoritative from a reachable HASHI Remote /health; does not prove another machine can connect.
- **LAN readiness**: cached HASHI `lan_readiness` (v1 additive field), including firewall policy evidence, listener, mDNS advertising/browsing, external reachability unknown.
- **Directed route**: Workbench -> Remote TCP/TLS/HMAC/expected instance-ID, observed by the already-existing Workbench probe; capture observation timestamp and timeout with source.
- **Workbench gateway**: Remote is authenticated but local gateway/API may be unavailable/slow; keep the backend card, do not reinterpret gateway timeout as host offline.

The UI must distinguish:
1. Green only when the *named scope* has real success evidence, e.g. “Remote local ready” vs “Workbench connected”.
2. Amber for locally healthy but `lan_reachability_unverified` or mDNS visibility unknown. Unknown is not a failure and not end-to-end green.
3. Red/offline for last verified instance with failed directed TCP; show last seen + host/port + failure tier + “Possible firewall, router isolation, sleep or route issue”; never assert firewall cause from timeout alone.
4. Lock/authentication-rejected (TCP reachable, HMAC failed) and identity mismatch as separate from firewall errors. Do not remove the known card.
5. Gateway unavailable/slow while Remote route is authenticated; preserve other functions that still work and continue normal retry owner.
6. Historic/manual offline connection remains visible with existing `pruneMissing:false`; discovery never silently deletes it or changes active user selection.

Use a modest detail panel (not default wall of alerts): Remote process, listener, firewall effective policy & confidence, mDNS advertise/browse/external visibility, directed TCP, HMAC, identity, gateway, last verified, sample source and time. Render `not tested` for any stage not reached. Show a clear “last observation is stale” indication; do not carry yesterday's green as live proof.

Reason codes are sourced from HASHI master plan; Workbench owns only its *own* observed errors. Preserve legacy `discovery_status`, accept missing `lan_readiness` from older HASHI (display unknown/not provided), support unknown future reason codes and schema version, and keep values redacted. Avoid changing public /health fields or gateway request contracts unnecessarily.

## 3. Saved connection, trusted peer and manual address behavior

- **No new peer database** just to support UI. Existing Workbench saved connection registry already preserves absent instances and existing HASHI Remote peer registry owns trusted observations. Merge only minimal status projection and perhaps bounded last-known evidence.
- A never-authenticated mDNS candidate remains temporary; it must not become a trusted/selectable remote.
- A previously authenticated or user-manually saved connection persists through mDNS absence, TCP failure, credential rejection, gateway timeout, Workbench restart and another peer remaining live. Explicit user delete is the only ordinary deletion.
- Identity is canonical instance-ID, not mutable IP. DHCP changes, multiple NICs and Tailscale route changes must not duplicate a known instance or silently bind its identity to a different host. Verify fresh HMAC and exact instance-ID before adopting a candidate.
- If saved trusted last-success time is already supplied by HASHI, reuse it. If cross-restart last-observation evidence is genuinely unavailable when all HASHI instances are offline, propose a tiny bounded non-secret local snapshot, written **only on meaningful transition**; do not rewrite connection JSON every probe/heartbeat. Prefer existing state owner over new storage.
- “Add by IP/hostname” is user-initiated, validates host/port and chosen scheme, uses existing registry/create and existing Node HMAC probe. If host is unreachable, allow a clearly unverified saved candidate without falsely marking it authenticated or routing privileged actions to it. No subnet scan, no whole-LAN enumeration, no arbitrary URL proxy and no weakening of expected instance identity.
- Previous valid selected backend stays selected unless the user changes it; temporary stale or inactive status does not automatically hijack selection.

## 4. Buttons and privilege boundary

Provide:
- **Recheck now**: one explicit bounded single-flight probe using existing `HashiAutoDiscovery.refresh` / current route-probe owner, not a new timer; coalesce rapid repeat clicks, respect existing circuit/backoff (manual override only narrowly and with evidence).
- **Add by IP / hostname**: path above.
- **Copy targeted repair command**: generated/validated by HASHI doctor contract for the actual local Windows instance/port, with UAC explanation; never copy a hard-coded Python path or wrong port.
- **Repair firewall**: only when a trusted *local* Windows helper can perform an explicitly confirmed, narrowly owned operation and present UAC on that local machine. An unreachable remote target cannot magically show a remote UAC prompt; show on-target instructions instead. Do not add an arbitrary privileged shell API, second auth tier or always-running admin process.

Notifications: on *semantic state transition only*, deduplicated per instance/route/failure tier. Repeated identical probes, page renders, stale timestamps, TTL refresh and unchanged diagnostics produce zero new toasts and zero extra INFO writes. Ensure user can see persistent current state without continuous notifications.

## 5. Non-negotiable performance and lifecycle rules

- **No new setInterval, setTimeout recurrence, polling worker, background Electron timer, useEffect loop, global heartbeat or new network service**. Reuse current discovery event, existing once-per-interval refresh and Workbench API response projection. Do not reduce default 60s discovery interval or 300s known/configured peer candidate scans. Do not increase the number of routes attempted in an existing scan.
- Existing `inFlight` coalescing, failed route backoff, first usable route precedence and current 30–120s gateway timeout contracts remain. Do not probe all known addresses in parallel on every status request.
- Backend selector and status page **must not** initiate network probe, PowerShell, HASHI lifecycle, file read/parse, background refresh or UAC merely because it is mounted, focused or rendered. Display cached status; explicit user action can request one bounded test.
- Do not poll Remote `/health` more often than current existing discovery passes. No duplicate `/peers?refresh=1` to generate monitoring updates.
- Never block UI rendering, chat send, stream events, existing connection selection or local startup waiting for firewall doctor, mDNS, gateway or offline peer. Preserve abort/deadline handling.
- No repeated durable log or storage writes for identical status. Keep source and timestamp in existing cached status, not a raw-error dump. No token in browser or logs.
- No change to Core, Telegram, remote rescue/reboot, translation, voice, agent scheduling, HERV3 providers or production settings.
- Use existing Workbench response-power and cache/browser regression tests, and HASHI master-plan 30-minute idle soak as cross-project guardrails.

## 6. Implementation phases, coordinated with HASHI agent

W0. Verify current files, branch/HEAD and baseline tests/counters. Identify where the UI currently omits a saved offline card vs merely fails to show status. Do **not** assume pruning is still broken; prove any deletion with a failing test.
W1. Pin an additive shared JSON fixture for `lan_readiness.schema_version:1` and common reason codes. Older HASHI without it must work unchanged and show unverified. If fixture/field ownership changes, coordinate with HASHI before coding.
W2. Extend existing Node status projection `discovery_status` / gateway view with cached field(s), source and age. Reuse incoming observations, no I/O in response hot path. Keep selection state stable and secrets server-side.
W3. Implement compact selector severity + detailed diagnostics, translations and accessible text/icon semantics, but avoid cosmetic redesign of chat or other pages.
W4. Implement user-initiated Recheck and manual IP/hostname route as small extensions to existing APIs; firewall repair button only if a genuinely safe *local* HASHI repair mechanism is already available, else use “Copy command” with explicit on-target instructions. No remote UAC fantasy or extra auth gates.
W5. Add deterministic unit/contract/browser tests, compatibility tests and real two-machine smoke on available Windows hosts. Run the performance comparison below; do not claim live Windows proof if not run.
W6. Open a Draft PR referencing HASHI branch/PR with exact SHAs, tests, before/after measurements and any incomplete acceptance. No merge/deploy.

## 7. Acceptance matrix

**Always test these regressions before calling the work complete:**
- Existing saved connections: one online + one offline; all peers offline; cold restart; mDNS disabled/blocked; credentials temporarily invalid; peer reappears on new IP; manual correction while discovery in flight; active route persists; no hidden/removed card.
- Correct distinctions: Remote local ready but LAN unknown; firewall rule absent; actual TCP timeout/refused; TLS/HMAC rejection; identity mismatch; Workbench gateway unavailable after authenticated Remote health; slow gateway first observation; unknown status from older HASHI.
- Two directions A -> B and B -> A with asymmetric firewall failure; tested from correct host and timestamped. “Firewall blocked” must not be inferred from TCP timeout alone.
- Manual IP add: valid IPv4/IPv6/hostname/port, unreachable candidate pending (not trusted), duplicate instance-ID, IP reassigned to a different identity, user remove and re-add.
- Multiple HASHI instances on one Windows host: independently selectable and separately diagnosed; shared UDP 5353 host rule not misattributed.
- Public profile, declined UAC and remote unreachable: clear instructions, no elevation-on-page-load, no accidental private/public global rule changes.
- Notification dedup on repeated identical observations, page reopen, network flicker, recovery; no log floods.
- Chat/streaming, backend selection, mobile/small screen, Workbench reload, gateway route auth, response-power, browser-cache and restart recovery regressions.

## 8. Quantified power/latency sign-off

Collect same-machine same-topology before vs after, with 30 minutes idle and controlled offline/recovery; document exact commands, platform, warm/cold runs, sample times, and baseline/current commit IDs.

Evidence required:
- Workbench Node process CPU time / idle wake-ups and HTTP/gateway requests per minute; no increase in timer count or regular probe frequency. Existing 60s auto-discovery and 300s peer candidate cadence are hard default bounds.
- HASHI remote control/discovery/liveness counters remain aligned with `docs/repairs/REMOTE_TELEGRAM_DECOUPLING_2026-11-16.md`. No new periodic scheduler on either side.
- Browser visible/hidden response-power checks and background traffic, no new fetch-on-render or always-active setInterval; no new background wake source for iPhone users.
- Existing chat response p50/p95, backend-selector interaction p95, cold start and /reboot max compared on same hardware; no material regressions or new synchronous stalls.
- In idle steady state, unchanged status causes **zero new persistent writes/INFO logs** and no repeated host firewall scan, PowerShell invocation, or peer liveness refresh from the UI.
- Manual Recheck may cause a single bounded probe as requested; report it in a separate user-action phase, not hidden in the idle baseline.

If evidence unavailable, state “not verified” and keep Draft. There is **no** acceptable justification that “more polling is necessary for better visibility”; cache and event/owner reuse are required.

## 9. Execution, stop conditions, PR and rollback

- Work exclusively in `feat/remote-lan-workbench-20261119`, retain dirty local modifications, verify latest branch and exact SHA before each edit. Do not rebase/merge main blindly.
- Write a short pre-code change map (files / event or timer ownership / schema / tests). Expected number of new periodic tasks: **zero**. Stop and ask Barry if a new loop, new auth/pairing tier, elevated daemon, Core edit, a broad network exception or startup blocking becomes necessary.
- Test locally and report skipped Windows/two-host acceptance candidly. Do not run or re-run paid GitHub Actions without Barry's explicit approval.
- Submit a Draft PR only after local test evidence, with cross-repository dependency and precise SHA, acceptance checklist, baseline-vs-after counters and rollback. Keep both PRs unmerged and production untouched pending review.
- Rollback consists of removing optional UI projection/buttons and leaving existing registry routes and old HASHI compatibility intact; do not delete manually saved peer entries as “cleanup”.

**Success is a diagnostic panel that tells the truth at essentially the same idle power, background work and responsiveness as before.**
## Cross-device status in the Remote diagnostics panel

The existing desktop diagnostics entry and mobile Settings panel display
authenticated phase 2-A observations for saved, monitored peers. Workbench
reads the local Remote's signed `GET /exchange/connectivity/status` through a
configured loopback connection. It uses the existing system refresh cadence
while the panel is visible. The read neither runs the deep diagnostic nor
requests remediation.

A direct connection requires verified evidence in both directions. Workbench
shows an Exchange relay only when the upstream peer route projection explicitly
reports a healthy relay. A version 1 route of `none` or a degraded active route
appears as disconnected or degraded, even if prior direct probes succeeded.
A relay awaiting a stable direct route shows the switch-back stage. A one-way
fault shows the failed direction and names
a device only when Remote supplies that attribution. Recovery labels reflect
Remote's own stages and its recheck result. Older or unavailable coordinators
leave the existing diagnostics view in place.
