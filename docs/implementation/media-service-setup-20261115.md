# Reachable Phone, Call and Translate service setup

The header and Simple composer contain exactly three media entrances: /phone,
/translate and /call. Mobile More actions reach the same launcher. All entrances
remain clickable while configuration is missing, discovery fails or media is
busy. They open status and settings; an active entrance returns to its existing
call. The standalone "unverified" badge/popover is removed.

The settings dialog offers canonical provider/service choices, private API-key
entry where the selected instance reference is editable, a Translate
node/service/discovery connection editor, and explicit connection testing.
Existing text-input command choices use the same shared renderer as chat menus.
A configured service does not require a successful test before Start. Start
retains existing Session, foreground, privacy, camera and transport protections;
Phone, Call and Translate never substitute for one another. The setup dialog
closes after an explicit startup result (`true` or `{ok:true}`); undefined, null
and unrelated truthy values do not confirm startup. Translate may instead
return `{next:'translation_setup'}` after opening its direction dialog. This is
an explicit navigation handoff, not media success: only Start in that second
dialog acquires media and creates the interpretation call.

The same-origin 16 KiB operation proxy pins the existing Remote HMAC connection.
Only status/save_key/save_binding/test and their strict fields are forwarded.
No arbitrary upstream URL, principal, secret name or copied catalogue is
accepted. Endpoint settings are validated by the canonical Compute owner,
rather than used directly by the frontend proxy. Keys and private references
are stripped from responses and excluded from opt-in request/upstream logs.
Frontend connection authentication and provider API-key rejection have different
messages and recovery actions.

Settings are scoped to the selected connection, Agent, canonical Conversation
Session/generation and online view. Changes/departure abort stale results.
Offline reading cannot issue settings reads, saves, tests or starts.
An uncertain save clears the editor and locks further writes until explicit
readback. Source revision checks reject stale browser requests after the source
version changes. Saving, changing canonical choices or a successful test immediately refreshes
Phone, Translate and Call discovery without starting media.

A connection test contacts only selected APIs/discovery endpoints. It does not
prove speech generation, physical microphone/playback, full-call acceptance or
running backend adoption. Native services without a supported probe explain the
limitation and retain normal usage. Instance-managed environment/file/vault
credentials remain managed at that source.

Verification:
- Entry and launcher policy: src/features/call/serviceEntry.test.js.
- Existing Call/Phone/Translate controller, rendering and command-menu tests.
- Proxy and actual observability privacy tests: server/media_service_*.test.js.
- Chromium/WebKit desktop/mobile flow: tests/media_service_setup.browser.test.mjs.
  This uses real React/browser controls and isolated wire-format API fixtures;
  it is not a claim of an external provider call.
- The matching HASHI contract is docs/HASHI_MEDIA_SERVICE_SETUP.md in the backend
  repository. Both PRs are required for the full setup/configuration capability.
