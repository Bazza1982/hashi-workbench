# HASHI + Workbench Add-Agent Implementation Plan

**Audience:** coding agent implementing the feature across `Bazza1982/HASHI` and `Bazza1982/hashi-workbench-v2`.

**Primary coordination document location:** `hashi-workbench-v2/docs/implementation/add-agent-workbench-hashi-implementation-plan.md`

**Baselines checked when this plan was written (17 Sep 2026):**

- HASHI `main`: `8e6b41b364cf7793f388777274f13bf5abeba3b4`
- Workbench v2 `main`: `be0cd86e7159562a95d686b44f33dc14e278f6bb`

Before implementation, rebase/refresh both repositories and re-check affected files because both repositories are active.

**Correction (18 Sep 2026):** HER `effort` is orchestration effort. Its public
creation choices are Direct (`zero`), Strategic (`low`), and Planned
(`medium`). The earlier Fast/Balanced/Maximum creation-preset proposal mixed
provider model/reasoning policy into HER orchestration and must not be used.

---

# 1. Goal

Add a safe, maintainable **Add Agent** capability to Workbench so a user can create a HASHI agent from the Workbench UI without Workbench directly editing `agents.json` or knowing HASHI's full internal agent schema.

The implementation must preserve this authority boundary:

```text
Workbench UI
    -> Workbench server (thin proxy)
        -> HASHI Workbench API
            -> HASHI agent creation service / builder
                -> ConfigAdmin + filesystem primitives
                    -> agents.json + workspace/agent.md
```

Workbench owns presentation only. HASHI owns validation, configuration semantics, workspace creation, backend resolution, HER profile construction, lifecycle identity, and configuration publication.

---

# 2. Non-negotiable design rules

1. **Workbench must never read-modify-write HASHI `agents.json`.**
2. **Workbench must not POST an arbitrary raw `agent_cfg` dictionary.** The public creation API accepts a stable creation intent/schema and HASHI converts it into internal configuration.
3. **HASHI performs authoritative validation.** Frontend validation is convenience only.
4. **Agent names must be safe path components.** No traversal, slashes, absolute paths, `.`/`..`, reserved empty names, or resolved paths outside `workspaces_root`.
5. **HER v2 effort is orchestration effort.** Workbench exposes only Direct (`zero`), Strategic (`low`), and Planned (`medium`). HER's private role profiles (`lightweight`, `triage`, `premium`, `reviewer`, `orchestrator`) remain HASHI-owned and must not vary with this public effort selector.
6. **Create and start are separate lifecycle operations.** `Create & Start` may call both sequentially, but the creation result must remain distinguishable from the start result.
7. **Do not build a second backend capability registry in Workbench.** HASHI remains source of truth; extend the existing backend catalogue response.
8. **Preserve remote gateway security.** Remote callers never receive the local Workbench/HASHI admin secret. Continue using the existing gateway authentication and loopback token injection mechanisms.
9. **Keep the change small and reversible.** Do not redesign agent lifecycle, HER runtime, Workbench connection management, or general settings architecture as part of this feature.

---

# 3. Current relevant architecture

## HASHI

Relevant files already identified:

- `orchestrator/config_admin.py`
  - `ConfigAdmin.add_agent_to_config(...)` already creates the workspace, writes an `agent.md` scaffold, generates a new lifecycle identity, builds minimal backend defaults, and publishes the new agent row.
  - It currently accepts a raw dict and therefore must not be directly exposed as the public HTTP contract.
- `orchestrator/config_json.py`
  - revision-bearing reads, lock-backed publication, stale revision detection, temp-file publication, `os.replace`, durability handling.
- `orchestrator/flexible_backend_registry.py`
  - authoritative backend registry helpers, model/effort normalization, provider reasoning effort metadata, HER backend policy.
- `orchestrator/workbench_api.py`
  - current Workbench-facing HASHI API, including `/api/agents`, agent activation, admin commands, backend catalogue, sessions, etc.
- `agents.json.sample`
  - documents current real-world HER v2 profile structure and should remain aligned with implementation/testing expectations.
