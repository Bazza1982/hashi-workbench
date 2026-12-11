# Workbench Canvas and HAL

[User guide](USER_GUIDE.md) · [Workbench architecture](ARCHITECTURE.md) ·
[HASHI HAL runtime](https://github.com/Bazza1982/HASHI/blob/main/docs/HAL_RUNTIME_v0.1.md)

## Save and resume a Canvas

Use **Canvas** in the layout selector or the mobile navigation. The
Workbench installation owns Canvas documents and their saved revisions.
When you open Canvas from another browser or device on the same Workbench,
it resumes the last explicitly opened document. A device already editing a
different open document keeps it open.

Saved changes update other connected views. If another device saved first,
Workbench preserves your local inspector edits, including edits to a node
that was removed remotely. Review the current revision or save your draft
as a copy. A failed reload leaves recovery available until Workbench can
read the current document. Changing the active HASHI instance does not move
or erase the Canvas.

Canvas authoring and saving work without HASHI. Execution, Agent handoff and
rule management require the appropriate verified runtime. File Share
references, generic Task/Result/Artefact/Approval blocks, and scoped project
workflows remain supported. The embedded Kasumi Canvas editor and the
WORDO/Nexcel creation and import actions were removed. Existing artefacts
remain readable and exportable; see [retirements](RELEASE_NOTES.md#retired-and-replaced).

## Author and run a HAL rule

1. Add **HAL** from the Workflow blocks shelf and select that block to open
   the Inspector.
2. Select the verified HASHI connection you want to own this rule. Enter a
   script and choose **Validate**. Review syntax and event availability.
3. Save the rule to HASHI and confirm the Canvas binding. Saving the local
   Canvas document and saving the runtime rule are separate operations.
   A missing runtime revision or failed Canvas binding is shown as an error.
   Retry from the same block after resolving it.
4. **Enable** the saved rule explicitly. Before you expect it to run, check
   that the Canvas binding is confirmed for the node you meant, and that this
   Canvas is open and the active one. Enabling alone does not dispatch: opening
   or activating a Canvas is what confirms the saved node-to-rule pairs, and
   HASHI dispatches only the rules of the active Canvas. Open **Recent runs** and expand an
   execution for per-step receipts. Use **Disable** on the owning instance
   when you want to stop new triggers.

```text
if @builder #turn_finish then @reviewer $prompt "Review the completed change.".
```

Replace the example Agent names with configured ones. HASHI runs the rule
and stores the receipts. A destination such as `@reviewer@peer-instance`
uses a verified trusted peer. It is a prompt target; the saved rule stays
bound to its original instance. The Inspector can show receipts from that
owner through a verified route even when the active Chat connection differs.
A missing route is shown as unavailable. Cached run results can remain visible
while an update is being retried.

## Move a prompt to another Agent

Connect the HAL block to an Agent node and save. The same operation moves that
rule's prompt target on HASHI, so the line you drew and the destination the
runtime actually uses agree. Only a rule with a single prompt route can move
this way: when the script sends prompts along several branches, Canvas refuses
with "several prompt routes" and the script has to be edited instead, because
one line cannot say which branch it means. A rule with no prompt route at all,
or a HASHI instance that cannot be read, is refused the same way. A refusal
stops the command before the document changes, so a connection that cannot
become real is never drawn.

The [runtime guide](https://github.com/Bazza1982/HASHI/blob/main/docs/HAL_RUNTIME_v0.1.md)
lists implemented events and the Whiteboard setup. An owning HASHI instance
with a compatible board can trigger on `#whiteboard_stage` and dispatch to
card roles like `@{reviewer}`. Use the board's configured project/stage keys
and route assignments. A rule begins observing at enable time; it does not
replay prior card transitions. Workbench itself does not subscribe to that
feed or execute HAL scripts.

## Migrate a legacy HEA rule

The old standalone HEA editor is retired. Existing rules and receipts remain
available for migration. Open a blank HAL block in the Canvas that contains
the legacy rule. Connect to the HASHI instance that owns the old rule, then
use the Inspector's **Migrate to HAL and pause** action for that rule.

This creates or reuses a disabled HAL draft, saves its Canvas association,
then requests a pause for the selected old rule. Verify the pause, review
the generated script and enable the HAL rule separately. If the Canvas
binding or pause fails, the Inspector reports it. Retry on the same block
to reuse its draft and confirm the old rule's state before enabling the
replacement. Other HEA rules and their history are left alone.

See also [the original HAL language design](HAL_SPEC_v0.1.md) and
[the historical HEA record](HEA_MVP.md).
