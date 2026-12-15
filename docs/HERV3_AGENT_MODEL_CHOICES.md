# HERV3 Agent model choices

Existing Agents use the effective Provider/model/effort catalogue owned by HASHI for that Agent. The instance-wide creation catalogue is only for creation controls; it cannot expand an existing Agent's choices.

Workbench deliberately omits the full per-Agent backend catalogue from initial roster/config payloads and omits all selection grants from frequent runtime summaries. The initial projection now keeps only the effective HERV3 Provider choices inside the corresponding `allowedBackends` row. It copies public selection fields, excludes unrelated Engine catalogues and unknown fields, and does not alter HASHI's metadata. An absent, unconfirmed, or unavailable HERV3 catalogue produces no selectable Providers. The current selection remains visible when it cannot be qualified, with model switching disabled.

Some Workers report a legacy `her-v2` declaration alongside an effective `her-v3` catalogue or an active `her-v3` selection. When there is no canonical declaration, Workbench uses the canonical engine for that projected row and takes choices only from the effective per-Agent catalogue. This preserves fixed-role behavior for Agents outside HERV3.

The real AgentPanel uses these compact Agent-specific choices for both Provider/model and exact effort controls. Unavailable or disabled Providers cannot supply choices or effort fallbacks. Existing CLI model opt-ins and legacy fixed-role controls remain unchanged. Selection failures still reconcile to the applied runtime configuration and are never replayed automatically.

This consumer fix does not repair or widen legacy persisted permissions. A legacy configuration repair must recover its intended grants and retain the existing revision/owner checks; missing policy alone is not evidence of the intended models or Providers.

Validation includes initial/runtime projection boundaries, separate global and Agent model sets in the real React panel, absent/revoked/unavailable grants, exact empty effort lists, and existing creation and selection regressions.

## Compact provider identity on Hub

The provider map key selects the configured route. Its public `engine`
field retains the worker's engine name, falling back to the key only when
the engine is absent. A legacy engine selection can resolve to a single
eligible provider for that model. Ambiguous or revoked selections keep
the existing unavailable state. The compact projection never grants a model.

In a managed Hub panel, `hashi-deepseek-flash` displays as **DeepSeek Flash**.
Colliding labels retain the provider identifier to distinguish routes.
Standalone labels and serialized selection identifiers keep their existing
format. Test both the compact server projection in `server/agents.test.js`
and the rendered React selector on first load and reload in
`tests/runtime_provider_selection_browser.test.mjs`.
