# Simple Session presentation follow-up

Accepted behavior: each opening of Simple on desktop or mobile starts a clean
new conversation. Older topics are selected explicitly. The transcript,
draft text/attachments and Run presentation must stay within that Session.

## Ownership and cause

Frontend Connectors own this Workbench presentation change. HASHI PAO remains
the authoritative owner of Sessions and Runs in Functions. No backend or
protected Core source changes are required.

The new sidebar selected a canonical Session, but `SimpleLayout` still passed
the full Agent timeline to `AgentPanel`. The shared runtime intentionally
preserves canonical historical messages across Session switches for traditional
Workbench, explaining why previous topics accumulated in Simple. Composer
storage also used the Agent identity rather than the selected Session.

The shared `[role=dialog]` rule overrode the Simple modal background with
`--ui-surface-card`, which Simple set to transparent. Actual Chromium computed
the rename panel background as `rgba(0, 0, 0, 0)`.

## Changes

- Start a canonical new Session once per opening (including reload and layout
  reentry); effect replay and ordinary rerenders do not create duplicate Sessions.
- Select through existing `/use` control semantics, preserving HASHI busy and
  engine reset checks. Confirm the selected Session from its canonical transcript
  before enabling the composer. Outstanding earlier reads are fenced.
- Derive messages and request activity from the selected Session and Context
  generation. Do not replace or erase the traditional Agent timeline.
- Guard send, cancellation and commands against a stale Session before dispatch.
  Optimistic messages, command cards and local speech inherit their real Session.
- Use Session-specific local draft keys and v2 synchronized draft scopes. Existing
  v1 Agent scopes remain byte-for-byte compatible. Synchronized attachments must
  match the outgoing Session, as well as the Agent.
- Use opaque themed surfaces for dialogs, menus, inputs and mobile drawer;
  improve text/placeholder, control-border and send-icon contrast. Keep keyboard
  focus in the modal. Mobile quick-tool buttons no longer crowd the empty canvas.

## Verification

The focused new-opening React test failed before the fix (zero canonical creates
instead of one). The existing modal was inspected before correction in Chromium.
Focused checks cover strict Session filtering, missing provenance, other Context
generations, late replies, stale-send rejection before network dispatch, separate
draft storage and unchanged traditional history.

Native Windows acceptance now uses canonical historical messages, verifies
explicit Alpha/Beta switching without accumulated records, late Alpha replies,
clean reopening on desktop/mobile, opaque surfaces in all three palettes and
keyboard focus. It also retains existing native browser/companion acceptance.
Generated screenshots, service logs and transcripts remain ignored.

An unrelated runtime selector test also failed on the unchanged deployment
baseline. Its fixture omitted the canonical available-provider metadata and
asserted an obsolete bare-model label. It now supplies that metadata and verifies
the typed engine/provider/model selection while preserving identifier spelling.

Actual deployment results are recorded in the ignored adoption receipt. This
review distinguishes fixture/native checks from actual HASHI3 adoption and does
not claim a model call or real mobile-device acceptance that was not performed.

Completed offline gates: the existing UI regression suite passed 703 checks;
the focused controller/voice/draft integration set passed 69 checks, and the
affected server/attachment/readiness set passed 25 checks. Supported Node 22
production build and expanded native Windows acceptance passed. Native acceptance
includes mobile-width clean reopening and all three mobile drawer/modal themes.

Actual HASHI3 adoption exposed a closed, zero-button command menu attached to the
canonical `/use` acknowledgement. Unlike the original fixture, its menu object
was truthy despite having no controls, causing one navigation receipt to remain
in the fresh view. Simple now preserves command menus only when they contain
visible controls; the focused test reproduced this failure before correction.
Native acceptance now emits the same closed canonical receipt on Session
selection and asserts that the fresh conversation renders zero message cards.
