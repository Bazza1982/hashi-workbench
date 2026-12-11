# User Profile v1

## Approval

- Approved product shape: desktop User Profile inside roster/workspace mode; iPhone and iPad User Profile inside Settings.
- v1 fields: Display name and Avatar.
- Avatar choices reuse the public Workbench avatar manifest while keeping user profile state separate from Agent avatar state.
- Profile metadata is presentation-only. It does not enter PCM, permissions, command authority, or the typed envelope authority fields.

## Implementation

- Owner: Frontend Connector.
- Layer: Workbench server and client presentation/state.
- User Profile state is stored in the Workbench state directory with revision-based conflict protection.
- Bundled avatars and uploaded photos are served through separate, no-store profile routes; uploaded photos are decoded to WebP before storage.
- User message bubbles use the profile display name and avatar without changing message identity or routing.
- The profile card uses a compact identity/editor layout on desktop: the current avatar and display name stay together, while name editing and avatar actions remain separate. The same card collapses to a single column for phone and tablet Settings.
- User Profile is a disclosure rather than a permanent content block: desktop exposes a compact entry in the Agent registry toolbar, while phone and tablet Settings expose a full-width entry beside Agent management. Both are closed by default and reveal the editor only on request.

## Verification

- Branch/instance: `main` / local HASHI Workbench service on port 5176.
- Focused User Profile tests: 11 passed.
- Full UI policy suite: 584 passed.
- Production build: passed.
- Live checks: `/api/user-profile` returned 200; the served avatar manifest contained 5 packs and 240 avatars after duplicate manifest entries were removed.
- Local visual checks: 1280px desktop registry and 390px mobile Settings both rendered the compact closed state; clicking each entry opened the editor without overflow.
- Protected HASHI Core check: passed; no HASHI instance was restarted.

## Follow-up boundary

Cross-platform profile projection (for example Telegram display metadata) remains a later protocol decision. v1 is Workbench-local presentation data only.
