# Agent gateway (cross-machine Agents, per-Agent credentials)

The Agent gateway is a second listener that lets an Agent running on another
machine drive Canvas and HAL in this Workbench. It exists because the browser
port is deliberately loopback-only: rather than widening that boundary, the
gateway opens one narrow door and authenticates it per Agent. It binds
loopback by default; reaching the network is a configuration step, not a
side effect.

## What it exposes

Base path: `https://<host>:<tls-port>/agent/v1` (or `http://...` only when
`HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT=1` is set on purpose).

| Path | Purpose |
| --- | --- |
| `/health` | Gateway identity, the verified principal and its authentication mode |
| `/canvas/agent/*` | Canvas-only Agent entry: read, grants, proposal with diff and risk, apply, ledger, handoff, source binding |
| `/mcp/tools/list`, `/mcp/tools/call`, `/mcp/resources/*`, `/mcp/prompts/*` | The full Minato MCP surface (canvas, workflow, operations, profiles) |
| `/canvases/*` | Canvas REST surface |
| `/canvas-agent/grants/*`, `/canvas-agent/proposals/*`, `/canvas-agent/sources/*` | Canvas agent grant, proposal, and source services |
| `/hal/*` | HAL status, rules, canvas activation and close, run inspection |

Everything else on the Workbench stays unreachable from this port: chat, logs,
settings, self-update and remote desktop are not mounted.

A per-Agent signature may only use `/health` and `/canvas/agent/*`. The other
Canvas and MCP mounts were written for the instance-wide shared token and check
neither an Agent's scope nor the owner's confirmation, so a signed request that
names them is refused with `agent_surface_restricted` — a read-scoped credential
cannot reach a write route it was never checked against.

## Authentication

Two credentials are understood, and they are not interchangeable.

### 1. Per-Agent signature (the Agent identity door)

The Agent holds its own token. The registry lives on the server, in
`HASHI_WORKBENCH_MINATO_CALLERS_JSON` (the same list the Minato bridge callers
use); `HASHI_WORKBENCH_AGENT_ACCESS_CALLERS_JSON` is still read as a fallback.
Each record is `{principal_type:"agent", principal_id, token, scopes}`.

Every request is signed with `hashi-shared-hmac-v1`:

```
X-Hashi-Auth-Scheme: hashi-shared-hmac-v1
X-Hashi-Agent-Id:    <agent id>
X-Hashi-Timestamp:   <unix seconds>
X-Hashi-Nonce:       <single-use value>
X-Hashi-Digest:      HMAC-SHA256(token, METHOD \n target \n agent-id \n timestamp \n nonce \n sha256(body))
```

The signature covers the method, the request target, the Agent id, the
timestamp, the nonce and the SHA-256 of the exact body bytes, so a signature
cannot be replayed, re-aimed at another path, or reused for a different body
inside the accepted window (5 minutes). Refusals are named, never blank:

| `error_code` | Meaning |
| --- | --- |
| `missing_credentials` | No signature and no shared token |
| `unknown_agent` | Agent id is not in the registry |
| `bad_signature` | Digest mismatch, wrong scheme, or malformed timestamp |
| `expired` | Timestamp outside the accepted window |
| `replay_detected` | This nonce+digture was already used |
| `agent_identity_unsigned` | `X-Hashi-Agent-Id` sent without a signature |
| `scope_denied` | Credential verified, but it lacks the scope for this action |

`X-Hashi-Agent-Id` on its own proves nothing: presenting it without a
signature is a refusal, not an audit label.

### 2. Shared token (legacy, instance-wide)

`HASHI_WORKBENCH_AGENT_TOKEN` still opens the gateway, sent as any of:

```
Authorization: Bearer <token>
X-Workbench-Token: <token>
X-Hashi-Caller-Token: <token>
```

Its Canvas identity is derived from the token (`gw-agent-<fingerprint>`), so it
answers "this instance-wide secret is calling", never "this Agent is calling".
It is no longer owner-equivalent by default — see Authority.

Either credential alone is enough to start the listener; with neither the
gateway does not start (`reason=credentials_missing`). A credential is only
accepted over a socket the deployer chose: HTTPS when a certificate is
configured, cleartext only when `HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT=1`.