- `remote/api/server.py`
  - authenticated remote gateway -> local Workbench API relay; local admin token is injected only on the loopback hop.

## Workbench v2

Relevant files already identified:

- `server/index.js`
  - `bridgeRequest(...)`
  - `/api/backends/catalogue`
  - `/api/agents/:agentId/active`
  - agent list/state refresh behaviour
- `src/features/chat-panel/modelCataloguePolicy.js`
  - backend/model/effort catalogue normalization
  - HER detection and `role-configured` sentinel behaviour

The coding agent must locate the current agent-list/sidebar/add-button UI files before editing; do not assume historical paths without checking current `main`.

---

# 4. Target user experience

Workbench agent area gains a clear `+ Agent` action.

Opening it shows a compact modal/dialog.

Minimum V1 fields:

```text
Agent name       [ researcher          ]
Display name     [ Researcher          ]
Backend          [ HER v2           v ]
HER orchestration effort [ Planned  v ]   # only when HER selected

[Cancel] [Create] [Create & Start]
```

For ordinary selectable backends, show model/effort fields only when applicable according to the server catalogue:

```text
Backend          [ codex-cli        v ]
Model            [ ...              v ]
Reasoning/Effort [ medium           v ]
```

Do not expose raw `allowed_backends`, arbitrary JSON, workspace path, lifecycle ID, provider secret keys, HER role-profile dictionaries, permission policy internals, or tool grants in V1.

Creation success should refresh the agent list immediately. `Create & Start` should additionally use the existing activation endpoint and report partial success accurately if creation succeeded but activation failed.

---

# 5. Public creation contract

Create a stable API-level creation intent. Exact class/file naming can follow existing HASHI conventions, but the contract should be equivalent to:

```json
{
  "name": "researcher",
  "display_name": "Researcher",
  "backend": "her-v2",
  "model": null,
  "effort": "medium",
  "is_active": false
}
```

Rules:

- `name`: required string; canonical agent identifier and workspace directory component.
- `display_name`: optional; default to `name` or a simple humanized form. Do not mutate `name` silently based on display name.
- `backend`: required and must be a HASHI-selectable top-level backend.
- `model`: relevant for ordinary backends only; validated against registry unless backend allows custom models.
- `effort`: for HER v2 this is orchestration effort (`zero`/`low`/`medium`); for ordinary backends it is provider reasoning/effort. HASHI normalizes and validates both meanings by backend.
- `is_active`: creation persistence state only. Recommended API default: `false` for UI-driven creation.

Avoid a public field named `agent_cfg`. The API must not accept arbitrary nested HASHI configuration.

Suggested success response:

```json
{
  "ok": true,
  "agent": {
    "name": "researcher",
    "display_name": "Researcher",
    "is_active": false,
    "active_backend": "her-v2"
  },
  "created": {
    "workspace": true,
    "config": true
  }
}
```

Do not return secrets, complete backend grants, or the full raw `agents.json` entry unless an existing API convention explicitly requires it.

Suggested stable errors:

```text
400 invalid_agent_name
400 invalid_backend
400 invalid_model
400 invalid_effort
409 agent_exists
409 workspace_exists
409 config_conflict
500 creation_failed
```

Responses should contain an `error_code` plus a human-readable `error` message where practical.

---

# 6. HASHI implementation details

## 6.1 Add a dedicated creation service/builder

Preferred approach: add a small service module instead of putting all rules into `workbench_api.py` or expanding `ConfigAdmin` into a UI/domain service.

Suggested location/name (adapt to existing conventions if a better home exists):

```text
orchestrator/agent_creation.py
```

Suggested responsibilities:

```python
@dataclass(frozen=True)
class AgentCreationSpec:
    name: str
    display_name: str | None
    backend: str
    model: str | None = None
    effort: str | None = None
    is_active: bool = False

class AgentCreationService:
    def create(self, spec: AgentCreationSpec) -> AgentCreationResult:
        ...
```

The service should:

