# Workbench Demo — local handover

> **Current status (2026-09-21):** the Workbench Demo source is integrated in `main`.
> The fixture remains a separate, loopback-only UI test; the historical branch note immediately
> below does not describe the current merge state.

Branch: `feature/demo-mode-20260920`. Workbench and HASHI changes remain on separate local Demo
test branches; neither main branch is changed. The dedicated server is not a fake chat model: real
operation needs the matching HASHI Demo Connector. A **separate, explicit local test fixture** allows UI testing now.

## 1. Pull without touching your normal checkout

In a terminal in your existing Workbench repository:

```powershell
git fetch origin
git worktree add -b local/demo-test-20260920 ../workbench-demo-test origin/feature/demo-mode-20260920
cd ../workbench-demo-test
npm ci
npm run test:demo
npm run build:demo
```

If the worktree/local branch already exists, use it and inspect `git status` before updating;
do not reset, clean, overwrite `.env`, or replace your normal instance. Node 22 is required by the
repository. No normal tokens, connection discovery, HASHI process or local model are needed for
`test:demo` and `build:demo`.

## 2. Test the frontend before HASHI Demo is implemented

```powershell
npm run demo:fixture
```

Open `http://127.0.0.1:4182/` in Chrome or Edge. This launches the production Demo server and a
synthetic loopback HTTP responder with random temporary credentials. Replies are explicitly
labelled **Test fixture reply**; the assistant is labelled **test fixture**. This proves frontend/HTTP
behavior, not HASHI execution, tenant sandboxing or capacity. Never connect this command to a
Tunnel or expose it publicly. Ctrl+C stops only these test processes. Port 4182 must be free;
`DEMO_TEST_PORT` can override it.

For automatic Chromium checks:

```powershell
npx playwright install chromium
npm run test:e2e:demo
```

Stop the manual fixture first. Playwright has `reuseExistingServer:false`, so it refuses to borrow
an unknown listener. Tests use independent browser contexts, no real model keys and synthetic data.

Try desktop/mobile widths, the Workbench-aligned `bright`, `dark`, and `cli` themes, all language choices, separate conversations,
IME input, stop, end/restart, refresh recovery, and scrolling upward during updates. Only language
and theme may enter localStorage; messages/drafts/IDs/CSRF remain in memory. The server owns the
single HttpOnly Cookie. Also test `+` selection, paste/drop, image preview, attachment-only send,
size/count errors and removal. Files/object URLs remain in memory until sent or cleared. There is no
normal service worker, telemetry, microphone, command, model selector, Agent switch or escape to the full Workbench UI.

## 3. Connect to the matching HASHI Demo

Use the separately checked-out HASHI Demo branch, confirm [WIRE_PROFILE.md](WIRE_PROFILE.md) against
its actual contract tests, and keep `contracts/demo_protocol.lock.json` pinned to the verified
backend commit. Do not turn fixture success into a live-integration claim.

Copy `.env.demo.example` to `.env.demo`, then configure the actual loopback backend, dedicated
HASHI-issued Demo service token, public origin, and unused listener port. The example token is
intentionally rejected. `npm run start:demo` reads only `.env.demo`; it does not read the normal
`.env`, secrets.json or saved connections.

```powershell
npm run build:demo
npm run start:demo
```

Backend must serve compatible `/api/demo/config`; normal `/api/v1`/Remote service is not a fallback.
Without a compatible Demo backend, the page displays unavailable. `GET /healthz` is listener liveness;
`GET /readyz` also validates backend capabilities.

For localhost-only Chrome/Edge development set the public origin to the exact loopback HTTP origin.
For iPhone/Safari and any network/public deployment, use a dedicated HTTPS origin. Do **not** remove
Secure or rename the Cookie to work around browser restrictions. Do not reuse the normal Workbench
origin, because it may already have a controlling service worker.

## 4. Public deployment is a separate acceptance step

- One isolated VM; Tunnel/reverse proxy maps only the Workbench Demo listener, never raw HASHI.
- Preserve the exact configured public Host header; for Cloudflare set `httpHostHeader` accordingly
  if needed. Browser writes require exact Origin, JSON and client header; existing leases also need CSRF.
- This server does not trust CF-Connecting-IP/X-Forwarded-* to identify visitors. Identity is the HASHI
  lease Cookie, never IP. Edge per-IP abuse controls can be added without changing ownership.
- Global edge ingress is bounded, and each visitor is limited to three concurrent event reads.
  Durable visitor quotas, budgets, expiry and worker admission are HASHI's responsibility.
- All API/error responses are no-store; CDN rules must preserve this. Never cache bootstrap/me.
- Test the real two-browser ownership chain, 24-hour/idle expiry, cancellation, retries and private-log
  handling before exposure. Measure resources and latency separately. No 200-user capacity claim yet.
- Normal Workbench/Hub/Remote/Cloudflare configurations are not changed by these commands.

## 5. Regression and rollback

```powershell
npm run test:ui-policy
npm run test:server
npm run build
```

Normal scripts and application entrypoints are preserved; no dependency versions changed.
To roll back the demo, stop its dedicated listener and remove only its public route. Revoke leases
through HASHI before deleting its data; a frontend shutdown alone does not purge backend storage.
Do not reset your normal Workbench profile or stop daily HASHI agents.

## Reference checks

Cookie behavior: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie
Safari localhost caveat: https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Cookies
Isolated test server: https://playwright.dev/docs/test-webserver
