# HASHI Workbench release history

## [2.0.0-beta.1 · Public Beta](RELEASE_NOTES_v2.0.0-beta.1.md)

This source release includes Chat, Canvas, File Share and workflow tools.
For installation see the [quick start](../README.md#quick-start). Check the
running build commit when comparing a server or Electron app with the
[user guide](USER_GUIDE.md).

**Known issue.** The iPhone Pinyin candidate bar can still go blank in Chat.
[Issue #98](https://github.com/Bazza1982/hashi-workbench/issues/98) tracks
reproduction reports. The latest diagnostic changes do not resolve it.

- **Coming Soon:** Simple Mode (the desktop default layout and its settings
  menu), the Built-in Browser and Live Captions are hidden in this release.
  Simple Mode's source stays in the tree, and a saved `simple` layout opens
  Chat Mode instead.

## Earlier development milestones

The entries below describe earlier builds. Some features are hidden in the
public beta. Historical PR numbers refer to the development repository.

### Beta milestone (6 December 2026)

- The iPhone composer avoids rewriting input and viewport geometry while
  the native keyboard is handling Pinyin composition or autocorrection.
  #252
- Simple Mode shows the state of the built-in desktop browser and supports
  desktop notification and Windows caption settings.
  #247 ·
  #249

### 1–2 December 2026

- [Agent groups](USER_GUIDE.md#agent-groups) can stay local to Workbench or
  use the selected HASHI instance's shared groups. A one-time copy replaces
  the destination groups immediately; check the direction first. In Chat, a group header can mark its
  unread conversations as read.
  #207 ·
  #196
- [Avatar pickers](USER_GUIDE.md#avatar-packs) distinguish bundled packs from
  packs installed in Workbench state. User packs do not ship in app packages.
  #208
- Desktop Chat side panels can be collapsed from the header and resized.
  Remote Desktop backs off repeated stream reconnection attempts and
  retains HTTP fallback.
  #194 ·
  #205 ·
  #206
- An operator can configure a [daily Workbench update window](SELF_UPDATE.md).
  The update record distinguishes a window that did not run from a failed
  attempt.
  #200 ·
  #204

## Retired and replaced

| Previous surface | Current behavior |
|---|---|
| Aptenra runtime, submodule, PIN/version controls and desktop companion | Retired. Workbench embeds the browser in Electron Simple Mode and keeps browser data compatibility. Agent Presence remains a separate supported integration. #94 |
| Kasumi inside Canvas, including WORDO/Nexcel creation/import, embedded editing and branch actions | Retired from Canvas. Existing Canvas artefacts remain readable. Generic artefact blocks, read-only File Share previews, existing exports, retained server-side services and applicable licences remain. #93 |
| Standalone HEA editor | HAL blocks in Canvas are the authoring surface. Migrate individual legacy rules to disabled drafts and pause them explicitly; the migration does not erase their history or disable unrelated rules. #93 |

## Chat, files and media

- Agent rows open a first conversation even from their empty space. The
  separate Agent menu remains an action of its own. The Agent Registry
  distinguishes a starting Agent from one needing attention, and Manage
  Agents menus can render outside their drawer.
  #135 ·
  #109 ·
  #144
- The transcript follows passive growth. Deliberately reading older messages
  pauses following; loading older history preserves reading position. Stale
  event streams reconnect and reconcile transcript and list previews.
  #110 ·
  #114 ·
  #122
- Plain-text code copy preserves the code as displayed. The mobile expanded
  composer stays above the keyboard, and iOS candidate entry is protected
  during layout/focus changes. Cross-device draft conflicts retain the user's
  edits for review.
  #126 ·
  #123 ·
  #128 ·
  [draft details](WORKBENCH_DRAFT_DEVICES.md)
- [Agent Notepad](CHAT_EXPERIENCE.md#agent-notepad) supports synchronized
  multiple notes, Markdown, inline images, full screen and appending to a
  chat draft for review before sending.
  #138 ·
  #145 ·
  #146 ·
  #147 ·
  #148
- Safe Voice retains an editable draft and shows the confirmed message
  without a manual reload. Recording stays available when the Agent is
  working, subject to the usual microphone, route and composer constraints.
  Playback, recording/call recovery and saved readings have targeted fixes.
  #78 ·
  #116 ·
  #124 ·
  #130
- File Share retains the supported reading preview and navigation paths for
  Office, PDF, images and other supported formats. Previews remain distinct
  from editing or downloading the source.
  #105 ·
  [File Share guide](FILE_SHARE.md)

## Canvas, desktop and connectivity

- Canvas resumes across browsers on the same installation. Concurrent edits
  recover locally rather than silently overwriting the saved document. HAL
  run history follows the owning HASHI instance, refreshes in the Inspector
  and checks persistent Canvas binding before reporting a saved rule.
  #129 ·
  #131 ·
  #140
- Canvas authoring, diagnostics and local Remote Desktop remain accessible
  during HASHI outages. Opening Workbench from Agent Presence and saving
  Browser Worker settings can work offline. Desktop control uses its own
  target and local lease. The mobile entry and movable fullscreen controls
  are available where the local Windows component is supported.
  #77 ·
  #84 ·
  #86 ·
  #104 ·
  #118 ·
  #127 ·
  #134
- Workbench can verify its instance Shared Token in System Settings and
  distinguish an unreachable gateway from an authentication rejection.
  Agent Registry can remove a locally configured Telegram Bot Token and
  disconnect where the selected HASHI instance supports it.
  #119 ·
  #113
- Minato and workflow views distinguish unknown Agent status and real limits
  from false unavailability. Windows workflow execution and Session setup
  received fixes for stalls and duplicate setup calls.
  #136 ·
  #133
- Connection and lifecycle observation keep an unconfirmed cold restart
  separate from a verified result. Observation expires at the 24-hour
  boundary and releases normal discovery; the unconfirmed receipt remains.
  #140 ·
  #141 ·
  #142

## Update and recovery

- **Update & deploy** checks GitHub, prepares the build separately, reports
  local changes and version identity, and verifies or rolls back the cutover.
  The Windows recovery command previews and can restore a retained verified
  build when its prerequisites are met. Read
  [the update guide](SELF_UPDATE.md) before repairing a failed installation.
  #60 ·
  #88 ·
  #91 ·
  #101 ·
  #108 ·
  #137 ·
  #143