1. validate/canonicalize the request;
2. validate identifier/path safety;
3. verify duplicate agent and workspace conditions;
4. resolve the public creation intent into an internal `agent_cfg`;
5. call the existing `ConfigAdmin.add_agent_to_config(...)` or an extracted lower-level helper;
6. clean up only resources created by the current attempt if publication fails before the agent becomes authoritative;
7. return a safe structured result.

Do not duplicate `agents.json` write logic already protected by `config_json.py`.

## 6.2 Agent-name validation

Use one clearly defined rule and test it extensively.

Recommended conservative V1 format:

```regex
^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$
```

Reject at least:

```text
""
"."
".."
"../evil"
"foo/bar"
"foo\\bar"
"C:\\temp"
"/tmp/x"
"~"
" agent"
"agent "
```

After lexical validation, perform containment validation before filesystem writes:

```python
root = paths.workspaces_root.resolve()
candidate = (root / name).resolve()
if candidate.parent != root:
    reject
```

If symlink conditions can cause containment ambiguity, fail closed. Never follow an existing workspace symlink and write outside the root.

Do not silently sanitize an invalid identifier into a different valid identifier. Return `400 invalid_agent_name`.

## 6.3 Duplicate and workspace collision rules

Before mutation:

- if `name` already appears in agents config -> `409 agent_exists`;
- if `workspaces/<name>` already exists but no agent owns it -> `409 workspace_exists`;
- never reuse or overwrite an orphan workspace automatically;
- never delete a pre-existing workspace during error cleanup.

Reason: an orphan workspace may contain valuable user data.

## 6.4 Internal config builder

Create an internal function such as:

```python
def build_agent_config(spec, catalogue/registry context) -> dict:
    ...
```

The builder, not Workbench, knows `agents.json` fields.

Typical generated fields:

```text
name
 display_name
 type=flex
 workspace_dir=workspaces/<name>
 is_active=<requested/default false>
 active_backend=<resolved backend>
 allowed_backends=[...]
 default_mode=<backend-derived>
```

Do not copy another agent's tool permissions wholesale. Existing `ConfigAdmin` already contains least-privilege copying logic when scaffolding from a template; retain or tighten this property.

### Ordinary backend

Use `flexible_backend_registry.py` helpers for:

- canonical backend ID;
- selectability;
- available/default model;
- custom model allowance;
- supported effort/reasoning;
- normalization.

Do not maintain another hard-coded list in `agent_creation.py`.

The result should create exactly the backend grants required for the selected backend and no unrelated grants unless HASHI runtime requirements explicitly require them.

## 6.5 HER v2 creation effort and private profiles

Do **not** let Workbench build `her_v2.profiles`.

Expose the canonical HER orchestration efforts already owned by HASHI:

```text
zero   -> Direct
low    -> Strategic
medium -> Planned
```

The selected effort must be persisted in the HER backend row. It controls
orchestration topology only; it must not select a provider model or provider
reasoning level.

HASHI must still create the five private HER roles:

```text
lightweight
triage
premium
reviewer
orchestrator
```

Provider/model/reasoning defaults must be derived from the instance's current
HER provider configuration and remain independent of the selected public
orchestration effort. Prefer existing resolver/configuration helpers over
fixed provider names. Tests must prove that Direct, Strategic, and Planned
produce the same private profile policy while persisting different effort
values.

Do not expose provider secrets in catalogue responses.

## 6.6 Creation filesystem behaviour and rollback

Current `ConfigAdmin.add_agent_to_config()` creates workspace/`agent.md` before config publication, so the overall operation is not transactional even though configuration publication is revision-safe.

Improve this narrow path.

Recommended implementation:

```text
validate all request data
read config snapshot
verify no existing agent/workspace
create workspace directory
write new agent.md
attempt config publication
if config publication fails:
    if this invocation created agent.md -> remove it
    if this invocation created workspace and it is now empty -> remove directory
    never remove anything that existed before invocation
raise mapped error
```

