> Superseded on 2026-11-09 by docs/TESTING_POLICY.md and .github/CI_POLICY.md.
> The historical always-full PR/main rule below is not the current execution policy.

# Workbench main regression protection (2026-10-27)

## Purpose and boundaries

Protect the private `main` branch from reintroducing known Workbench failures:
- slow or blocked foreground conversation/typing because background work monopolizes requests;
- excess polling, hidden-page timers, offline busy retries and unnecessary CPU/battery wake-ups;
- draft loss, stale acknowledgement overwrite, wrong connection/agent scope, send/clear races, offline/reconnect and cross-device revision conflicts;
- Windows desktop and build regressions.

This change adds *tests and CI*, not production application behavior. HASHI remains the sole runtime/Session/Run authority. Never commit runtime credentials, recordings, or user data.

## Always-on GitHub Actions

`.github/workflows/main-regression-gate.yml` triggers on **every PR targeting main** (and main pushes), with no `paths` or branch-name skip. It supplies distinct check names:

| Required check | What it prevents |
| --- | --- |
| `workbench-core-build` | Full server tests, full UI policy/pretest suite and production build |
| `workbench-response-power` | Hidden/in-flight polling, retry backoff, refresh request budget, foreground priority, idle Call and asynchronous logging |
| `workbench-draft-consistency` | Canonical draft contract, durable state, revisions, stale results, send/clear, conflicts, reload/React and device/connection scope |
| `workbench-windows-smoke` | Windows-specific Node/desktop contract, draft/refresh behavior and production build |

`tests/regression/polling_energy_guards.test.mjs` adds deterministic lifecycle-storm and offline-failure tests. Existing sophisticated draft tests are explicitly re-used instead of reimplementing a second draft synchronization model.

These checks guard known *mechanisms* of battery drain and responsiveness loss, but cannot prove physical iPhone battery use or real-network latency. Maintain separate real-device acceptance for Safari/iPhone and real HASHI cross-device operation. Establish reproducible, measured performance baselines before enforcing wall-clock thresholds in shared cloud runners.

## Activation checklist for repository administrator

1. Open a Draft PR from `feature/main-regression-protection-20261027` into `main`. Verify **all four** check names appear and pass repeatedly. Investigate any failures rather than weakening the checks to green.
2. Merge the CI-only PR after verification. Run the new workflow once on `main`.
3. Open **Settings → Rules → Rulesets → New branch ruleset**. Target the exact default branch `main`; set enforcement to **Active**. Private repository enforcement requires a qualifying GitHub subscription (GitHub Pro/Team/Enterprise); do not assume ChatGPT Pro is GitHub Pro.
4. Enable **Require a pull request before merging**, **Require status checks to pass**, **Require conversation resolution**, **Block force pushes**, and **Restrict deletions**.
5. Select the four exact unique check names above as required, **only after** they have run successfully. Never require the legacy `focused` checks from path-filtered workflows; skipped checks may remain pending.
6. Require the PR branch to be up to date with `main`, if available in the chosen ruleset. Do not require reviewer approval while this is a solo-owned repository: authors cannot approve their own PRs.
7. Give no ordinary administrator/agent bypass. An emergency can be resolved by a narrowly scoped, audited temporary rule change or, preferably, a small passing hotfix PR. Never use force push to fix production regressions.
8. From another temporary branch, test that a direct push to `main` is rejected, a PR with a deliberately failing required check cannot merge, and a passing PR can merge. Do not perform destructive writes against `main` for this test.

**A CI workflow by itself does not enable GitHub protection.** Confirm the active ruleset and a blocked-merge test before claiming main protection is enabled.

## Development and deployment flow

- Local agent changes → feature branch → Draft PR → all required checks → human/agent code review → explicit merge decision.
- For UI/behavior changes, additionally run manual Windows desktop and iPhone Safari checks where relevant.
- A passing PR does not mean the running Workbench service adopted the commit. Preserve deployment identity and use the repository's `verify:deployment` workflow separately. Do not modify HASHI or deploy this CI-only change as a runtime feature.
- Revert a regression via a new PR, preserving audit history; keep the last known-good release SHA for fast rollback.
