# Telegram activation feedback

Workbench projects HASHI-owned credentials, connection facts and PAO lifecycle
operations. It never reads a token back, creates a Telegram receiver, forces
mirroring or independently restarts an Agent.

The credential proxy preserves only known activation states, boolean receive
and send facts, and bounded safe error codes. A two-way ready flag requires a
configured user and both directions with a connected state. Saved credentials,
Bot verification, outbound-only availability and accepted activation never
establish two-way readiness. Older backends remain explicitly unverified.

## Busy continuation and explicit activation

HASHI Functions retains a credential-free, exact-Agent wait for up to 15
minutes when that Agent is busy. It checks current saved revision, creation
identity, stop epoch and activity before using the existing PAO Worker switch.
The page need not stay open. A saved revision change, recreation, stopping,
unknown activity, expiry or Functions shutdown ends the old wait. Shutdown
does not recover the wait automatically on restart.

The proxy retains `activation_required=agent_idle`, `activation_waiting`,
`activation_retry_allowed`, `activation_lifecycle_id` and a bounded opaque
`activation_operation_id`. The dialog distinguishes waiting, expiry, accepted
activation and actual connection. While open it reads current status without
overwriting a pending mirror choice; reads stop on close and connection change.

The explicit **Activate saved connection** button posts only the observed
`expected_revision` and `expected_lifecycle_id` to the selected connection's
`/api/agents/{agent}/telegram-activation`. HASHI authenticates management and
checks both bindings. It accepts no token and never starts a stopped Agent.
An existing accepted intent or unknown acknowledgement is not resubmitted.
Only a pre-admission busy result with no durable receipt may auto-retry.
A durable target-busy receipt ends that attempt and requires explicit recovery.

New backends expose the retry control after expiry or a known failed attempt.
An uncertain activation response disables retry until the fenced status is
refreshed; it never triggers another token PUT. Legacy backends without these
fields, and older Workers without a creation identity, retain the existing
exact-Agent idle restart guidance. Activation bodies are always excluded from
browser/upstream diagnostic content capture, including rejected malformed
bodies; private fields cannot opt in through diagnostics.

Credential save timeout, server error or unusable response still disables
another token submission until status is refreshed. Saving and adoption remain
separate outcomes. English, Japanese, Simplified Chinese and Traditional
Chinese carry the waiting, expiry, activation and uncertainty wording.

Regression coverage includes busy-to-idle adoption, binding changes, shutdown,
expiry, concurrent/read-only recovery, durable/unknown receipt isolation and
token-free activation. Proxy checks retain safe status and strip private fields;
rendered checks observe automatic status updates and count one credential PUT.
Offline checks do not establish real Telegram identity, two-way delivery,
physical-device behavior or production adoption.
