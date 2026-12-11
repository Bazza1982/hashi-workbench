# Local coding Agent — HEA v1 paired-branch handover

## Exact repository refs (20 November 2026)

- HASHI: Bazza1982/HASHI, feat/hea-event-mvp-20261120
- Workbench: Bazza1982/hashi-workbench-v2, feat/hea-event-mvp-20261120
- Base: each repository's own main, NOT HEAD of an unrelated PR.

The user authorised a minimal two-event, one-action pilot. Reasoning remains with the recipient Agent; Workbench runs IF/THEN deterministically. Do not broaden scope.

## Pull into clean non-production worktrees (PowerShell examples)

Choose REAL existing clone paths and two NEW staging folders. Never replace live process files or shared production state.

git -C <HASHI_CLONE> fetch origin feat/hea-event-mvp-20261120
git -C <WORKBENCH_CLONE> fetch origin feat/hea-event-mvp-20261120
git -C <HASHI_CLONE> worktree add --detach <HASHI_STAGING> origin/feat/hea-event-mvp-20261120
git -C <WORKBENCH_CLONE> worktree add --detach <WORKBENCH_STAGING> origin/feat/hea-event-mvp-20261120

For fixes, create a local feature branch from the detached checkout, commit and push to the existing feature branch. Do not force-push, and do not merge main without a targeted diff review.

## Focused verification

HASHI:
python -m compileall -q orchestrator/automation_events.py orchestrator/workbench_api.py
python -m pytest -q tests/test_automation_events.py tests/test_session_api.py tests/test_remote_workbench_gateway.py

Workbench:
$env:ELECTRON_SKIP_BINARY_DOWNLOAD = "1"
npm ci --no-audit --no-fund
node --test server/event_automations.test.js
node --test server/workflow_gateway.test.js server/workflow_run_routes.test.js
npm run build

Also run the relevant existing Canvas UI/browser tests locally if installed. Avoid paid GitHub CI; Workbench's main-regression-gate.yml automatically triggers on PR creation. Do not open a PR until local checks and CI cost implications are understood.

## Required isolated integration

- Spin up disposable HASHI + Workbench with separate ports, state, credentials and Agent profiles. Ensure HASHI persistent Session API v1 and Remote HMAC gateway work first.
- In Canvas choose Event automation. Configure source Agent A, event Completed, target Agent B, prompt "Please independently inspect Agent A's most recent output and advise me." Verify the rule persists after a Workbench restart.
- Make A produce a successful terminal Run, not merely interim commentary. Check the event feed returns agent.run.completed with A's ID and that B gets ONE canonical Run containing the exact fixed prompt.
- Create a second rule for Failed and induce a canonical run.failed on A; verify one delivery. Do not count manually stopped/cancelled Runs as failures.
- Close the Canvas browser tab; repeat while Workbench server stays alive. Verify no browser dependency.
- Reconnect Remote, replay the same cursor and restart Workbench. Confirm no duplicated B Run. Verify a new event after reconnect is handled.
- Simulate loss of Remote before target Run POST: retry the same event safely. Simulate loss of POST response after request admission: show needs_reconciliation and NEVER send the prompt again automatically.
- Disable/delete a rule during target lookup and verify no Run POST. Source=target must be rejected. HEA-generated Run completion must NOT recursively trigger a rule.
- Verify changed HASHI instance binding cannot silently receive an action. Verify no listener or extra network request exists with zero enabled rules; with active rules expect one 8-second long poll per connection and no per-Agent hot polling or LLM activity.
- Test narrow UI and errors with missing Session API or disconnected Remote. Normal Workbench, Canvas, HChat, Remote and HASHI Core must remain unaffected.

## Code-review hotspots

HASHI: orchestrator/automation_events.py and the 11-line route in orchestrator/workbench_api.py; existing SessionStore remains untouched. Verify owner scoping, terminal-only emission, cross-Session rowid cursor and read performance. Check the known destructive-history rowid reuse limitation.

Workbench: server/event_automations.js stores durable rule and admission receipts. Inspect all send paths for idempotency, double-send, unknown outcomes, instance-binding consistency and startup behaviour. UI is a lightweight Canvas panel, not a new executable Canvas-node compiler; do not expand to generic DAG nodes in this release.

## Release sequence

1. Fix any offline/integration defects on the two feature branches; report revised commit SHA and test evidence.
2. Open two linked Draft PRs for review only after checking the auto-CI implications. Do not use GitHub Actions re-run buttons.
3. After paired review, merge HASHI changes first and adopt HASHI Functions/API using the existing documented release mechanism, on the exact tested build. Verify the new feed while Workbench is still on old code.
4. Then merge/adopt Workbench using its existing documented release mechanism, with HEA rules initially absent or disabled. Run an isolated smoke rule before enabling any real rule.
5. Keep rollback commits/previous builds and original state available. If any issue arises, disable HEA rules first; return Workbench to prior validated build, then HASHI only if needed. Preserve event-automations-v1.json for diagnostics; never wipe/alter production Session data.
6. Report the actual adopted SHA, instance identities, tests and observed event→Run evidence. If either approval or real runtime acceptance is missing, report not deployed rather than guessing.

Boundaries: no Protected Core changes; no Nagare/Superloop refactor; no new polling workers per Agent; no unsupported permission gate; no edits to production paths while testing.
