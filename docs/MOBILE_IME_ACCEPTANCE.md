# Mobile Chinese IME guard: verification and temporary diagnostics

During Pinyin composition, the native textarea owns its value and selection.
React must not assign value/defaultValue or rearrange text controls as marked
characters arrive. Final text and ordinary edits update the shared draft.
Reconciliation must wait: save/pull acknowledgements and same-document journal adoption
cannot replace marked text, intermediate Pinyin must not be journaled/autosaved, and
textarea height/visual viewport writes must wait for the final input event train.

The scope fence is released on composition end, interrupted blur/page departure or
textarea removal. A completed edit records its final native text before pending
draft replies resume. A blur that follows a final input or an in-flight
compositionend preserves that settling task. An immediate Send waits for the
same task and sends the committed text once. Focus loss can also emit
compositionend with the original marked text. That unchanged value stays
tentative unless the browser delivers final input. Page departure and field
removal during an unconfirmed composition keep the last confirmed draft.
An input marked insertCompositionText remains
tentative even when isComposing is false unless an accepted end is settling.
Mobile command selection, Clear and Undo keep a focused editor and place its
caret. An unfocused editor stays unfocused. Desktop editing restores focus
after the text is in place.
Temporary read-only presentation retains the textarea node, hides it and makes it
read-only; it still forbids sending. A composition end or blur caused by this
read-only transition releases the fence without confirming native marked text:
the last confirmed draft remains authoritative until the user actually edits or
confirms the candidate. Returning never forces focus or a selection. The existing
per-device ordering, conflict and send fences remain authoritative.

A hidden → visible cycle without blur/compositionend/pagehide releases an orphaned
composition fence without confirming the native marked text. Layout and pending
draft replies resume against the last confirmed text. A queued confirmed edit
can autosave; visibility alone never journals/saves the tentative Pinyin suffix.
Remote text adoption and cache restoration cannot replace that native value.
Actual input, compositionend or an explicit text action confirms the new edit;
continuing native composition re-arms protection. Attachment-only completion
keeps confirmed text and attachment metadata, without promoting tentative Pinyin.
A later pagehide/removal also cannot promote an already-tentative value.
Recovery mirrors the actual native DOM value if the OS changed it while events
were lost, without assigning the DOM value or moving the caret. An already
observed compositionend retains its existing final-input settling task.

## Focused automated checks

Run on Node 24 with the installed Playwright Chromium and WebKit engines:

```text
npm run test:chat-drafts
npm run test:e2e:chat-drafts
```

The browser fixture bundles the real AgentPanel, draft journal/sync and mobile hooks.
It uses a temporary loopback Workbench draft store, never the installed services or
a user's conversation. The fixture server and browsers close at test completion.

Chromium uses **Input.imeSetComposition**, asserts a trusted composition start,
and commits through **Input.insertText**. Cases cover delayed save replies,
remote refresh/reconnect, another tab's journal, repeated tab activation,
renderer freeze/resume, final Chinese text, selection, and stable textarea identity.
The visibility-only regressions assert recovery before any end/blur/pagehide or
resumed input, for both an empty editor and an existing draft. Another native
case suppresses delivery of OS composition events while hidden, then verifies
a trusted non-composing Chinese input with no delivered compositionend. Delayed
replies, continuing composition, pagehide, Clear and attachment completion are
checked independently; none use a synthetic composition start.

Windows automation can leave all tabs visible even after tab activation, in both
headed and headless Chrome. Visibility/keyboard geometry signals are therefore
explicit fault inputs, rather than claimed real iOS background transitions.
Renderer freeze/resume and browser editing/composition are native engine operations.

WebKit checks real editing-engine (trusted input) insertion after compositionend,
selection and draft persistence, interrupted blur, read-only/layout handoffs and
immediate send after a commit. Both engines use the 390×844 mobile fixture to
exercise final input before and after compositionend, immediate blur or Send
and cancelled selection. Chromium CDP checks engine-native selection, including
confirmation of unchanged text, plus native focus-loss sequences triggered
without selecting a candidate. The cross-engine event-order cases inject
composition lifecycle edges:
this is **not an iPhone Pinyin candidate-bar acceptance test**. Synthetic events
alone are not the evidence for the Chromium composition guard.

## Chat container and conflict integration regressions

