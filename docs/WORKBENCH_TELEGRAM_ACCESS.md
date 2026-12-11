# Telegram user management: Workbench contract

Workbench prepares controls for two sets of numeric Telegram user IDs: global
users, who may access every Agent, and additional users scoped to the selected
Agent. Agent-scoped users can chat and answer conversation prompts; command
features are for global users. Each user must first start the Bot in Telegram.
These settings govern direct Bot access, not the Agent's own tools or memory.
Bot Token and user IDs are independent settings with separate save actions.

In Manage Agents → Telegram, **Remove Token and disconnect** removes the
selected Agent's local credential and stops its connector, even if the token
is invalid. Shared references cannot be removed through a single Agent.
This leaves the Telegram account authorization settings in place. The action
removes the local token; use BotFather for Telegram-side revocation. The
[operator walkthrough](USER_GUIDE.md#telegram) covers the entry and outcomes.

The Token input remains visible before any user ID exists; saving a verified
Token never grants Telegram access. Either input order is supported. The first
authorized user completes pending exact-Agent activation for saved Tokens.
The connection is shown as ready only when an authorized user and both transport
directions are available; users still need to start the Bot and send a message.
The same user can occur in both sets; removing the Agent-scoped entry
cannot revoke access granted globally. The configured primary user is shown but
cannot be removed through this control.

Changing access requires `management_supported: true` with a valid,
Agent-bound revision and complete lists. Unsupported, missing, malformed,
or failed responses show an unavailable or error state with a retry action;
they never enable management using stale data. Requests are bound to the
selected HASHI connection, and IDs are not included in Workbench diagnostics.
A stale or uncertain write is never retried automatically; the user must
reload the current state.

Compatible HASHI builds implement `GET /api/admin/agents/{agent}/telegram-access`
and `PUT` on the same path. A successful response contains `agent_id`,
`revision` (64 lowercase hexadecimal characters), `primary_user_id` (a
canonical decimal string or null), `global_user_ids`, and `agent_user_ids`.
PUT carries `expected_revision`, `scope` (`global` or `agent`), `action`
(`add` or `remove`), and `user_id`. The first global user may establish the
primary user when none exists, while preserving the existing PAO owner scope.
All changes require the existing management authorization.

HASHI advertises management for a selected Agent while its Worker supports the
policy. Global changes are available only while all affected Workers are
compatible; the separate `global_management_supported` flag controls those
buttons without disabling Agent-local changes. Earlier compatible responses
without the flag already required the global gate and are treated as supported.
New scoped grants are stored separately from legacy allowlists. Existing legacy
users keep their previous access until explicitly removed.

The candidate has isolated React, proxy, browser and HASHI checks. The user
reports that earlier Telegram live testing passed; this later availability
correction has not been live-tested or confirmed in production.