Be careful with `ConfigDurabilityError` from `config_json.py`: it indicates publication may already be committed. Do **not** blindly rollback filesystem state or retry publication when `committed=True`. Re-read authoritative config and return a result/error that reflects the committed state.

For `ConfigConflictError`, cleanup newly created scaffold resources and return `409 config_conflict` so the UI can retry explicitly.

If implementation complexity becomes excessive, refactor `ConfigAdmin` with a narrow `prepare`/`publish` helper, but do not build a general transaction framework.

## 6.7 Do not change lifecycle identity semantics

Retain the current rule that ordinary creation always generates a fresh agent lifecycle ID. Do not accept lifecycle ID from the public creation API.

## 6.8 HASHI HTTP endpoint

In `orchestrator/workbench_api.py`, add:

```text
POST /api/admin/add-agent
```

or, if the current API conventions now provide a better equivalent admin mutation path, use that only after checking consistency. This plan assumes `/api/admin/add-agent` because existing mutation/admin patterns support it.

Requirements:

- same admin authorization requirement as other privileged Workbench API mutations;
- parse JSON defensively;
- reject unknown/invalid shape where reasonable;
- call `AgentCreationService` only;
- map domain errors to stable HTTP codes and `error_code` values;
- never embed raw stack traces in the response;
- log request outcome without secrets;
- include agent name, backend, effort, duration, result/error code in structured logging if current logging conventions support them.

Suggested response mapping:

```text
201 success
400 invalid request/capability
403 admin auth failed
409 duplicate/workspace/config conflict
500 unexpected failure
```

## 6.9 Extend backend catalogue for creation UI

Current catalogue already returns public backend model/effort fields. Extend, do not replace.

Bump schema version only if needed by existing consumers. A preferred response shape:

```json
{
  "ok": true,
  "schema_version": 2,
  "source": "hashi_backend_registry",
  "backends": {
    "codex-cli": {
      "engine": "codex-cli",
      "label": "...",
      "models": ["..."],
      "default_model": "...",
      "efforts": ["..."],
      "model_efforts": {},
      "default_effort": "...",
      "allow_custom_models": false,
      "privacy_levels": []
    },
    "her-v2": {
      "engine": "her-v2",
      "label": "HER v2",
      "default_model": "role-configured",
      "models": ["role-configured"],
      "efforts": ["zero", "low", "medium"],
      "default_effort": "medium",
      "creation": {
        "mode": "effort"
      }
    }
  }
}
```

If adding `creation` inside backend rows is cleaner than a top-level `her` object, prefer that: it keeps capability metadata attached to the backend.

Current schema v2 responses may carry two deliberately different views:

- top-level `backends` is the runtime catalogue used by existing Agent controls;
- `creation.backends` is the authoritative catalogue for Add Agent, ordered and
  restricted by `creation.allowed_backends`.

Workbench must normalize and retain those views separately. The Add Agent menu
must use the selected instance's creation view for both local and Remote
connections, including HERV3 Provider/model rows, and must not infer creation
availability from the broader runtime view. A response with no explicit
`creation.backends` keeps the schema v1 fallback to top-level `backends`.
Explicitly unavailable or disabled creation rows are not selectable.

Do not publish secrets/base URLs unnecessarily. Publish only UI-relevant non-sensitive metadata.

## 6.10 HASHI logging

Add structured log points consistent with existing logger style:

```text
agent_create.requested
agent_create.rejected
agent_create.config_built
agent_create.workspace_created
agent_create.config_published
agent_create.rollback
agent_create.completed
agent_create.failed
```

Do not log:

- API keys;
- secret values;
- entire config objects if they may contain credentials;
- request headers containing authorization tokens.

Useful fields:

```text
agent_name
backend
effort
is_active
error_code
exception_type
elapsed_ms
config_revision if safe/useful
```

---

# 7. Workbench server implementation details

## 7.1 Add one thin creation proxy

In `server/index.js` or the current extracted route module if `main` has been refactored, add a Workbench endpoint. Preferred REST shape:

```text
POST /api/agents
```

Request body is the stable creation intent described earlier.

Behaviour:

