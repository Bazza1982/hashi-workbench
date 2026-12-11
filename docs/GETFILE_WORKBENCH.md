# /getfile — Workbench consumer contract

Status: the Workbench consumer is present on `main`. The selected HASHI instance
must also support /getfile; a merge is not evidence of production adoption or
an exercised external transport. See the [HASHI function contract](https://github.com/Bazza1982/HASHI/blob/main/docs/GETFILE_FUNCTION.md).

## Ownership and UX

HASHI PAO owns recent-file evidence and authorized file acquisition; HASHI Frontend Connector owns command and authoritative Session media. Workbench owns only the presentation, the explicit File Library copy and rich preview. No Workbench Agent, model, independent filesystem scanner, second audit history, new shared token or listener.

- The already-shared Command UI renders `/getfile`: ten numbered file actions, refresh and a path field (supports spaces, quoted names and Windows/WSL paths as literal user input). Render action/time and unavailable/uncertain status honestly. The menu is issued from HASHI; never derive local filesystem candidates in Workbench.
- On click, use authenticated `command_ui` act and retain the originating connection/Agent/Session/context-generation. Show progress and terminal success/error. Do not automatically send a second chat request or a Telegram mirror.
- The resulting HASHI message attachment must appear in the same conversation with open/download on refresh/reentry. The chat attachment viewer also offers read-only DOCX, XLSX, XLS, CSV and PPTX previews where it can render them. For archive previews or longer-lived storage, use Workbench's existing File Library; a chat preview is not a Library copy. User-initiated `/getfile` may opt into this one file without enabling background attachment collection or indexing all conversations.
- Never register a remote HASHI path through Workbench's `POST /references`, which is host-loopback-only. Fetch verified attachment bytes from the existing HASHI transcript/attachment catalogue route through the authenticated gateway and `FileLibraryStore.retain` (or its existing upload flow). Ensure connection/instance/Agent/source-message binding, SHA-256 and size verification, opaque file IDs, no duplicate copy on retries, and no partial published file. Respect File Library quotas and existing preview sandbox.
- Support long-lived files independently of the chat draft. Do not stage into the *outgoing draft* or ask the user to press Send; `/getfile` is an incoming delivered attachment.
- Preserve all current locales: English, Japanese, Simplified Chinese and Traditional Chinese; other existing locale policy unchanged. Mobile/narrow layout retains file actions and input.

## Existing paths worth reusing

- `server/command_ui_proxy.js`, `src/features/command-menu/CommandMenu.jsx`, `commandMenuPolicy.js`: authenticated menu and text input.
- `src/features/chat-panel/AgentPanel.jsx`, `AttachmentViewer.jsx`: received attachment cards and download.
- `server/fileshare_library_source.js`: attachment catalogue retrieval and verified scoped capture; background collection is paused by default.
- `server/fileshare_library_store.js`, `server/fileshare_library_routes.js`, `src/features/fileshare/`: sole retained-file/preview owner.
- `docs/FILE_SHARE.md` and `docs/NON_PRODUCTION_ACCEPTANCE.md` govern corresponding behavior and release claims.

## Implemented acquisition and recovery

`server/getfile_library.js` consumes the authenticated HASHI `result.getfile` receipt, validates connection/HMAC binding, verified instance, Agent, source-custody identity, Session, Message and attachment, then streams the existing transcript attachment into the sole `FileLibraryStore`. The receipt supplies SHA-256 and length; the catalogue does not disclose extra private paths or digests. No local HASHI filesystem reference or outgoing chat draft is used.

The command UI proxy returns `file_library: {file, receipt}`. The controller refreshes the exact canonical conversation scope; `GetFileResult` shows progress and the terminal result in a floating notification at the bottom right without resizing the chat layout. The existing preview still opens for a retained file when available. Navigating away never rebinds the result to another Agent/Session. The canonical attachment and library remain available after refresh/reentry.

When a copy fails after a trusted source intent was persisted, `POST /api/fileshare/library/retry-copy` accepts its existing opaque `file_id`, revalidates the stored connection/source, and retries only that copy. A repeated successful retry returns the retained file without reading or sending it again. If validation or intent creation failed before a Library ID existed, show the actual error instead of claiming a pending or retained copy. An explicit **Reopen /getfile menu** action can recover only within the original connection, Agent, Session and context generation; it opens a fresh menu and requires another deliberate selection before any acquisition. It never invents a verified origin or ID, retries on mount, or automatically resends. Existing File Library quotas, atomic retention/recovery, same-origin write guard and sandboxed Office/archive preview apply.

New result text supports en/ja/zh-CN/zh-TW; frozen locales use English. The pending/result UI does not edit the composer. `npm run test:getfile` selects the command/library/source/presentation contracts without a blanket hosted CI run.

Limits are HASHI's 50 MB Telegram / 64 MiB Session cap and the local File Library quota. Rich preview is supported by the existing deterministic parsers; it does not execute Office macros. Telegram forum-topic requests fail closed upstream. WSL translation requires an accessible authorized source; it is not an arbitrary host-path grant.

## Non-production acceptance

Exercise both independent browser and real HASHI sessions; include a file from another machine/WSL, DOCX/XLSX/PDF/image, a path with spaces, changed/missing/symlink files, expired menu, interrupted upload, repeated click and lost acknowledgement, offline transition and refresh. Confirm bytes/hash and exactly one visible delivered file, correct Agent and origin only, no draft mutation, rich preview and download. Run focused server/UI/preview tests, built browser scenario and Windows native test only where affected, per `docs/TESTING_POLICY.md`. Do not run unnecessary full GitHub CI or production adoption.

The retained focused entry point is `npm run test:getfile`. This checkout
does not expose a dedicated /getfile end-to-end npm command. Record live
browser results separately, with the Workbench and HASHI revisions, the
exact isolated instance used, and the observed receipt, preview and
download. Do not count Telegram or WSL as exercised unless that transport
actually took part.
