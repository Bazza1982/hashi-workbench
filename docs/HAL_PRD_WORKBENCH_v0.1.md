# HAL Canvas + Kasumi Retirement PRD — Workbench

> Design and delivery record. For operations on current main see
> [Canvas and HAL](CANVAS_HAL.md) and
> [retired features](RELEASE_NOTES.md#retired-and-replaced).
**Version:** 0.1 | **Date:** 2026-11-23 | **Status:** design + staged implementation, NOT released
**Authoritative HAL grammar:** [HAL_SPEC_v0.1.md](HAL_SPEC_v0.1.md), authored by HASHI project owner.
**Paired HASHI branch:** `feat/hal-runtime-v01-20261123`, PRD `docs/HAL_PRD_HASHI_v0.1.md`.

## Product decision
Canvas is the single workflow-authoring surface. HAL is a **standard, optional workflow block** under 工作流构件 / Workflow blocks, alongside Task, Result, Artefact and Approval. HAL scripts are authored in the existing **Inspector** when the block is selected. No standalone HEA panel, banner, permanent half-screen IF–THEN form, fixed layout expansion or competing rule editor. A user who never adds HAL sees no extra workspace occupancy, startup work or lost existing features.

Workbench is **editor/viewer**, not the authoritative parser or event executor. HASHI hosts deterministic HAL grammar and activated runtime. Workbench must save/render/edit Canvas documents offline without HASHI. HAL activation/status is a separate optional remote capability; no cross-dependency on the HASHI Agent lifecycle for basic Canvas, Remote Desktop, Control Panel, Settings, files or other unrelated services.

## Current code inventory (verified at 2026-11-23 main)
- `src/features/canvas-mode/CanvasMode.jsx`: `automationOpen` + `hea-launcher` + `EventAutomationPanel` render a separate IF–THEN form ABOVE Canvas. Remove as a product UI, not relocate into a modal.
- `src/features/canvas-mode/EventAutomationPanel.jsx`: legacy HEA form; retire after data migration. HEA backend `server/event_automations.js`, `hea_store.js`, `hea_engine.js` contains valuable reliability semantics. Do not randomly remove active rules/data.
- Canvas node registration: `CanvasMode.jsx` `NODE_TYPES`, `CanvasNodes.jsx`, `CanvasNodeShelf.jsx`, `CanvasInspector.jsx`, `CanvasIcon.jsx`, `canvasText.js`, server `canvas_store.js` `NODE_TYPES`, Canvas portability/Bluebox/source/export tests. Adding a button only is insufficient; saved `hal` nodes must round-trip through APIs, history, undo/redo, import/export.
- Current Kasumi in Canvas: `CanvasNodeShelf.jsx` creates WORDO/Nexcel and Office imports; `CanvasMode.jsx` mounts `KasumiEditorDialog`, `CanvasOfficeImportDialog`, `CanvasWordImportDialog` and manages artefact edit/import callbacks; `CanvasInspector.jsx` exposes Kasumi artefact operations. `server/artefact_routes.js` and `kasumi/` may support **other consumers**. Do not delete shared assets blindly.
- `server/workflow_package.js` currently defines executable types `task`, `approval`; HAL runtime workflow and existing Canvas compiled Nagare-style workflow are not automatically equivalent. Make this boundary explicit in UI: storing a HAL node is not proof the whole Canvas graph is executable.

## Requirements — HAL Canvas
**W-HAL-1: zero footprint until used.** Remove fixed `hea-launcher` and half-screen `EventAutomationPanel` surface. A single HAL button in standard workflow shelf. No extra permanent panel, floating strip or redundant global menu.

**W-HAL-2: native node lifecycle.** Stable type `hal` with saved text, ID, title, position, edges; native add/drag/select/delete/copy/undo/redo/Bluebox/import/export compatibility or explicit honest rejection where unsupported. Preview is compact (name and first script line), not a textarea occupying Canvas. Store script as a node property under existing Canvas document schema, with length and Unicode limits; data must not vanish on server normalization.

**W-HAL-3: contextual authoring.** Selected HAL node uses existing resizable/closable Inspector with a multiline text editor, no prompt-target dropdown (HAL grammar handles this). Accept code with `@agent_any`, `@agent_trigger`, `#turn_finish`, `$prompt`, `.`/`;`. Editor should not interpret grammar with a competing JS parser. Optional syntax coloring/help must remain lightweight; never add a second workflow builder.

**W-HAL-4: HASHI is optional.** Save HAL source locally even when offline. Display a non-blocking availability hint on the selected HAL node, not a global disabled UI. Activation validates through HASHI; if unavailable, save succeeds but enable/status reports *not running* and action stays uncommitted. Never claim fake success. Ordinary Canvas functions retain offline behavior.

**W-HAL-5: single active executor.** Workbench may send source/revision, activation request and fetch runtime status using existing HMAC Remote routing. Do not run its own HAL script/event subscriptions. Retire legacy HEA editor with explicit migration of existing rules and receipts, without silently enabling a duplicate engine.

If a Canvas route save times out, receives an upstream failure, or loses
its response body, read back the bound rule. Workbench may finish enabling it
when HAL confirms both the saved revision and the save ID. A later save keeps
its own enable state. When an older HAL cannot identify the write, show the
unconfirmed result so the user can inspect the rule and enable it if intended.

**W-HAL-6: visualization is derivative.** If HASHI can return a parsed AST, show an optional compact workflow summary *inside the selected node/Inspector*. No demand for separate visual IF–THEN canvas overlay or one ReactFlow node per token. No extra UI for future vocabulary until owner approves new grammar.

**W-HAL-7: native Canvas interactions remain stable.** Task/Result/Artefact/Approval/Agent/Note/Group creation unchanged. HAL does not impose a new login, permission mode, readiness check, default-off global switch, background polling or UI wait on the whole Canvas.

**W-HAL-8: localization and PIT.** Respect existing English, Japanese, Simplified and Traditional Chinese translations. Clear diagnostics in editor where practical; avoid expanding to 10 locales if repo intentionally has fallback. Measure actual viewport at 1920x1080, 1366x768, mobile; compare before/after useable Canvas area.

### Cross-device Canvas and multi-instance HAL
The selected HASHI connection affects runtime actions only. Canvas browsing,
creation, editing and persistence use the Workbench installation even if no
HASHI is connected. One saved HAL rule has one owning HASHI instance. It can
dispatch a prompt to a named, authenticated peer and wait for the matching
terminal Run there. The Canvas inspector reads execution and per-step
receipts from the rule's owning instance even when the selected connection is
unavailable or absent. Workbench resolves configured aliases by verifying the
HASHI instance identity. Receipts identify the step's target instance and its
Run correlation key.

## Requirements — completely retire Kasumi FROM CANVAS
**W-KAS-1:** No Kasumi resources shelf, WORDO/Nexcel create/import controls, embedded Kasumi editor, Kasumi-only Canvas workflow, Kasumi-specific inspector actions, modal, tooltips, unused Canvas hooks/styles or help instructions.
**W-KAS-2:** Sweep all Canvas-owned UI/services/tests/docs/imports: `CanvasNodeShelf.jsx`, `CanvasMode.jsx`, `CanvasInspector.jsx`, `KasumiEditorDialog.jsx`, `CanvasOfficeImportDialog.jsx`, `CanvasWordImportDialog.jsx`, route usage, CSS, public docs, tests and translations. Remove orphaned code **only after call graph confirmation**.
**W-KAS-3:** Generic Canvas Artefact/Result/Task nodes stay: they are not inherently Kasumi. No accidental deletion of shared Office/Word/Excel services used outside Canvas, or the main `kasumi/` source without product-wide deprecation approval. Distinguish Canvas retirement from repository-wide Kasumi removal.
**W-KAS-4:** User-owned pre-existing Kasumi artefacts/Canvas saved data must not be destroyed. Inventory existing reference types and expose a documented *non-Canvas export/read-only migration route* before removing create/edit UI; preserve stored bytes. Do not silently convert WORDO/Nexcel to DOCX/XLSX. If compatible external export cannot be confirmed, stop the destructive part and report the blocker.
**W-KAS-5:** Existing generic Canvas artifacts and office file attachments must still be represented correctly. Ensure removing Kasumi UI doesn't break established Canvas storage, Bluebox, workflow packages, import/export or document sync.
**W-KAS-6:** Remove stale Kasumi-specific Canvas tests and update relevant behavior tests; do not delete tests just to make them green. Update `AGENTS.md` / README architecture claims reflecting intended Canvas removal, while retaining statements about still-supported non-Canvas consumers when true.

### Inspector saves and execution history

An online save reports success after both the HASHI draft and its Canvas
binding are committed. Retrying an incomplete initial binding reuses the
draft for the same Canvas node. The open Inspector refreshes the bound rule's
own executions every five seconds and retains the last successful list during
temporary read failures.

## Exact engineering boundaries
- HASHI HAL parser/executor is truth. Workbench holds editable draft and revision metadata only; no local interpret-and-execute fallback when HASHI absent.
- Legacy HEA run receipts and idempotency keys are durable user data. Keep backend for migration/compatibility until last enabled rule is explicitly handled; prevent duplicate dispatch via HAL+HEA.
- Treat specific Agent readiness only as a *node-specific operational capability*. No global disable of Canvas, Remote Desktop, Control Panel or Settings when HASHI/Agent is offline. This is mandatory Stupid Dependencies PIT.
- HAL can be in a Canvas even if current connection points elsewhere: never silently retarget an activated script. Saving offline must not change ownership or activation.
- Commands such as `/hashideploy`, `#reboot_ok`, `#turn_commentary` are grammar examples; show unsupported/unknown when HASHI lacks their event/command implementation.

## Delivery plan and acceptance
### Stage 0 — baseline + documentation
Record `main` SHA, current HEA/Kasumi ownership, normative spec and this PRD. Branch only; no production change.
### Stage 1 — UI structure, no execution
Remove independent HEA panel. Add HAL block, save/edit/undo/load roundtrip, compact Inspector. Workbench remains 100% usable with HASHI disconnected; HAL marked unexecuted. Verify Canvas node type schema, export/import and translations.
### Stage 2 — HASHI API integration
Author-only grammar validation via HASHI, opt-in enable/disable, run/status/errors; version-aware updates. No Workbench event polling/scheduler other than user-requested status refresh. Existing HEA migration gate needed.
### Stage 3 — Canvas Kasumi retirement
Inventory actual Kasumi usages, non-Canvas dependencies and stored docs first. Remove Canvas-specific UI and dead code, update docs/tests/locales; preserve existing content through non-Canvas access/export until explicitly migrated.
### Stage 4 — isolated E2E and rollback
Test in independent HASHI + Workbench services with isolated ports/data. Browser desktop/mobile screenshot and human click paths; event->HAL node action, wildcard binding, script persistence, restart/no browser, two concurrent Agents, disabled/no-HASHI behavior. Check stale HEA rules and saved Kasumi docs. Stop on unsupported source events rather than fake-success simulation.

## Acceptance / PIT exit
- With zero HAL nodes, Canvas screenshot has **no new visible HAL footprint** and no IF–THEN panel. Workspace height fully restored.
- Add HAL node with one click, edit script in Inspector only, save, reload, connect and delete; no loss of script; graceful offline editing.
- Existing Canvas Task, Result, Artifact, Approval, Remote Desktop, settings and file tools work even if HASHI/HAL/Agent unavailable.
- No duplicate active engine for migrated rule. No phantom deployment or reboot success.
- No Kasumi widgets, Kasumi dialogs or dead Canvas imports remain; **no user document deleted** and remaining non-Canvas consumers still function.
- Actual browser screenshots, tests, contract/compatibility results and list of intentionally unsupported v0.1 grammar features posted to Draft PR.
- **Do not merge or deploy production, do not touch HASHI4** until review + separate approval.
