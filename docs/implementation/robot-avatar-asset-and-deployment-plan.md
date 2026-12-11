# HASHI Workbench Robot Avatar — Asset Prep & Deployment Plan

**Branch:** `robot-avatar`
**Baseline when prepared:** `main` at `931c651cfdbb9f2e69f007ea208c2845a0bbb22e`
**Status:** Implemented and merged into `main` on 2026-09-21.
**Approval:** The user authorized the `robot-avatar` work to be merged into Workbench `main`.
**Implementation:** Workbench-only bundled assets, avatar store/routes, client renderer, controls, and theme tokens; no HASHI runtime, Agent, session, or configuration changes.
**Verification:** `npm run test:server` (548 passing), `npm run test:ui-policy` (543 passing), and `npm run build` passed. An isolated loopback Workbench exercised agent reads, avatar allocation, mode changes, reset, and asset delivery against HASHI1, HASHI2, HASHI3, and HASHI4.
**Runtime adoption:** The existing Windows Workbench service was not restarted for this merge; it continues serving its prior source until normal service adoption.

> **FYI — Avatar Packs v2:** The default robot experience is retained and extended by the separately recorded [Avatar Packs v2 decision](avatar-packs-v2-20260921.md). It adds user-supplied portrait packs, mixed automatic allocation, and specific bundled-avatar selection without changing HASHI runtime state.

## 1. Goal

Add a small, low-risk avatar system to Workbench that fits the existing familiar chat layouts without redesigning HASHI runtime.

V1 behaviour:

1. New agents receive one bundled robot avatar automatically.
2. There are 20 bundled avatars.
3. Assignment is random without reuse inside a cycle; after all 20 are used, a new shuffled cycle starts.
4. Assignment is persisted so an agent keeps the same robot after restart/refresh.
5. User can upload a custom image.
6. User can reset back to the system robot.
7. User can choose initials instead of an image.
8. User can choose no avatar at all.
9. If an image cannot load, UI falls back to initials unless the user explicitly selected `none`.

This remains a Workbench presentation preference. Do **not** modify HASHI orchestration, `agent.md`, backend configuration, or HASHI `agents.json` for V1.

## 2. Prepared assets

Repository:

```text
public/avatars/robots/
  README.md
  manifest.json
  robot-01.webp
  ...
  robot-20.webp
```

Asset properties:

- 20 distinct robot / android / AI portraits.
- 96 × 96 WebP (2× source for the current ~48 CSS-pixel familiar-chat avatar slot).
- Designed for existing 40–64 CSS-pixel avatar slots.
- All 20 share a light, near-white background (sampled corner RGB ≈ `#F4F8FB`, luminance ≈ 247); robots differ in accent colour, silhouette and robot style for quick visual recognition.
- Circular-safe inset is applied at asset-prep time: content is scaled to ~85% and padded back to 96 × 96 with the sampled corner background, so the robot stays inside the circular slot (see §8).
- No text, logos or branded characters.
- `manifest.json` is the authoritative built-in pool. Runtime code should not separately hard-code 20 filenames.

## 3. Minimal avatar state

Keep the persistence model deliberately small:

```js
{
  version: 1,
  scopes: {
    "<connection-scope>": {
      cycle: {
        order: ["robot-07", "robot-02", "..."],
        cursor: 4,
        last_assigned: "robot-13"
      },
      agents: {
        "pmgr-1": {
          mode: "auto",          // auto | custom | initials | none
          system_avatar_id: "robot-07",
          custom_revision: null
        }
      }
    }
  }
}
```

Suggested storage:

```text
state/workbench/avatars/preferences.json
state/workbench/avatars/custom/<safe-scope-hash>/<safe-agent-id>.webp
```

Rules:

- Key by `connection scope` + `identityKey(agent)`. `identityKey(agent)` = the first non-empty of `agent.id`, then `agent.name`, trimmed — the same order `normalizeWorkbenchAgentIdentity` already implements. Never key by `displayName` / `display_name` (display-only).
- Rename stability: a display-name change never changes the key. A `name` change only changes the key when `name` is the fallback (agent has no `id`). Note: Workbench-configured agents currently have `id === name` (both derived from `agents.json` `name`), so renaming such an agent changes its key and may trigger a fresh auto-assignment; live HASHI agents with a stable `id` keep their robot across renames.
- Route/file safety: use `encodeURIComponent(identityKey)` for URL segments and a safe hash for custom-avatar filenames; never use raw `id`/`name` as a filesystem path.
- Keep `system_avatar_id` even while mode is `custom`, `initials` or `none`; reset returns to the same robot.
- Use atomic writes (`.tmp` + rename), following existing Workbench state-store patterns.
- Custom images are local user state, not Git-tracked assets.

