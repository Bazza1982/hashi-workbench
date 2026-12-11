# Workbench Shared Demo Mode

> **Current status (2026-09-21):** the Workbench Demo frontend is integrated in `main`.
> Its listener remains opt-in and loopback-only by default; real model integration and public
> deployment are not verified. The branch note immediately below is historical provenance.

Branch: `feature/demo-mode-20260920` · Workbench baseline: `8bd45f215e6854297081a371d7a64e81544ebdf6`.

**Workbench-side implementation and its matching HASHI Shared Demo v2 connector are present in
separate local test branches. Real model integration and public deployment are not verified.**
Neither main branch, a personal instance, nor Cloudflare configuration is changed.

Start with [LOCAL_TESTING.md](LOCAL_TESTING.md), then [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md).
The original [implementation plan](IMPLEMENTATION_PLAN.md) and [testing plan](TESTING_PLAN.md) remain
the design baseline; their initial docs-only statements describe the earlier planning commit.

Site wording and branding are supplied by the lightweight [Demo Site Profile](PROFILE.md). The built-in
`hashi-demo` Profile preserves the current HASHI Demo copy; other sites can replace it without changing
the Demo protocol, normal Workbench, or HASHI runtime.

## Implemented surface

Dedicated `demo.html` / `src/demo-main.jsx` / `server/demo/index.js`; an isolated Simple layout using
the canonical Workbench `bright`, `dark`, and `cli` theme tokens;
anonymous Cookie transport; strict Demo-only routing and response projections; text/image/file conversations,
new/switch Session, explicit retries and cancellation, bounded long-poll, expiry cleanup of browser
state, safe message display, four-language copy plus the existing frozen-locale English fallback.

The public wrapper reuses `CodeBlock`, conversation scroll policy and the existing Markdown library,
plus the canonical Simple composer CSS, icons, attachment menu and adaptive textarea hook—not the
effectful AgentPanel/controller. Normal Simple/Chat/Canvas/Minato/Electron, their storage,
bootstrap, service worker and Remote-HMAC paths remain unchanged. There is no new model runtime,
Workbench identity database, durable chat archive or task scheduler.
Selected files remain memory-only in the browser; the dedicated server proxies only the bounded
Shared Demo v2 attachment routes, while HASHI owns bytes, Session binding, model routing and cleanup.

## Contract and narrow transport exception

HASHI's matching `docs/demo-mode/CONTRACT.md` is the authority.
`contracts/demo_protocol.lock.json` records HASHI commit
`fb9e6979ea65320845765c68e2ff87364b9d6a8a` and the absence
of a released upstream machine schema. [WIRE_PROFILE.md](WIRE_PROFILE.md) explicitly records the
consumer DTO assumptions that must be confirmed by the HASHI implementer.

Normal Workbench still uses Remote shared-token HMAC. The approved **demo-only** deployment instead
uses a fixed same-VM loopback HASHI Demo Connector, a dedicated service token, and HASHI-owned anonymous
leases. It never reads normal credentials or falls back to normal routes. This is not a new normal
Workbench role, pairing or account system. Root AGENTS.md records this narrow exception.

## Quick local UI test

```powershell
npm ci
npm run test:demo
npm run build:demo
npm run demo:fixture
```

Open `http://127.0.0.1:4182/`. The fixture is synthetic and loopback-only. **Never expose it publicly.**
For real use configure `.env.demo` and `npm run start:demo` against a compatible HASHI Demo backend.

## Resource boundary

The earlier 16/32/64GB worker/concurrency profiles (12/8, 32/24, 64/48) and 200 lease slots remain
unmeasured deployment starting points. Workbench neither creates extra Agents from a memory label
nor implements HASHI's quota/worker policy. Offline HTTP/fixture results prove no real capacity.
