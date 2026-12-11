# Remote Desktop clipboard transfer

Bidirectional clipboard transfer rides the desktop session that already exists:
the browser posts to Workbench, Workbench forwards over the authenticated HASHI
gateway, and the HASHI worker writes or reads the Windows clipboard. No new
port, listener, or credential is introduced.

## Contract

| Direction | Workbench route | HASHI route |
| --- | --- | --- |
| text / picture -> remote | `POST /api/remotedesktop/clipboard/push` (JSON) | `POST /api/v1/desktop/clipboard/push` |
| file -> remote | `POST /api/remotedesktop/clipboard/push` (`application/octet-stream`, identifiers on the query) | same, octet-stream |
| remote -> device | `POST /api/remotedesktop/clipboard/pull` (JSON) | `POST /api/v1/desktop/clipboard/pull` |

Both routes require the desktop `session_id`, `client_id`, the connection key,
and the **control lease**: the clipboard is gated exactly like a keystroke, so a
viewer cannot read or write the remote machine clipboard. Text is capped at
256 KiB, a picture at 10 MB (PNG/JPEG, re-encoded to plain base64 upstream), a
file at 50 MB and only as one plain segment (no separators, traversal, trailing
dot/space or Windows device names) because the remote side writes it into
`Downloads/HASHI-Transfer`. A pull returns `text`, `image`, `files`, `empty` or
`too_large`; pictures are never auto-transferred as files.

The standalone (in-browser) desktop has no clipboard bridge yet and answers
`desktop_clipboard_unsupported` (501) instead of failing halfway.

## User surface

- **Send clipboard** (dock) reads `navigator.clipboard.read()` for a picture or
  text, falls back to `readText()`, and pastes it in the remote window.
- **Get clipboard** and **Send file** live in the dock `More` panel so the dock
  keeps its three slots and its measured height.
- Dropping a file anywhere on the surface uploads it and says the remote
  clipboard now holds it.
- Plain-HTTP LAN access cannot read the device clipboard; pressing `Ctrl+V` on
  the surface is captured and forwarded the same way.
- A pulled item appears in a preview bar: text can be copied again, a picture
  can be saved, and it is placed on the device clipboard when the browser allows.

## Not verified here

Real Windows clipboard round-trips, a real RDP session, and a target without the
HASHI clipboard bridge (the 501 path) are exercised only through the contract
tests and the Playwright fixture with a stubbed gateway.

## Which desktop the panel opens

The entry picks its first connection with the same routing rule the clipboard
uses: a configured, enabled HASHI connection wins over `local-desktop` (the
local desktop keeps no clipboard bridge, so it would answer 501). The picker
still lists the local desktop, and text typed against it keeps going through
the existing remote-input path.
