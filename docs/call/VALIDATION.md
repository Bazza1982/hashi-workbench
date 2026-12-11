# /call validation record — 2026-10-03

Scope: feature-call client implementation, no main merge and no live deployment.

## Executed

GitHub Actions run `37094137377`, Node `22.23.3`:

- Exact patch SHA-256 verified before applying source.
- `npm ci` completed without lockfile changes.
- `node --test src/features/call/call.test.js src/features/call/callReact.test.js src/features/live-call/liveCallPolicy.test.js src/features/live-call/liveCallApi.test.js server/request_privacy_policy.test.js`: **44 passed, 0 failed, 0 skipped**.
- Tests include the actual React component rendered in jsdom, production WAV
  encoding, controller lifetime, one-shot pinned frames, strict proxy fields,
  connection pinning, four locale sets, body-log privacy and existing phone checks.
- `npm run build` passed, including Kasumi TypeScript/Vite and Workbench Vite.
- `git diff --check 7d94b514e6595fb47eae871dbe9c0cf4b9ca2a1a` passed.
- Paired HASHI remote checks passed 84 Python tests plus new-code Ruff and the
  protected-Core boundary check. See its validation record for exact scope.

## Warnings and limits

`npm ci` reported **one high-severity dependency advisory**. Package manifests and
lockfiles were not changed by this feature. The build also printed large-chunk
and mixed static/dynamic-import warnings. These are not a clean security audit;
review their significance before public rollout, without a forced broad upgrade.

No real microphone/camera, Windows installation, live full Remote/provider flow,
paid API, mobile browser acceptance or full repository test suite was exercised.
A jsdom render is not a visual browser/device acceptance test. Model quality,
network latency, costs and existing running Function adoption remain unverified.
Native Gemini, streaming ASR, voice audition UI and continuous video are not
implemented. See IMPLEMENTATION.md for the exact delivered scope.

Temporary source/publishing helpers and patch chunks are removed from the final
branch tree. Only the read-only `call-checks.yml` remains for future focused CI.
