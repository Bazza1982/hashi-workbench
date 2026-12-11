# HASHI Event Automation (HEA) v1 — historical Workbench implementation

> The standalone HEA editor has been retired. Use [Canvas HAL](CANVAS_HAL.md)
> for new rules, and migrate existing rules one at a time. The legacy rule
> state and receipts described below remain relevant to older builds and
> migration. Do not use this page to find the current editor.

Status: implementation on two feature branches; local acceptance and production adoption are NOT established. No CI run or production deployment is implied.

## User-facing behaviour

From Workbench Canvas → Event automation · IF → THEN, create a rule:

- IF a selected source Agent finishes this round (agent.run.completed), or fails this round (agent.run.failed);
- THEN send a fixed prompt to a different target Agent.

The Agent's answer or error text is not copied into the prompt. The target Agent reasons about the latest work. There is no permanent LLM orchestrator, decision parsing, or generic scripting engine in v1. Canvas is the authoring surface; the Workbench Node server executes rules even when Canvas is closed.

## Source of truth and API

HASHI branch feat/hea-event-mvp-20261120 exposes:
GET /api/v1/automation/events?after=CURSOR&limit=50&wait_seconds=8

This projects only committed run.completed/run.failed from SessionStore; includes event_id, run_id, session_id, agent_id, type and a monotonic feed cursor. after=-1 returns the current head without replaying history. Queries are owner- and instance-scoped and use the existing authenticated Remote gateway. There is no transcript or provider delta. (HASHI schema 36 -> 37 adds the append-only `automation_event_index` table; see the HASHI-side HEA_MVP.md for migration and rollback documentation.)

Workbench:
- GET /api/event-automations/catalogue
- GET /api/event-automations?canvas_id=CANVAS
- POST /api/event-automations
- POST /api/event-automations/:id/enabled
- DELETE /api/event-automations/:id

Rules bind to Canvas ID and the authenticated connection/instance captured at creation. New rules begin after the current source head. A server-held subscription runs only while enabled rules exist. One 8-second long-poll covers all enabled rules for each HASHI connection. HASHI performs a bounded database read at most every five seconds during a long-poll, needed for cross-process writers that cannot signal an in-process condition. There is no per-Agent polling or extra LLM call. New events may be detected several seconds later.

A matching event creates a durable job receipt before any network operation. The target is resolved through existing primary Session API; a stable hea: idempotency key sends exactly the configured prompt through canonical Session Run admission. Automated-origin Run completions are ignored in v1 to prevent accidental A → B → A loops. Source and target Agents may be the same Agent (same-Agent automation is allowed; recursion is suppressed by the automation_origin guard).

## Reliability semantics (final remediation pass)

Admission lifecycle: `pending → preparing → ready → admitting → accepted/rejected`, with `needs_reconciliation` for any uncertain POST outcome and `retry_pending` only for definitively-not-admitted retries.

- Pause/Delete cancel ONLY pre-admission Jobs (pending/preparing/ready/retry_pending). A Job in `admitting` or `needs_reconciliation` keeps its idempotency key, target Session and request body; it is parked (`no_resubmit`) and reconciliation continues even after the rule is paused or deleted.
- If HASHI proves the Run exists, the Job records `accepted` — never `cancelled`. If HASHI proves no Run exists and the rule is paused/deleted, the Job records a truthful `cancelled`/not-admitted outcome. A cancelled display therefore never masks an accepted Run.
- HTTP 502/503/504 are treated as ADMISSION-UNCERTAIN (a gateway may have forwarded the POST): reconciliation against the original Session and idempotency key is mandatory before any resubmission. Only 429 (definitive server-side rejection) and proven-absent reconciliations allow a resubmit, always with the identical key and body.
- Pause = no new triggers; Resume = only new events. On resume the rule atomically adopts the CURRENT authenticated HASHI cursor as its new baseline, so paused-interval events never replay even when it was the only rule (the feed loop had stopped). If HASHI is unreachable at resume time the rule stays paused and the UI reports a baseline error; nothing replays.
- Each Workbench installation independently owns its own Canvas, rules and Job history. No shared HEA executor lock, standby role, takeover or cross-Workbench heartbeat is required. Two installations may use the same HASHI independently; they do not claim each other's rules.
- Idle behaviour: with zero enabled rules and zero recoverable Jobs, the local engine is idle with no feed requests or background lock writes. The first rule (or recoverable work) starts it; draining work returns it to idle.
- Journal durability: one journal write batch is the unit of atomicity (event registration + cursor advance commit together). A torn final journal tail (partial JSON, missing newline, truncated UTF-8) is repaired once at startup by truncating only the invalid bytes; committed records survive, sequence numbering resumes, and later restarts stay clean. Corruption in the MIDDLE of the journal (valid records after a bad one) fails loudly instead of silently discarding committed operations.
- A timeout/restart around admission is NOT proof of failure: the job becomes needs_reconciliation, never blindly resent. A probe finds the original Run or proves absence before any safe resubmit.

## Explicit scope exclusions

Do not alter HASHI Protected Core, Superloop, Nagare workflow semantics, Remote authentication, deployment scripts or production data. Do not add background schedulers, per-Agent polling, telemetry, or new permission systems. With zero enabled rules and zero outstanding Jobs HEA performs no recurring work at all.

## Local Agent handover and acceptance

1. Fetch both branches. Review the diffs against main. DO NOT merge, restart, or deploy any production service just to run tests.
2. HASHI: python -m pytest -q tests/test_automation_events.py tests/test_session_api.py tests/test_remote_workbench_gateway.py tests/test_hea_schema_migration.py
3. Workbench: node --test server/hea_store.test.js server/hea_engine.test.js server/hea_crash.test.js server/event_automations.test.js server/hea_perf.test.js. Then run existing Canvas/workflow gateway tests and the repository's local lint/build scripts. Do not trigger paid GitHub Actions.
4. Cross-repository acceptance: python tools/hea-integration/hea_integration.py with HASHI_HEA_WORKTREE and WORKBENCH_HEA_WORKTREE pointing at the isolated worktrees. It drives the REAL HASHI WorkbenchApiServer, REAL Remote HMAC gateway and REAL Workbench processes over genuine HTTP and records evidence per scenario.
5. Post test evidence, remaining issues, and exact head SHA to both linked Draft PRs. Request review before merging. Only after approval and isolated runtime acceptance consider production deployment, with separate rollback instructions.

## Independent installation boundary

An independent Workbench installation requires an independent state directory (HASHI_WORKBENCH_STATE_DIR). Do not point two installations at the same mutable Canvas/HEA directory; this was the old shared-standby test fixture, not a product feature. Existing rule, cursor, Job and admission receipts stay in that installation's directory. The durable Job ID and HASHI-side idempotency check preserve retry correctness within the installation.

Before deploying a lock-free HEA build, inventory existing Workbench service roots and state directories and resolve unintended sharing without deleting or overwriting production records. This is an installation ownership check, not a new runtime feature gate.