1. reject requests when Workbench has no active HASHI bridge/connection;
2. forward via `bridgeRequest(...)` to HASHI `/api/admin/add-agent`;
3. forward content type and JSON body;
4. preserve meaningful upstream status (`400`, `403`, `409`, `500`) rather than converting every HASHI error into `502`;
5. after success, call existing agent refresh (`fetchBridgeAgents()` or current equivalent);
6. return HASHI's normalized response;
7. log request/result through existing `debugLog` conventions.

Do not parse/build HASHI internal config in Node.

## 7.2 Security/header handling

Follow the existing patterns used by agent admin/lifecycle proxy routes.

In remote-gateway mode, use `bridgeRequest`. Do not expose or send a user-visible local admin token from the browser.

Do not add a new credential store for this feature.

## 7.3 Suggested Workbench logging events

```text
agent.create.requested
agent.create.upstream_rejected
agent.create.succeeded
agent.create.failed
agent.create.start_requested
agent.create.start_failed
agent.create.start_succeeded
```

Include Workbench correlation ID where available.

---

# 8. Workbench UI implementation details

## 8.1 Locate the current ownership point first

Before writing UI code, inspect current main and identify:

- component rendering agent list/sidebar;
- existing modal/dialog primitives;
- API client/fetch abstraction;
- backend catalogue loading location;
- agent refresh/state ownership;
- existing buttons and mobile layout constraints.

Do not create duplicate state management if this information already exists centrally.

## 8.2 Add `+ Agent` action

Place the action near the agent list management controls, not inside individual chat content.

Requirements:

- visible when a HASHI connection is available and the connected instance exposes the required capability;
- disabled or hidden with a concise explanation when Workbench is offline;
- avoid changing the existing TUI/chat layout substantially.

If capabilities are versioned, prefer capability-gating over assuming every HASHI instance supports creation.

## 8.3 Modal state

Keep state small:

```js
{
  name: '',
  displayName: '',
  backend: '',
  model: '',
  effort: '',
  submitting: false,
  error: null
}
```

On open:

1. ensure backend catalogue loaded;
2. choose default selectable backend using existing policy / server default if present;
3. if HER, select the server-provided default orchestration effort;
4. if ordinary backend, choose catalogue default model and effort.

## 8.4 Reuse `modelCataloguePolicy.js`

Do not implement separate backend/model/effort choice logic in the modal.

Extend existing helpers only where necessary to support creation metadata. Examples:

```text
creationModeForBackend(...)
creationEffortsForBackend(...)
defaultCreationEffortForBackend(...)
```

Keep existing chat backend switching behaviour backward compatible.

HER already has `role-configured` semantics. In creation UI:

- do not show `role-configured` as a fake user-selectable model;
- show the Direct/Strategic/Planned orchestration-effort selector instead;
- do not show raw five-role profile JSON.

## 8.5 Frontend validation

Mirror HASHI's name rule to give immediate feedback, but server remains authoritative.

UI messages should be specific:

```text
Agent name can contain letters, numbers, hyphens and underscores only.
An agent with this name already exists.
A workspace with this name already exists.
This backend is no longer available. Refresh and choose another backend.
The configuration changed while the agent was being created. Try again.
```

Disable submit while request is active to prevent accidental duplicate POSTs.

## 8.6 Create flow

`Create`:

```text
POST /api/agents
-> on 201 success
-> refresh/effective agents already updated by server, but UI may trigger normal state reload if required
-> close modal
-> select/open newly created agent if doing so matches current UX; otherwise simply show it in list
```

Avoid optimistic insertion before HASHI confirms persistence.

## 8.7 Create & Start flow

Implement sequentially:

```text
1. POST /api/agents with is_active=false
2. if creation succeeds:
      POST /api/agents/<name>/active { is_active: true }
3. refresh agent state
```

If step 2 fails:

- do not delete the created agent automatically;
- show: `Agent was created, but it could not be started: <reason>`;
- leave modal closed or show a success-with-warning state according to existing notification patterns;
- agent should remain visible as inactive/offline.

