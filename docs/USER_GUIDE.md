# HASHI Workbench user guide

[README](../README.md) · [Canvas and HAL](CANVAS_HAL.md) ·
[Updates and recovery](SELF_UPDATE.md) · [Recent changes](RELEASE_NOTES.md)

This guide covers Workbench `2.0.0-beta.1` on `main`. Workbench is installed
and updated separately from HASHI. A private deployment can run an older
build. Use the running build and the selected HASHI instance's reported
capabilities when checking whether a feature is available.

## Open Workbench and choose a backend

Open your installation's browser URL or Electron application. A new profile
starts in **Chat Mode**. Pick an authenticated instance in **Backend**, then
pick an Agent. Click the Agent row to open its conversation. Use the layout
selector to switch to Canvas, Lineup or Remote Desktop. On a phone, use the
bottom navigation and **Settings** for the backend, diagnostics and desktop
entry.

If your operator has not supplied the HASHI Remote Shared Token, use
**System Settings → HASHI Shared Token → Save and verify**. Match it to the
authorized HASHI Remote trust domain. Workbench reports authenticated,
rejected or unreachable for the enabled connections it probes. An
environment-provided token takes precedence and locks the in-app edit.
Clearing Workbench's saved value may restore an inherited token from HASHI
secrets. This token is separate from a Telegram Bot Token or the GitHub token
used by the Workbench updater.

To investigate a connection, open **Remote Diagnostics** beside Backend
(or inside the Backend card on mobile), choose the target and run the check.
A saved or discovered target can be checked when it is offline or is not the
active Chat backend. Reachability, authentication and identity are reported
separately, and a check that did not run stays unknown.

Saved instances that cannot be reached (a powered-off PC, a stopped WSL) fold
into **Saved · Not connected** instead of sitting in the live list promising a
retry, and any instance that is not the active Chat backend can be ignored with
one click. An ignored instance is not monitored and reports no state: its detail
panel says so instead of replaying the last fault, and **Resume monitoring** on
its folded row starts watching it again. A check that was still running when the
instance was ignored is discarded, so a late answer never brings the fault back.

## Blackboard and Supervision

**Blackboard** is a top-level view, separate from Canvas. Open it from the
layout selector to see recent boards for the selected HASHI instance, or follow an
Agent’s Blackboard link to open that board. Leaving for another layout closes
the board. Interactive boards run in the desktop app and in desktop or mobile
browsers. Browsers use an isolated frame with a restrictive content security
policy; the desktop app adds host-level request blocking when its guard is
active. These are not equivalent enforcement mechanisms. Use **More → Delete**
on an open board or **Delete this board** in the recent list to remove it from
the selected instance. Leaving the view does not delete a board.

Use the left arrow to return to chat on desktop or mobile. Select the title
for the full name, agent and local update time. The **More** menu also lets
you copy a board link or fill the Workbench window. Use the corner control
to leave full screen without reloading the board.

**Supervision** is a separate view for the selected HASHI instance. It shows
whether the instance is Standalone, Administrator or Managed. Administrators
can view paired instances and use the management operations enabled by the
current switches. If the selected backend is unreachable, Workbench cannot
show live supervision status or apply changes. Administration, control and
reporting are independent; what the administrator can see also depends on
the reporting level.

## What works when HASHI is offline

| Task | Availability |
|---|---|
| Open Workbench, navigate, edit Canvas or use local package operations | Uses the Workbench installation and its own storage. |
| Read a previously cached chat | Available when this browser has a cache for the selected scope. The offline indicator describes what is available. |
| Edit a chat draft or an existing Agent note | Can use available local data and Workbench's own stores. Sending to an Agent or starting a runtime operation needs a suitable connection. |
| Browse File Share, preview or download retained content | Uses Workbench storage or a registered host reference. A file that still needs to be fetched from HASHI needs its route. |
| Use Windows Remote Desktop | Needs the enabled local Windows desktop component and interactive session. It can work without HASHI or a selected Agent. |
| Check for a Workbench update | Uses this installation's GitHub access and supported update host. |

If the Workbench server itself is unavailable, browser-local data and
installation storage have different availability. Cached content is not
a complete backup of server state.

