# Mobile reboot notice layout repair

Status: merged into GitHub `main` through PR #6. Continued work uses `main`;
see the [main closeout](main-closeout-20261013.md). Historical live boundaries
below remain unchanged.

Owner: Frontend Connector. Layer: Workbench presentation. The October 13 user
approval authorized this mobile layout repair on branch `debug-call`. Focused
validation owns the panel structure and real Chromium geometry at 390 × 844
CSS pixels.

## Decision and implementation

The active reboot notice was an unpositioned direct child of the compact chat
grid. Auto-placement put it in a 48-pixel composer-control column, which forced
short CJK text into one character per line. The notice content and reboot
operation were correct.

Panel-level pinned messages and reboot notices now share one status stack. The
compact layout assigns that stack to the full chat-body row above the transcript.
The notice keeps bounded wrapping for genuinely long content. No HASHI runtime,
Core, reboot protocol, persisted state or customer wording changed.

## Offline evidence

Before the implementation, the new structure guard failed and the Chromium
fixture reported that the status stack did not span the chat body. After the
implementation:

- chat rendering checks passed 22/22;
- the focused Chromium mobile geometry check passed 1/1;
- the complete UI policy command passed; and
- the production Workbench build completed successfully.

## Live verification

Source and build verification are complete. Running H4 Workbench adoption and
physical-phone observation were not performed in this change and remain a
separate operational step. No HASHI service was restarted.
