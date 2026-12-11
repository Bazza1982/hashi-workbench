# HASHI + Workbench Delete-Agent Implementation Plan

**Status:** design only; no product code or live Agent data changed.

**Baselines inspected (18 Sep 2026):**

- HASHI `main`: `7af36a74e1eacd5bc6eb1c22a6fbebfc031b2509`
- Workbench v2 `main`: `b58a81e4662b97cf8f3a8c1a82a52f23c369c746`

Both repositories are active and may contain unrelated work. Reinspect current
files and preserve existing changes before implementation.

## 1. Decision

This feature requires changes on both sides.

- **Frontend Connector / Workbench UI and server:** owns placement, warnings,
  two-step confirmation, progress/result presentation, and a thin proxy.
- **PAO / HASHI Functions:** owns the authoritative target lookup, lifecycle
  checks, configuration mutation, workspace removal, related state cleanup,
  journaling, and audit result.

Workbench must never delete HASHI files or edit `agents.json` directly. No
protected Core path is required for the proposed design.

## 2. What already exists

HASHI has useful pieces, but not the complete operation requested here:

1. `ConfigAdmin.delete_agent_from_config(...)` removes an Agent row with
   revision-safe configuration publication. It refuses to remove the final
   active Agent and retires delivery state.
2. The existing `/agents` Telegram flow already asks for confirmation and
   blocks deletion when the Agent is running or owns delayed messages.
3. That flow deliberately deletes configuration only. The confirmation says
   files remain; it does not remove the workspace.
4. Agent-move finalisation contains stronger cleanup logic for a verified move:
   configuration, group memberships, schedules, Agent-only secret references,
   capabilities, conversation retirement, workspace removal, and a resumable
   `cleanup_pending` state.
5. HASHI's Workbench API exposes list, create, activate/deactivate, metadata and
   command routes, but no delete or deletion-preview endpoint.
6. Workbench has agent creation and activation proxies and a Manage menu, but
   no delete route, controller action, confirmation dialog, or customer text.

The move cleanup code is evidence and a source of reusable narrow helpers. It
must not be called as though an ordinary deletion were a completed move.

## 3. V1 product scope

The requested action removes the Agent from normal use and removes its managed
workspace. Recommended V1 scope:

- stop/refuse a running or busy Agent;
- remove its `agents.json` entry;
- remove local group memberships and capability declaration;
- remove schedules owned by that Agent;
- remove only secrets proven to be Agent-owned and unreferenced elsewhere;
- retire Agent lifecycle/delivery state;
- remove the managed workspace;
- retain a minimal non-secret audit tombstone and operation receipt.

Conversation/session records are stored outside the workspace and need an
explicit product policy. Recommended default: archive them and hide them from
normal Workbench views, but do not irreversibly erase the audit/history store.
A future separate privacy-purge operation can permanently erase retained
conversation content with its own authorization and warning.

## 4. Workbench experience

Place the entry in the existing Queue Mode Agent Registry:

```text
Manage
  Activate / Deactivate
  ────────────────────
  Advanced actions
    Delete Agent…
```

Do not place deletion beside the normal row checkbox or primary controls.

### First confirmation

Open a destructive-action dialog showing:

- canonical Agent ID and display name;
- whether it is active, running, busy, or blocked;
- the managed workspace that HASHI resolved;
- what will be deleted;
- what will be retained (especially archived conversations and audit receipt);
- whether recovery is available and for how long.

The first dialog obtains its facts from HASHI's deletion preview. Workbench
must not infer paths or deletion scope locally.

### Second confirmation

Require the user to type the exact canonical Agent ID. The final red button is
disabled until it matches. Display names are not sufficient because they are
mutable and may be similar.

Recommended final wording:

```text
Type momo to confirm
[                 ]

[Cancel] [Delete Agent and workspace]
```

### Completion and partial cleanup

On success, Workbench must:

- refresh the Agent registry;
- remove the Agent from local selections, drafts and pinned/current UI state;
- navigate to a remaining Agent if the deleted Agent was open;
- show one concise completion notice.

If the authoritative config deletion completed but physical cleanup is still
pending, show `Agent deleted; workspace cleanup pending` and poll the operation
receipt. Never rerun the whole deletion blindly.

## 5. HASHI deletion contract

Add a dedicated PAO-owned service, for example:

```text
orchestrator/agent_deletion.py
```

Suggested Workbench-facing HASHI routes:

```text
POST /api/admin/agents/{agent_id}/deletion-preview
POST /api/admin/agents/{agent_id}/deletion
GET  /api/admin/agent-deletions/{operation_id}
```

The preview response should include only safe structured facts:

```json
{
  "ok": true,
  "agent_id": "momo",
  "lifecycle_id": "...",
  "config_revision": "...",
  "workspace": {"managed": true, "file_count": 42, "bytes": 123456},
  "blocked_reasons": [],
  "will_delete": ["configuration", "workspace", "schedules"],
  "will_retain": ["audit receipt", "archived conversations"],
  "preview_token": "short-lived signed/opaque token"
}
```

The commit request should contain:

```json
{
  "preview_token": "...",
  "confirmed_agent_id": "momo",
  "idempotency_key": "..."
}
```

The browser must never submit a filesystem path. HASHI resolves the workspace
again and verifies the same lifecycle identity and configuration revision at
commit time. A recreated Agent with the same name must not match an old preview.

Stable result classes should include:

```text
200/202 deletion accepted or completed
400 confirmation mismatch / unmanaged workspace
404 Agent not found
409 configuration changed / Agent busy / delayed work / last active Agent
410 preview expired
500 cleanup pending with operation ID
```

Advertise an `agent_deletion` capability/version so Workbench hides the entry
when connected to an older HASHI instance.

## 6. Destructive-operation safety

The HASHI service must enforce all of the following:

1. The target is uniquely identified by Agent ID plus lifecycle incarnation.
2. The target is not the final active Agent.
3. The Agent runtime is stopped and has no request, background job, transfer,
   move, reboot, or delayed-message ownership in progress.
4. The configured workspace is a HASHI-managed directory under the configured
   workspace root. Reject external/shared workspaces for V1.
5. Resolve and validate the exact absolute path server-side. Refuse root,
   workspace root, instance root, home directory, drive root, symlink, junction,
   reparse point, and any path escaping the managed root.
6. Do not delete a secret still referenced by another Agent.
7. Use revision-bearing config reads and do not blindly retry conflicts or a
   durability error whose publication may already be committed.
8. Journal the operation before crossing the destructive boundary and make
   retry/status lookup idempotent.
9. If config removal succeeds but later cleanup fails, keep a tombstone with
   `cleanup_pending`; never recreate the Agent row as automatic compensation.
10. Log identity, state and outcome, but never secrets or deleted file content.

Recommended filesystem policy: atomically move the workspace into an
instance-owned quarantine on commit, then purge it after a short recovery
window (recommended seven days). This gives the user immediate deletion from
Workbench while protecting against an accidental click or interrupted cleanup.
If product policy requires immediate irreversible deletion, keep the same
preview/typed confirmation but mark recovery as unavailable.

## 7. Workbench server contract

Add thin local routes, mirroring the HASHI contract:

```text
POST /api/agents/{agentId}/deletion-preview
POST /api/agents/{agentId}/deletion
GET  /api/agent-deletions/{operationId}
```

They must:

- use the active HASHI connection and existing authenticated bridge path;
- preserve upstream status and stable error codes;
- never expose the local admin/shared secret to the browser;
- send only Agent ID, preview token, confirmation and idempotency key;
- refresh the effective Agent snapshot after authoritative deletion;
- fence results to the connection/instance that issued the preview.

### Workbench implementation update, 2026-09-18