The Remote Desktop engine picker remembers the browser's selection and restores it
when the capture supports that engine. GPU video also needs a matching browser
decoder. The local Windows capture requires an H.264 decoder. The HUD shows the transport and engine of the latest received picture.
If capture has to use another engine, the viewer states why and keeps the saved preference.

## Agent groups

Use **Manage groups** in Lineup to edit the groups shown in Lineup and Chat.
In Chat, an unread group's header offers **Mark all read** without opening
each conversation. The unread badge clears immediately while Workbench saves
that change. If the save is rejected, only reads from that click are undone;
new messages and reads made inside a conversation are preserved. If Workbench
cannot confirm the save, check the counts after it reconnects.

In **System Settings → Agent group source**, choose **This Workbench**
(the default) or **The HASHI instance**. The first keeps groups in this
Workbench installation; the second reads shared groups from the selected
HASHI instance. You can save the setting while the instance is offline, but
reading or writing its groups requires it to be reachable. Where an operator
identity is configured, these settings require a verified operator.

To copy groups between the two stores, choose the direction under **One-shot
group sync**, then select **Sync now**. The copy applies immediately, with no
preview. Check the direction first: groups in the destination are replaced by
the selected source, and the result reports any members it could not match.
Changing the selected source does not itself copy anything. Sync is a one-time
copy, not continuous two-way sync.

Going offline does not change an Agent's saved group. Workbench keeps group
membership when the browser has an up-to-date offline snapshot. A snapshot
saved by an older version may need one online visit to refresh. If a saved
member is no longer available, the group shows a member row with its status
and the saved name when available. You can remove that row in **Manage
groups**; a temporary connection loss is not a reason to remove it.

## Chat and Notepad

- Search from the conversation sidebar or header. The header starts with the
  current Agent as a filter. Search covers accessible history on the selected
  backend; opening a result shows a read-only preview and does not mark it
  read. See [Chat search](CHAT_SEARCH.md) for scope and limits.
- On desktop, collapse the Chat list or Agent Overview using the button in
  that panel's own header. Select the narrow handle at the collapsed panel's
  edge to reopen it. Drag the separators to resize open panels, or focus a
  separator and use the arrow keys. Changes are saved in the current browser
  or Electron profile.
- Use **+** in the composer to add files. Browser file attachments are
  uploads. Electron can also attach local path references from the native
  picker, including folders. A path reference and a copied attachment have
  different lifetimes. Open a received DOCX, XLSX, XLS, CSV or PPTX attachment
  for a read-only chat preview; download the original if it cannot be rendered.
  See [File Share](FILE_SHARE.md) for library retention and limits.
- Use the selected Agent's command menu for the commands and scopes actually
  offered by HASHI. Conversation history and archive/read-only views have
  different send controls. A Stop request and a rendered final answer are
  distinct from the Agent's verified execution outcome. If a command outcome
  cannot be confirmed, Workbench does not put that command back into the
  composer. Check the instance status before resending it.
- Open **Notepad** in the Agent Overview header or Agent menu. Create and
  switch between notes, render Markdown in place, or enter Edit to change
  its source. Copy uses the selection or the whole active note. Changes
  save to the same Workbench installation for that Agent. On a conflict,
  inspect the saved version before choosing which text to keep.
- In Notepad, **Full screen** works on desktop and mobile. **Add to draft**
  appends the text and attaches supported inline images to that Agent's
  current chat draft. It preserves the draft and existing attachments.
  Review it and use Send yourself. Notes remain in Workbench until you
  explicitly hand off or send their contents.
- Chat drafts sync within the same Workbench, connection, Agent and Session
  scope. Where browser storage is available, same-device reload or tab
  switching preserves the latest edit. Conflicting cross-device edits keep
  a recovery choice. See
  [draft device boundaries](WORKBENCH_DRAFT_DEVICES.md).

See [Chat experience](CHAT_EXPERIENCE.md) for history, delivery and playback,
and [Mobile Workbench](MOBILE_WORKBENCH.md) for navigation and keyboard use.

## Avatar packs