The earlier IME and rotation fixtures rendered AgentPanel directly. They did not
exercise ChatMode's navigation-focus effect: crossing back into compact layout
focused Back, blurring an active native composition. The integrated fixture now
renders ChatMode, AgentPanel, both mobile hooks and the real draft router/store.
Chromium uses native composition across the breakpoint, then commits Chinese
without refocusing; Chromium and WebKit check stable selection/focus through a
round trip and preserve focus transfer for explicit chat navigation.

Draft regressions cover two independent ownership errors:
- A remote clear must not discard an explicit pending journal edit merely because
  its activity timestamp precedes the server deletion. Both pull and batch paths
  preserve unsaved work for conflict resolution; clean old cache still clears.
- Keep this must rebase on the conflict's remote snapshot, not just its revision.
  Otherwise choosing text equal to the old baseline skips saving the choice.
  Repeated pulls must preserve the chosen result without repeating mutations.
  Already-converged choices must settle status and clear the pending journal.

Run npm run test:chat-drafts and npm run test:e2e:chat-drafts for these
regressions. These reproduce concrete source defects; they do not establish
that every reported physical-device symptom has the same cause.

## Temporary content-free diagnostics

Opt in on a test URL with `?imeDiagnostics=1` (or append `&imeDiagnostics=1`).
The in-memory `window.__workbenchImeDiagnostics` API provides `read()`, `clear()`
and `stop()`. It stops/clears after ten minutes and retains at most 200 entries.
It sends nothing to the server, console, persistent storage or normal telemetry.

Only fixed event/phase names, a time, an ephemeral node mount counter, focus,
read-only and visibility flags enter the buffer. It never reads textarea value
or records typed text, event.data, selection positions, draft scope identifiers,
DOM objects or arbitrary metadata. A unit test enforces this allowlist and limit.

## Keeping the page still under a focused field

An iOS input session breaks when the page moves while the keyboard owns the
field. Three things used to move it on the first keystroke:

- The collapsed action row swapped buttons: the microphone unmounted and the
  send arrow mounted in the same row. Both slots now stay mounted for the whole
  session and only the inactive one is `hidden`; the microphone is no longer a
  `.send` button, so exactly one visible action still carries that class.
- Phones used `field-sizing: content`, so a wrapped line resized the field,
  shrank the transcript and re-triggered the follow pass. `field-sizing` is
  desktop-only again, and the phone composer keeps its inline expand control.
- `useConversationScroll` wrote `scrollTop` on every follow pass, including the
  layout-only pass of a re-render with an unchanged transcript. While the
  composer field holds focus, only new content (or an explicit send/scroll
  request) may move the pane.

A reconnect also used to fire one draft `pull` per open conversation. The
recovery read is now one batched `sync` request (chunked by
`MAX_CHAT_DRAFT_SYNC_SCOPES`); each scope still decides for itself whether to
adopt, keep a newer local edit or raise a conflict.

Probe coverage for the same incidents: every non-composing iOS delete counts
towards the clear burst (two inserts plus a delete to empty is already
`rapid_input_clear_reset`), a focused render on iOS is recorded and counted in
the incident snapshot, and a programmatic transcript scroll while the field has
focus is recorded as the fixed event `chat_scroll_write` with a fixed reason
enum. Still only fixed enums and numbers: no typed text, no event data.

## Physical iPhone acceptance (pending when no device is available)

Use an approved nonproduction build of this change. Record iPhone model, iOS
version and Safari versus installed Home Screen app. Keep personal draft content
out of reports; use a disposable nonproduction conversation.

1. Enable Chinese Pinyin. Type Pinyin, select candidates, edit a selection in the
   middle of existing Chinese text, and confirm the committed text is retained.
2. Switch to another app and back while candidates are open and after committing.
   Repeat at least 20 times, including lock/unlock and keyboard dismissal/reopen.
3. Repeat while a draft reply is delayed, Wi-Fi disconnects/reconnects, another
   browser edits the same draft, and the conversation briefly becomes read-only.
4. Verify candidates still convert after returning, the editor was not replaced,
   selection is retained where the OS preserves it, and no message is sent by
   candidate-confirming Enter. After a final commit, Send must use that text.
5. Reload and verify final committed text and attachments follow existing draft
   conflict rules. Confirm viewport and textarea size settle after composition.
6. Export only the diagnostic metadata, note visible behavior separately, and
   stop diagnostics. An automated pass must not be reported as this acceptance.

Scope: Workbench UI/draft synchronization only. No HASHI Core, general polling,
workflow/Actions, unrelated UI, automatic merge or service deployment changes.