## 4. Automatic assignment

Use a shuffled bag, not a fresh random pick for every agent.

1. Read the 20 IDs from the manifest.
2. For a scope with no cycle, shuffle all 20 once.
3. Assign the next ID to each previously unseen agent.
4. Persist immediately.
5. Do not reuse an ID until all 20 have been assigned in that cycle.
6. At exhaustion, reshuffle all 20 and start another cycle.
7. If practical, prevent the first ID of the new cycle from equalling the previous cycle's last assignment.

Do not change an existing assignment because agents are reordered, deactivated, or Workbench restarts. Rename behaviour follows the identity key in §3: a display-name rename keeps the same robot; a `name` rename keeps it only when the agent has a stable `id` (when `name` is the fallback key, a rename is a new identity and may be re-assigned).

## 5. UI semantics

Create one reusable component, e.g.:

```text
src/features/agent-avatar/AgentAvatar.jsx
```

Render priority:

```text
mode=custom   -> custom image -> initials on load error
mode=auto     -> bundled robot -> initials on load error
mode=initials -> current chatIdentityInitial(...)
mode=none     -> render no avatar slot
missing state -> auto-assign once, then render robot
```

Simple actions:

```text
Change photo…
Reset to robot
Use initials
No avatar
```

Behaviour:

- **Change photo…**: upload and switch to `custom`.
- **Reset to robot**: delete custom image, switch to `auto`, keep the stored `system_avatar_id`.
- **Use initials**: delete custom image, switch to `initials`.
- **No avatar**: delete custom image, switch to `none` and collapse the avatar slot.

No crop editor, animated avatar, remote URL avatar, Gravatar, or runtime AI generation in V1.

## 6. Server implementation

Suggested modules:

```text
server/agent_avatar_store.js
server/agent_avatar_store.test.js
server/agent_avatar_routes.js
server/agent_avatar_routes.test.js
```

The repo already has `multer` and `sharp`; use them rather than adding dependencies.

Upload constraints:

- JPEG, PNG or WebP only.
- Maximum 5 MB.
- Decode with `sharp`; do not trust extension/MIME alone.
- Auto-orient.
- Centre-cover to square.
- Resize to 96 × 96.
- Encode WebP around quality 80–84.
- Strip metadata by writing a fresh image.
- Never use the user filename as a filesystem path.

Suggested Workbench-local endpoints:

```text
GET  /api/agent-avatars
POST /api/agents/:agentId/avatar          # multipart field: avatar
POST /api/agents/:agentId/avatar/mode     # { mode: auto|initials|none }
GET  /api/agents/:agentId/avatar/custom
```

`:agentId` in these routes is `encodeURIComponent(identityKey(agent))` — the exact same normalized key used in the store (§3) and in the `GET /api/agent-avatars` response map, so route, store and UI can never disagree about which agent an avatar belongs to.

`GET /api/agent-avatars` returns small presentation state for the current connection scope:

```json
{
  "ok": true,
  "avatars": {
    "pmgr-1": {
      "mode": "auto",
      "system_avatar_id": "robot-07",
      "custom_revision": null
    }
  }
}
```

Keep these endpoints in the Workbench server. Do not proxy them to HASHI in V1.

## 7. Front-end integration

`ChatMode.jsx` already has the avatar slot and currently renders:

```jsx
<span className={`telegram-chat-avatar is-${state}`} aria-hidden="true">
  {chatIdentityInitial(rowDisplayName)}
</span>
```

Replace this later with `AgentAvatar`.

Likely implementation files:

```text
src/features/chat-mode/ChatMode.jsx
src/features/agent-registry/AgentRegistry.jsx
src/features/agent-registry/EditableAgentIdentity.jsx
src/design-system/patterns/chat-mode.css
src/features/agent-avatar/AgentAvatar.jsx
src/features/agent-avatar/avatarPolicy.js
src/features/agent-avatar/avatarClient.js
src/features/agent-avatar/*.test.js
server/index.js
server/agent_avatar_store.js
server/agent_avatar_routes.js
```

Do not put assignment logic inside `ChatMode.jsx`.

Do not add avatar fields to the roster schema. Roster remains presentation grouping only.

## 8. Theme behaviour

Preserve current familiar-chat layout. **Decided (final):** the avatar slot stays a full circle — not a rounded square — driven by the existing theme token `--ui-chat-avatar-radius` at `50%`. `AgentAvatar` renders the image with `border-radius: inherit` and does not hard-code a shape.

```css
.telegram-chat-avatar {
  overflow: hidden;
  background: var(--ui-chat-avatar-background);
}

.telegram-chat-avatar img {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: cover;
  border-radius: inherit;
}
```