The Agent avatar and profile pickers show **Bundled avatars** separately from
**My avatar packs** when user packs are available. To make one, open the avatar
picker, choose **New pack**, select images and name the pack. Select an existing
personal pack to add images to it or delete it. Private packs are saved in the
installation's state directory, not in the repository or its app package.
See the [user pack manifest and setup](implementation/avatar-pack-sources-20261202.md#adding-a-user-pack).

## Telegram

Open **Control Panel → Manage Agents → Telegram** for the intended Agent.
Save a Bot Token only in the credential field and review the reported
activation state. A saved token can still be pending while the Agent is
busy. Once the service reports a working connection, send a test message
if you need to verify a user round trip.

**Remove Token and disconnect** removes that Agent's locally stored
credential and stops connecting. It accepts invalid tokens, and Workbench
chat remains available. HASHI refuses a per-Agent disconnect when the token
reference is shared. Telegram-side revocation is a separate BotFather
operation. For mirror and notification controls, use the
[HASHI notification guide](https://github.com/Bazza1982/HASHI/blob/main/docs/TELEGRAM_NOTIFICATION_MODES.md).
Changing the human user's allowed Telegram account is a separate
[authorization workflow](WORKBENCH_TELEGRAM_ACCESS.md).

## Canvas and project work

Open Canvas to create or resume a document. Browsers on the same Workbench
installation share saved documents and the most recently opened Canvas.
Edits that lose a revision race stay available to review or save as a copy.
Generic Task, Result, Artefact and Approval blocks and workflow authoring
remain available. Use the [Canvas and HAL guide](CANVAS_HAL.md) for
run binding, receipts, Whiteboard triggers and legacy HEA migration.

Use [File Share](FILE_SHARE.md) for supported previews and exports. Existing
Kasumi artefacts can still be read/exported. The embedded Canvas editor
and its WORDO/Nexcel create/import actions were retired.

## Desktop, browser and voice

- On Windows, select **Remote Desktop** in the layout selector, or from
  mobile Settings. View the desktop and take control when you intend to send
  input. It opens the Windows session on the machine running Workbench, not
  the machine running Chat's selected HASHI backend. Drag the collapsed controls or grab handle to clear the view;
  pin the panel if you want it to stay open while interacting. See the
  [Remote Desktop guide (zh-CN)](remote-desktop/README.zh-CN.md) for setup and limits.
- **Coming Soon:** Workbench's integrated Electron browser and Live Captions
  open through Simple Mode; neither entry point is shown in this release.
  Both remain Workbench features following Aptenra's retirement.
  [Agent Presence](PRESENCE_DESKTOP_BRIDGE.md) is a separate integration;
  opening Workbench does not wait for HASHI. Browser Worker settings can also
  be saved offline after local validation. An Agent hand-off still needs a
  reachable HASHI instance and an eligible Agent. See the [Simple Mode guide](simple-layout.md#built-in-browser-and-worker).
- For voice input, allow microphone access in the browser or Electron.
  Plain LAN HTTP can limit browser microphone access; use the installation's
  secure origin when required. On supported live chats, recording can continue
  while an Agent is busy. Record for up to two hours with the chat open and
  the device awake. At the limit, choose Send or Cancel. The browser may
  interrupt recording in the background. The 64 MiB upload limit still
  applies if the device ignores the requested 32 kbps bitrate. Download an
  oversized recording before leaving. Long recordings need a HASHI backend
  with segmented Compute transcription and FFmpeg. Safe Voice keeps the transcript as an editable draft
  until confirmation. [Saved readings](SAVED_READINGS.md) can replay completed
  audio without a new model request. Call availability depends on the
  selected media route and permissions.

## Updates and troubleshooting

For a Workbench update use [Update & deploy](SELF_UPDATE.md) and check the
running build after the service returns. HASHI runtime updates and Workbench
updates have separate receipts. When reporting a problem, record the
Workbench commit, the applicable HASHI version/instance, the surface
(browser, Electron or mobile), and the steps to reproduce. Share redacted
diagnostics rather than credential values or private transcript data.

See [lifecycle observation](LIFECYCLE_OBSERVATION.md) if a restart is
unconfirmed and [observability](OBSERVABILITY.md) for troubleshooting logs.
