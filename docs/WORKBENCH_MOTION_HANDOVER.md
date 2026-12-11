# Workbench motion branch handover

Branch: `feature-app-motion`

Purpose: add restrained, visible app-like motion without changing HASHI runtime, chat semantics, scrolling ownership or layout structure.

## Motion language

- **Phone / compact:** hierarchical push/pop for list → chat → details; peer tab changes use a short fade/scale.
- **iPad / regular:** sidebar remains visually stable; the detail pane gets a short horizontal settle when the selected conversation changes; peer sections use a restrained fade.
- **Desktop / wide:** no phone-style sliding. Layout changes keep a short content fade/settle, while selected conversation changes use a very small vertical fade.
- **Menus / overlays:** short scale/fade entrance from the triggering area.
- **Buttons:** immediate press feedback remains short; long chat rows use pressed background rather than shrinking the whole row.
- **Reduced motion:** directional movement and scale are disabled.

## Important boundaries

- Do not animate `scrollTop`, VisualViewport height/top, streaming message height, Canvas geometry or textarea keyboard following.
- Do not remount ChatMode / AgentPanel merely to replay an animation.
- Animation must never delay send, stop, recording or navigation state updates.
- Existing browser Back/Forward and deep links remain authoritative.

## Local verification

Run:

```bash
npm run test:ui-policy
npm run build
npm run dev
```

Then verify:

1. iPhone / compact: chat list → chat slides in gently from the right; Back feels opposite; bottom-tab changes feel like peer switching, not deeper navigation.
2. iPad / regular: selecting another agent animates only the detail pane; the left list/rail should not slide around.
3. Desktop / wide: changing agents is a tiny fade/settle, not a phone push animation.
4. Simple and attachment menus visibly appear without flashy bounce.
5. Rapid repeated taps do not queue stale animations.
6. Keyboard open/close and long transcript scrolling remain unaffected.
7. Enable OS “Reduce Motion” and confirm movement is removed.


## Implemented technical shape

- Compact navigation classifies each route change as `detail` or `switch`, with `forward`, `back` or `switch` direction.
- On supported phone browsers, same-document View Transitions animate the old and new content snapshots while leaving the bottom navigation outside the moving surface. Hidden or prerendered documents bypass View Transitions and commit navigation immediately, because a background snapshot callback is not guaranteed to run.
- Browsers without View Transitions use the CSS entry-animation fallback.
- iPad/regular and desktop/wide conversation changes animate the existing `.telegram-main` node with the Web Animations API; ChatMode and AgentPanel are not remounted for motion.
- Popovers, attachment menus, search surfaces, modal surfaces, image viewer entry, and Simple's first conversation receive short entrance motion.
- Long chat rows use pressed background feedback instead of shrinking the whole row.
- No animation is attached to `scrollTop`, VisualViewport measurements, textarea height, streaming content height, or Canvas geometry.

## Expected local tuning

The current values are intentionally conservative. After real iPhone/iPad testing, tune distance and duration before adding any new motion type. Prefer changing the existing keyframes/tokens rather than introducing another animation system.