Circular-slot crop rule: a `50%` slot clips the four corner regions (≈ the outer 14% along each diagonal). To stop that from eating the robot, the 20 bundled assets are pre-inset at asset-prep time — content scaled to ~85% and padded back to 96 × 96 with the sampled corner background — so the robot stays inside the inscribed circle. Objective before/after metric (foreground pixels outside the inscribed circle): 8.9–22.3% before → ≤ 6.8% after (≤ 1.5% for 17/20). **Decided (final):** keep these 20 pre-inset assets as-is; do not re-render or regenerate them.

Light-theme visibility: the bundled assets are light, near-white, so a light theme needs a hairline ring, not a change of asset. **Decided (final):** introduce a dedicated design token `--ui-chat-avatar-ring` that defaults to `var(--ui-border-normal)`, and reference it from `AgentAvatar` so light/dark stay in sync:

```css
.telegram-chat-avatar img {
  box-shadow: inset 0 0 0 1px var(--ui-chat-avatar-ring);
}
```

`--ui-chat-avatar-ring` is added to the design-token layer with a default of `var(--ui-border-normal)`; the component does not hard-code a fallback colour.

`mode=none` must remove the slot rather than show an empty circle.

Themes that currently hide `.telegram-chat-avatar` remain unchanged.

Keep runtime status separate. The current green/yellow/red status dot stays near the name; do not overlay it onto the avatar in V1.

## 9. Failure behaviour

Never show a broken-image icon.

- Missing built-in asset -> initials.
- Missing/corrupt custom image -> initials + log failure.
- Preferences temporarily unavailable -> initials until state is available; auto assignment can retry.
- Explicit `none` -> no avatar and no initials placeholder.
- Do not block the chat list while avatar state loads.

## 10. Observability

Follow existing Workbench logging conventions. Suggested events:

```text
avatar.auto_assigned
avatar.custom_uploaded
avatar.mode_changed
avatar.custom_removed
avatar.load_failed
avatar.store_write_failed
```

Never log image bytes, image contents, or original upload filenames.

## 11. Required tests

### Assets
- Manifest parses.
- Exactly 20 unique IDs.
- Every manifest file exists.
- Every built-in file decodes as WebP at 96 × 96.
- Every built-in file has a light, near-white corner background and a non-trivial foreground (light-background contract).
- Every built-in file's foreground outside the inscribed circle is ≈ 0 (post-inset), and materially below the pre-inset value.

### Assignment/store
- First 20 new agents in one scope receive 20 unique IDs.
- Agent 21 begins a new cycle.
- Assignment survives store reload.
- Same agent ID in two scopes does not collide.
- Display-name changes do not change avatar.
- Corrupt preference file fails safely.
- Atomic write path is covered.

### Upload
- JPEG/PNG/WebP accepted.
- Oversize upload rejected.
- Invalid image rejected by decoder.
- Output is 96 × 96 WebP.
- Metadata is removed.
- Replacement/removal is safe.

### UI
- `auto`, `custom`, `initials`, `none` render correctly.
- Built-in/custom image error falls back to initials.
- `none` collapses the avatar slot.
- Reset returns to the same robot.
- Chat list remains clickable and scroll behaviour is unchanged.
- Mobile familiar-chat layout remains aligned.
- Light/dark familiar themes remain readable.

### Regression
Run at minimum:

```text
npm run test:server
npm run test:ui-policy
npm run build
```

Then smoke-test desktop and iPhone/mobile layout.

## 12. Deployment order

**Completion record (2026-09-21):** The implementation was merged after the listed automated gates and the isolated live compatibility check above. The steps remain as the implementation and future rollback reference.

1. Land assets + this plan on `robot-avatar` only.
2. Pull branch locally and inspect the 20 files at actual avatar size.
3. Implement store + non-repeating assignment policy and tests.
4. Implement upload/mode routes and tests.
5. Implement `AgentAvatar` and chat-list integration.
6. Add Change / Reset / Initials / None actions in identity/details UI.
7. Run automated tests and build.
8. Run desktop + mobile smoke tests.
9. Merge to `main` only after local validation.

Rollback is simple: because avatars are presentation-only, reverting the feature restores the current initials UI without affecting HASHI agents, prompts, sessions, or conversations.

## 13. V1 non-goals

Do not add:

- HASHI runtime changes.
- Agent prompt/config changes.
- Cloud/account avatar sync.
- URL avatars.
- Animated avatars.
- Runtime image generation.
- Face recognition.
- Complex crop/edit UI.
- Avatar-based permissions/security semantics.

The avatar is presentation only.