## Authority

A verified Agent credential carries exactly the scopes the registry gives it;
`minatoCallerHasScope` is applied the same way it is on the local MCP surface.

- **A per-Agent signature reaches one surface.** `/canvas/agent/*` is the only
  mount that checks the credential's scope and the owner's confirmation on every
  action, so a signed Agent is confined to it (plus `/health`, which reports its
  own principal). The MCP, Canvas REST and HAL mounts were written for the
  instance-wide shared token and check neither; reaching them with a signature
  is refused with `agent_surface_restricted`.
- **Canvas grants mirror the credential.** The entry issues (or reuses) a
  `whole`-canvas grant whose operations are exactly the ones the credential's
  scopes cover — `canvas.read` becomes `read`, `canvas.propose` becomes
  `propose`, and so on; `*` or `canvas.owner` covers all seven. A read-only
  Agent therefore holds a read-only grant. The grant is issued only after the
  operation and the Canvas have passed their checks, so a refused request never
  changes grant state.
- **The owner's token is checked before the grant.** A proposal action's
  Canvas is the one the proposal belongs to — never the id a caller writes into
  the body. An apply is held to that Canvas, and its `confirmation_token` is
  verified by the proposal service itself before the entry writes any grant, so
  a well-formed but wrong token is refused with the grant store untouched.
- **Reads that name no Canvas mint nothing.** Listing its own grants, reading
  one operation receipt and reading its own audit trail create no grant. The
  earlier wrapper granted every Canvas on the instance for those calls.
- **Discovery from a cold start.** `GET /canvas/agent/canvases` is the one
  action whose point is the Canvas list: the Agent is granted the `discover`
  operation on every existing Canvas before the list is answered, so the first
  call from a brand-new Agent returns the real list instead of an empty one.
  Nothing wider than `discover` is handed out for it.
- **A self-issued grant may only narrow.** `POST /canvas/agent/grants` accepts
  operations that are the intersection of what the credential allows and what
  the Agent's own valid grants already cover. Asking for an operation it never
  held is refused with `CANVAS_PERMISSION_DENIED` and nothing is written.
  An issued subgraph backed by a node-scoped source keeps the nodes verified at
  issuance, even if the Canvas connections change. A dynamic subgraph requires
  whole-Canvas sources for all granted operations. Both the default and any
  requested expiry are bounded by the sources that cover those operations.
- **The shared token is not owner authority.** It keeps the `whole`-canvas
  grant, minus `apply`, unless `HASHI_WORKBENCH_AGENT_FULL_OWNER=1` is set.
- **Apply needs the owner's confirmation token** unless the credential is
  explicitly owner-scoped. `canvas.owner` in the Agent's scope list is the only
  way an Agent applies in the owner's place; holding every ordinary Canvas
  scope (including `*`) is not enough. This is the change from earlier
  releases, where `HASHI_WORKBENCH_AGENT_FULL_OWNER` defaulted to `1` and every
  gateway caller applied without a token.
- **HAL deploy.** `/hal/canvases/:canvasId/activate` is reachable with the
  shared token, so its holder can take a Canvas it just wrote and put it live.
  A per-Agent signature cannot: that mount does not check Agent scopes, so it is
  not one of the surfaces a signed Agent may use.
- **Audit.** Every cross-machine call — allowed, denied or failed — is written
  to the Canvas operation ledger with the Agent id, the action, the Canvas, the
  result and the time. A refused signature is written too, against the Agent id
  the caller claimed. A refused or failed apply also carries the `proposal_id`
  the request named, plus the Canvas when that proposal is the caller's own; a
  proposal belonging to another principal is named without disclosing its
  Canvas. `canvas_id` is always the verified target: when the request claimed a
  different Canvas, the claim is kept beside it as `declared_canvas_id` and
  never becomes the grant or ledger target. The retained Canvas mounts (`/canvases`, `/canvas-agent/*`) write a
  row for every shared-token call too, so a token-holder's write is as
  traceable as an Agent's. `GET /agent/v1/canvas/agent/audit/access` returns the
  calling Agent's own rows, newest first.

