# L1 approval popup

The current L1/L2 presentation contract is [L2 approval presentation](l2-approval-presentation.md). It supersedes the automatic opening and positional button layout below; this document retains the original L1 acceptance context.

The user asked for a simple permission prompt: the Agent needs access, a popup appears, and one click approves once, for this task, for a displayed duration, or denies. Personal L1 treats that click as the user's decision. It does not add another login prompt.

The frontend discovers pending requests through the selected connection and exact Agent/Session/generation. It renders existing server-issued command actions, never creates a lease or interprets ordinary answers as authorization. Closing the popup defers the choice; the pending indicator reopens it. A lost decision response locks buttons until status is refreshed. Old connection or Session responses cannot replace the current prompt.

HASHI owns request revisions, exact scopes, durations, final decisions, original operation continuation, expiry and duplicate protection. The existing Remote authentication and connection guards remain in use. This is personal cooperative L1; it does not change governed or L2 identity policy.

Implementation is integrated in the existing non-production Workbench checkout. Release adoption uses one complete committed source version; production Workbench source and running services are unchanged during development. Earlier full-source archive previews remain historical evidence, not the integrated release candidate. The existing build-identity writer uses the server-owned HASHI_WORKBENCH_UI_DIR when an isolated UI output is configured, so validation does not replace the shared non-production page assets. Tests cover actual React rendering/clicks, no default approval, double clicks, deferral, a lost reply and a Session switch. Actual frontend/live acceptance is recorded separately.

## Theme integration

The permission dialog inherits the nearest owning Simple or Workbench theme instead of rendering under the unthemed document body. Surfaces, foregrounds, borders, overlays, focus indicators, typography and spacing use existing design-system tokens. The server owns action order and opaque action IDs; presentation groups the existing once/task choices, durations and denial without introducing a new decision path. Only one card heading is displayed.

Theme inheritance has a focused red/green regression. A bounded browser visual check renders the actual SimpleMode and PermissionPrompt components with an explicitly labelled sample request. It verifies all 12 Workbench themes and all 3 Simple themes at 1120, 390 and 320 px, plus a live theme switch while the popup remains open. It verifies readable text contrast, touch target sizes, no horizontal overflow and zero submitted decisions. These screenshots are component previews, not a new live permission grant or a production release claim. The previous real-Workbench click acceptance remains separately recorded.
