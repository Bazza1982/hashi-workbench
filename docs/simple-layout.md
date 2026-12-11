# Workbench Simple layout

## Purpose

Simple is the low-friction Workbench surface for quick local and mobile interaction. It keeps the main view focused on one conversation and one composer while reusing HASHI's canonical Agent, Session, transcript, command and connection state.

Workbench does not create a second Session store, transcript, draft store or Agent runtime for Simple.

## Conversation lifecycle

- Opening Simple, refreshing the list, reloading the renderer and restarting Workbench create **zero** HASHI Sessions.
- If the current controller already has a valid selected Session, Simple restores that exact Session and generation.
- If there is no restorable Session, Simple shows a local blank canvas. The existing Session list remains available for explicit selection.
- A formal Session is created only when the user selects **New conversation** or sends the first message from the blank canvas.
- One user action creates at most one Session. The Session is selected before optimistic message rendering and the send uses the same `session_id` and `context_generation`.
- List refreshes cannot overwrite a newer explicit selection, and late results from an old connection are discarded.
- Empty system titles are rendered in the current UI language. Workbench does not persist a translated placeholder as a custom title. User-renamed titles remain unchanged.
- Conversation state remains owned by HASHI. Messages with another Session or generation never enter the visible transcript.

- After the first accepted user message, HASHI may replace only an untouched system placeholder with a short deterministic title. Workbench refreshes the canonical list and never generates or stores a competing title.
- Active conversations are grouped by local calendar date: **Today**, **Yesterday**, **Previous 7 days** and **Older**.
- Archive is a reversible, revision-checked Session action. Archived conversations move to a separate view; restore brings back the same retained history.
- The permanent default Session cannot be archived.
## Information hierarchy

- Main area: transcript and composer.
- Conversation navigation: one desktop sidebar; a closed drawer at narrow widths.
- Sidebar actions: **New conversation**, search, active/archive switch, per-Session actions, **Built-in browser** and **Settings**.
- Session lists refresh quietly after successful sends and when the window regains focus; no permanent manual refresh button occupies the sidebar.
- Native features: tray behavior, task notifications and optional [Agent Presence](PRESENCE_DESKTOP_BRIDGE.md).
- Advanced: local browser Worker and other Workbench layouts.
- Diagnostics: safe status, local logs, sanitized copy and an optional bounded detail view.
- High-impact actions: restart and quit in a separate section with confirmation.
- The former canvas-level duplicate quick tools are not rendered.

Attachment, microphone and send remain in the composer. Phone and video actions appear once inside the existing **+** menu.

## Desktop tray and Agent Presence

- Closing or minimizing the native window hides it to the tray. Opening
  Workbench restores the running window; **Quit** stops the native shell.
- The old Workbench desktop companion and wake-word runtime are retired.
  A saved companion preference cannot re-enable them. Agent Presence is
  a separate optional app, not part of the Workbench package.
- The web UI does not own a native tray or Presence bridge.

## Built-in browser and Worker

The built-in browser is a human-operated native Workbench window. When its component closure is healthy it works without a configured Agent Worker. It retains its PIN, tabs, bookmarks, history, isolated profile/vault, handoff permissions, pause/takeover and request binding.

The renderer, Electron Host and local Workbench server share one connection-scope contract. A native context contains the configured connection and endpoint, authorization namespace, verified HASHI instance ID and connection epoch. The Host freezes that context before any asynchronous handoff or polling request, and the server force-verifies it before proxying. Changing only the instance or authorization at the same URL therefore invalidates the old browser binding just like changing the URL. Missing or stale scope returns a conflict; it never falls back to whichever connection is currently active, and a later UI switch cannot retarget an already accepted request.

The local browser Worker is an advanced Agent control path. Saving its configuration requires:

- native Windows Python 3.11–3.14;
- a readable HASHI source tree with both browser bridge scripts;
- a readable HASHI instance directory with valid `agents.json`;
- valid instance identity in that folder; if the desktop already knows its bound
  HASHI instance, the IDs must match.

Saving runs local validation and does not require a live HASHI connection or
selected Agent. The Worker validates again against the live instance when it
starts for a hand-off. A mismatched or invalid candidate is not saved.

## Desktop component contract

Development, runtime, packaging and tests share `electron/desktop/component_source.cjs`.

The contract:

- uses the browser source owned by Workbench, not an Aptenra submodule;
- reports source, staged and packaged availability; the retired companion
  is never reported available;
- verifies packaged and staged files against `COMPONENT_SOURCE.json`, including exact file set, size and SHA-256;
- rejects symlinks, path escapes, unexpected files and corrupted manifests;
- exposes only sanitized diagnostics without private paths, credentials, cookies, browsing data or task content.

Source startup may continue in a clearly reported restricted mode if components cannot be prepared safely. A package build fails unless the fixed component closure and manifest validate.

## Themes and languages

Simple exposes Bright, Dark and CLI themes. Narrow and wide layouts must keep the composer and primary controls visible.

The existing nine-locale product set is preserved. Per repository policy, new or changed customer text is translated for English, Japanese, Simplified Chinese and Traditional Chinese. Korean, German, French, Russian and Arabic keep their existing translations and use the English fallback for newly introduced keys. Arabic retains the existing RTL layout rules.


## Maintenance model boundary

This release does not bundle, download or invoke a local model, and it adds no
online maintenance-model setting. Session titles use deterministic local text
handling so the navigation improvement remains available on every supported PC.
Any future maintenance-model component is a separate design and delivery.
## Development and acceptance

Choose focused checks from the [testing policy](TESTING_POLICY.md).
Use `npm run test:simple-upgrade` for Simple Mode, `npm run test:desktop-host`
for desktop host and staging contracts, and `npm run test:desktop` when
Remote Desktop changes. For the packaged browser and real Agent hand-off,
follow [Desktop browser acceptance](DESKTOP_BROWSER_ACCEPTANCE.md).
Simulated component results are separate from the
[HASHI3/Workbench non-production acceptance](NON_PRODUCTION_ACCEPTANCE.md).