This is safer than trying to make create+runtime-start one opaque transaction.

## 8.8 Accessibility/mobile

The modal must:

- be usable on narrow mobile screens;
- keep buttons reachable above the virtual keyboard;
- support keyboard focus order and Escape/cancel on desktop;
- not introduce scroll-lock behaviour that causes the existing mobile upward-scroll/jitter class of problems;
- avoid nested full-height `overflow` containers unless consistent with the existing modal primitive.

---

# 9. Capability/versioning recommendation

Because Workbench may connect to older HASHI instances, add a small advertised capability rather than relying only on endpoint failure.

If `/api/v1/capabilities` is the correct current ownership point, expose something equivalent to:

```json
{
  "agent_creation": {
    "supported": true,
    "version": 1
  }
}
```

Workbench can show `+ Agent` only when supported.

If adding this would materially complicate V1, endpoint probing/404 handling is acceptable temporarily, but capability advertisement is preferred.

Do not overload backend catalogue to represent overall API support unless that matches existing capability architecture.

---

# 10. Tests: HASHI

Add focused unit/integration tests. Locate current test conventions first.

Minimum required cases:

## Validation

- valid simple name accepted;
- hyphen/underscore accepted;
- empty rejected;
- spaces rejected (unless product explicitly chooses to permit them; this plan recommends no spaces in identifier);
- `/`, `\\`, `..`, absolute paths rejected;
- excessively long name rejected;
- invalid display name must not affect path safety.

## Duplicate/collision

- duplicate configured agent -> `409 agent_exists`;
- orphan workspace -> `409 workspace_exists`;
- existing workspace contents remain untouched;
- case sensitivity behaviour is explicitly tested for Windows compatibility. Prefer treating case-colliding agent names as duplicates on case-insensitive platforms.

## Ordinary backend config

- selectable backend accepted;
- provider-only backend rejected as top-level selection;
- invalid backend rejected;
- valid model accepted;
- invalid fixed-list model rejected or normalized only according to explicit chosen API policy;
- custom model allowed only when registry says so;
- effort validated per model/backend;
- generated config has fresh lifecycle ID;
- generated config has correct `workspace_dir`, `type`, `active_backend`, `default_mode`;
- no unrelated tool grants inherited.

## HER orchestration effort

For every advertised effort (`zero`, `low`, `medium`):

- generated config contains explicit `her-v2` backend row;
- selected canonical effort is persisted;
- contains required five profiles;
- profiles resolve to valid configured providers/models;
- reasoning levels are valid for selected models/providers;
- private provider/model/reasoning profiles are identical across the three public efforts;
- `model` remains `role-configured` where required;
- no provider secrets are embedded.

## Filesystem/publication

- workspace + `agent.md` created on success;
- `agent.md` scaffold is valid PCM/document format expected by runtime;
- config conflict cleans up only newly created scaffold;
- pre-existing resources are never deleted;
- `ConfigDurabilityError(committed=True)` is not treated as a safe rollback case;
- concurrent duplicate creation results in one authoritative success and one safe conflict, not two agents or corrupted JSON.

## API

- unauthorized request rejected;
- valid POST -> `201`;
- bad name -> `400` stable error code;
- duplicate -> `409`;
- backend/effort validation errors -> `400`;
- response omits secrets/raw sensitive config;
- catalogue exposes HER creation efforts without secrets.

---

# 11. Tests: Workbench server

Add tests around the route and bridge abstraction.

Minimum:

- POST request forwards exact public creation intent;
- uses active remote connection through `bridgeRequest`;
- local/legacy bridge path still works if supported;
- offline -> deterministic unavailable response;
- `201` is preserved;
- HASHI `400` preserved;
- HASHI `409` preserved;
- unexpected connection failure -> Workbench gateway error (`502/503` consistent with existing policy);
- successful creation refreshes bridge agents;
- request body is not transformed into raw HASHI config;
- admin/local secret is not returned to browser/logged.

---

# 12. Tests: Workbench UI

Minimum component/policy tests:

- Add Agent action visibility when supported;
- offline/unsupported behaviour;
- HER selection displays Direct/Strategic/Planned and hides model selector;
- ordinary backend displays valid model choices;
- effort choices update when model changes;
- invalid name blocks submit locally;
- submitting state prevents double-click duplicate requests;
- server error code renders specific user message;
- creation success closes dialog and new agent appears after state refresh;
- Create & Start performs create then activate in that order;
- activation failure preserves created agent and displays warning;
- catalogue schema v1 fallback does not crash current model selectors;
- catalogue schema v2 `creation` metadata normalizes safely;
- local and Remote split catalogues use `creation.backends` and
  `creation.allowed_backends` for Add Agent without narrowing existing Agent
  runtime choices.

If browser/e2e tests exist, add one happy path with a mocked/fake HASHI backend.

---

# 13. Manual test plan before merge

Run on a disposable/development HASHI config, not the user's primary live agents first.

## A. Local Workbench + local HASHI

1. Start HASHI and Workbench.
2. Open Workbench.
3. Confirm existing agents unchanged.
4. Open Add Agent.
5. Create inactive ordinary-backend test agent.
6. Inspect `agents.json` for one valid entry only.
7. Inspect `workspaces/<name>/agent.md`.
8. Refresh/restart both apps; confirm persistence.
9. Activate via UI; confirm runtime starts and status updates.
10. Delete test agent through existing supported lifecycle/admin mechanism if available.

## B. HER orchestration effort

1. Create a HER Strategic (`low`) agent.
2. Inspect generated internal config.
3. Confirm `effort` is `low` and five role profiles exist and are valid.
4. Start agent.
5. Send a trivial chat request.
6. Confirm no provider/model resolution errors in logs.

## C. Error cases

Try:

```text
../bad
foo/bar
foo\\bar
existing agent name
existing orphan workspace
```

Confirm no external paths/files are created and no existing data is modified.

## D. Concurrent request

Submit two creations for the same valid name nearly simultaneously. Confirm only one is created.

## E. Remote HASHI connection

Using the existing remote gateway/Cloudflare arrangement:

1. connect Workbench to remote HASHI;
2. confirm capability/catalogue loads;
3. create inactive agent;
4. confirm remote filesystem/config changed, not local Workbench filesystem;
5. Create & Start another test agent;
6. confirm no admin token appears in browser network payload or logs.

## F. Mobile

On iPhone/mobile viewport:

- open/close modal repeatedly;
- scroll underlying agent list before and after modal;
- focus each input;
- open virtual keyboard;
- ensure upward swipe remains smooth after modal closes;
- create agent and verify controls are not hidden by keyboard.

---

# 14. Backward compatibility

Do not break:

- existing `/api/backends/catalogue` consumers;
- chat-panel backend switching;
- existing agent activation route;
- existing `ConfigAdmin.add_agent_to_config` call sites that depend on current tuple/bool compatibility.

If `ConfigAdmin` must change, preserve the existing method signature/behaviour for non-HTTP callers where practical and put the new safe public path through `AgentCreationService`.

Search all call sites before changing return types.

Catalogue normalization in Workbench must tolerate old HASHI schema responses.

---

# 15. Outdated assumptions/tests to retire or update

While implementing, search for and update assertions based on these obsolete assumptions:

1. Workbench backend catalogue contains only static `models/efforts` fields and never backend-specific creation metadata.
2. HER v2 is represented to users as a normal single model choice.
3. Agent lifecycle mutations only include activate/deactivate and no creation capability exists.
4. UI agent lists are immutable for the lifetime of the Workbench process.
5. Any tests expecting unknown fields in backend catalogue rows to be discarded should be reviewed so `creation` metadata can survive normalization safely.

Do **not** delete tests merely because they fail after implementation; decide whether they represent an intentional invariant or obsolete product behaviour.

---

# 16. Recommended implementation order

Use this order to reduce cross-repo breakage:

## Phase 1 — HASHI domain/core