The Workbench side now fails closed: the delete entry stays hidden until the
selected HASHI explicitly advertises `agent_deletion.supported === true`.
Preview content is rendered from HASHI2's `will_delete`, `will_retain`,
workspace and recovery facts rather than a fixed list.

The proxy rejects a commit without a non-empty idempotency key. A
`cleanup_pending` receipt is not a success: Workbench keeps the confirmation
open, polls its operation receipt, and only refreshes/removes the Agent after a
terminal success. A terminal failure remains visible. Preview, commit and
status requests carry a connection-and-endpoint fence; a changed selected
connection is rejected instead of being allowed to query or commit against a
different HASHI.

## 8. Implementation order

### Phase 1 — contract and policy

1. Decide conversation-history policy and recovery-window policy.
2. Define preview, commit and receipt schemas plus stable errors.
3. Record the behavior decision and capability version in HASHI docs/FYI.

### Phase 2 — HASHI domain service

1. Extract/reuse narrow cleanup helpers from ConfigAdmin and Agent Move.
2. Implement preview with no mutations.
3. Implement journaled, idempotent deletion and cleanup-pending recovery.
4. Add path, lifecycle, config revision, delayed work and last-active guards.
5. Add focused unit tests.

### Phase 3 — HASHI API

1. Add authenticated admin routes.
2. Add capability advertisement and audit events.
3. Add API tests for auth, preview expiry, conflicts and idempotency.

### Phase 4 — Workbench server

1. Add thin proxy routes.
2. Preserve connection identity and upstream errors.
3. Refresh Agents only after authoritative completion.
4. Add server tests.

### Phase 5 — Workbench UI

1. Add `Advanced actions -> Delete Agent…` to the existing Manage menu.
2. Add preview dialog and exact-ID second confirmation.
3. Add blocked, pending, success and failure states in every supported locale.
4. Clean local UI state and navigate safely after success.
5. Test keyboard, screen reader, mobile and theme variants.

### Phase 6 — integrated verification

Use only disposable Agents and workspaces. Verify local and remote-gateway
connections, then adopt through the normal hot deployment path. Do not test by
deleting a real user Agent.

## 9. Focused validation matrix

Minimum required evidence:

- preview is read-only;
- wrong typed ID cannot commit;
- expired/stale preview cannot commit;
- recreated same-name Agent cannot be deleted by an old token;
- running, busy, delayed, moving and last-active Agents are blocked;
- external, shared, symlinked, junction and escaped paths are refused;
- shared secrets survive; Agent-only secrets and schedules are removed;
- config conflict changes nothing and is not retried blindly;
- config-committed/workspace-failed produces resumable `cleanup_pending`;
- repeated commit with one idempotency key returns one receipt;
- remote gateway does not expose admin credentials;
- Workbench removes stale selection/draft state and navigates safely;
- all themes/locales keep the danger action visually distinct without breaking
  menu dimensions or mobile layout;
- protected-Core check remains clean.

## 10. Explicit non-goals and anti-patterns

Do not implement any of these:

```text
Browser or Workbench server -> recursive filesystem delete
Workbench -> edit agents.json / tasks.json / secrets.json
Delete button -> existing config-only delete and claim workspace was removed
Delete -> reuse verified-move cleanup without a move journal
Browser -> send a workspace path
Two ordinary Yes buttons as the entire confirmation
Config conflict -> automatic full-operation retry
Cleanup failure -> silently report complete
Source change -> cold-restart protected Core
```

## 11. Decisions needed before implementation

Recommended defaults are:

1. **Conversation history:** archive and hide; do not permanently erase.
2. **Workspace recovery:** quarantine for seven days, then purge.
3. **Running Agent:** refuse deletion and ask the user to stop/deactivate it;
   do not force-cancel active work.

If the product instead requires a privacy-grade permanent purge or automatic
force-stop, record that as a separate explicit behavior decision because it
materially expands authority and failure handling.