`HASHI_WORKBENCH_AGENT_FULL_OWNER=1` restores the old owner-equivalent
behaviour **for the shared-token credential only**, and only when an operator
asks for it explicitly. It cannot promote a per-Agent credential; grant that
Agent `canvas.owner` instead.

## Configuration

```ini
# Per-Agent credentials (preferred). Agents listed here sign their requests.
HASHI_WORKBENCH_MINATO_CALLERS_JSON=[{"principal_type":"agent","principal_id":"akane","token":"<long random>","scopes":["canvas.discover","canvas.read","canvas.propose","canvas.apply"]}]

# Loopback by default. Set another interface only when Agents live elsewhere.
HASHI_WORKBENCH_AGENT_HOST=127.0.0.1
HASHI_WORKBENCH_AGENT_PORT=5179

# Legacy shared token. Optional when per-Agent credentials are configured.
HASHI_WORKBENCH_AGENT_TOKEN=
HASHI_WORKBENCH_AGENT_PRINCIPAL=remote-agent
# Owner-equivalent authority for the shared-token path. Default 0.
HASHI_WORKBENCH_AGENT_FULL_OWNER=0

# TLS for the gateway. Set both files and credentials are accepted over
# HTTPS only. Set only one and the gateway refuses to start
# (reason=tls_configuration_incomplete) rather than quietly serving cleartext.
# Leave both unset and the gateway reuses the LAN HTTPS certificate when the
# Workbench LAN listener already has one.
HASHI_WORKBENCH_AGENT_TLS_CERT=
HASHI_WORKBENCH_AGENT_TLS_KEY=
HASHI_WORKBENCH_AGENT_TLS_PORT=5180

# Cleartext credential acceptance is opt-in. Default 0: with no certificate
# configured the gateway does not start at all
# (reason=transport_not_configured) instead of opening a LAN socket nobody
# asked for. Set 1 to run the gateway on plain HTTP — a deliberate choice,
# since these credentials grant whole-canvas and HAL authority.
HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT=0
```

On startup the log shows `workbench.agent_gateway.listening` with the host and
port that were really bound, or `workbench.agent_gateway.disabled` with the
reason. When certificates are configured it also logs
`workbench.agent_gateway.listening_https` on success, or
`workbench.agent_gateway.tls_unavailable` with an error code when the
certificate cannot be read or the port cannot be bound.

`/health` reports the verified principal and its authentication mode:

```json
{
  "ok": true,
  "principal": {
    "principal_type": "agent",
    "principal_id": "akane",
    "assurance": "authenticated_bridge",
    "scopes": ["canvas.apply", "canvas.propose", "canvas.read"],
    "authentication": "agent_signature"
  },
  "full_owner": false,
  "agent_credentials_configured": ["akane", "reader"]
}
```

`authentication` is `agent_signature` or `shared_token`; `full_owner` only ever
describes the shared-token path.

## Example

```bash
# Signed, per-Agent request. The digest is over the exact body bytes.
curl -s https://workbench-host:5180/agent/v1/canvas/agent/canvases/canvas-1 \
  -H "X-Hashi-Auth-Scheme: hashi-shared-hmac-v1" \
  -H "X-Hashi-Agent-Id: akane" \
  -H "X-Hashi-Timestamp: $(date +%s)" \
  -H "X-Hashi-Nonce: $(openssl rand -hex 16)" \
  -H "X-Hashi-Digest: <hmac>"
```

A typical automation pass on `/canvas/agent`: read the Canvas → propose (the
response carries the diff and the risk) → apply with the owner's
`confirmation_token` → `POST /agent/v1/hal/canvases/<id>/activate`. The
`confirmation_token` is minted for the owner and is never returned to an Agent
by the API; an Agent applies without it only when its credential carries
`canvas.owner`.

## Scope of trust

A per-Agent credential grants exactly that Agent's scopes; keep the registry on
the server, rotate a token when an Agent is retired, and keep the port on a
network segment you trust. The shared token is instance-wide and worth more
than the certificate a cleartext listener would save, which is why cleartext is
never on by default and why it no longer carries owner authority unless an
operator says so.