1. locate all `ConfigAdmin.add_agent_to_config` call sites;
2. add safe identifier/path validation helper;
3. add `AgentCreationSpec` + `AgentCreationService`;
4. add ordinary backend config builder;
5. add HER profile builder and orchestration-effort persistence;
6. add cleanup/conflict semantics;
7. unit test thoroughly.

**Do not modify Workbench yet.**

## Phase 2 — HASHI API/catalogue

1. add privileged `POST /api/admin/add-agent`;
2. add stable errors;
3. extend catalogue with creation metadata;
4. add capability advertisement if appropriate;
5. integration/API tests.

At this point the HASHI feature should be independently testable with `curl`/HTTP test client.

## Phase 3 — Workbench server

1. add thin `POST /api/agents` proxy;
2. preserve upstream statuses;
3. refresh agents after success;
4. add structured logs;
5. server tests.

## Phase 4 — Workbench UI

1. locate current agent management UI;
2. add `+ Agent` action;
3. modal/dialog;
4. catalogue-driven ordinary backend controls;
5. HER Direct/Strategic/Planned effort controls;
6. Create and Create & Start flows;
7. error states/mobile/accessibility;
8. UI tests.

## Phase 5 — integrated verification

Run automated suites for both repos, then manual local + remote + mobile checks.

---

# 17. Suggested commits

Keep commits reviewable. Example sequence:

### HASHI

```text
feat(agent-create): add safe agent creation service
feat(her): add creation effort and catalogue metadata
feat(workbench-api): expose privileged add-agent endpoint
test(agent-create): cover validation conflicts and HER efforts
```

### Workbench

```text
feat(server): proxy HASHI agent creation
feat(agent-ui): add catalogue-driven Add Agent dialog
test(agent-ui): cover creation and create-start flows
```

Do not combine unrelated formatting/refactors.

---

# 18. Acceptance criteria

The feature is complete only when all of these are true:

- [ ] Workbench can create a HASHI agent without direct file access to HASHI config.
- [ ] Public API cannot inject arbitrary `agent_cfg` fields.
- [ ] traversal/path injection is rejected server-side.
- [ ] duplicate agent and orphan workspace are safe deterministic conflicts.
- [ ] failed config publication does not destroy pre-existing workspace data.
- [ ] ordinary backend model/effort choices come from HASHI catalogue/registry.
- [ ] HER v2 creation persists Direct/Strategic/Planned orchestration effort and generates all required internal profiles independently of that effort.
- [ ] Workbench does not duplicate HER profile definitions.
- [ ] Create & Start reports partial success correctly.
- [ ] local HASHI works.
- [ ] remote-gateway HASHI works.
- [ ] local admin token remains server-side only.
- [ ] new agent persists across restart.
- [ ] existing agents and chat backend switching are unaffected.
- [ ] current HASHI and Workbench automated test suites pass.
- [ ] new tests cover validation, concurrency, conflicts, HER efforts, server proxy and UI flows.
- [ ] mobile dialog interaction does not introduce scroll jitter/regression.

---

# 19. Explicit anti-patterns — do not implement

Do not:

```text
Workbench -> fs.writeFile(agents.json)
Workbench -> construct raw allowed_backends/her_v2 profile JSON
Browser -> send local admin token
UI -> hard-code DeepSeek/OpenRouter model lists independent of HASHI
Create & Start -> delete agent automatically when runtime start fails
Creation failure -> recursively delete a workspace that existed before request
HER -> pretend role-configured is a normal single model
Config conflict -> silently retry a stale full-document write
```

---

# 20. Final coding-agent instruction

Treat this document as the implementation specification, but always prefer the **current code's existing abstractions and naming conventions** when they provide the same responsibility more cleanly.

Before each edit:

1. inspect latest `main` in both repos;
2. locate current call sites and tests;
3. preserve existing public behaviour unless this document explicitly changes it;
4. add/adjust tests with each behavioural change;
5. keep HASHI as configuration authority and Workbench as presentation/proxy layer.

If current code has materially evolved from the baselines listed at the top, update this plan or document the divergence before implementing a conflicting architecture.
