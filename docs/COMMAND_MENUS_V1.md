# Workbench command menus v1

This source candidate uses the existing Remote HMAC connection. No tokens,
agent runtimes, autonomous decisions, or secondary command/model catalogs are
introduced. The server sends a bounded opaque operation through the existing
authenticated Backend API admin-command endpoint and `runtime.slash` Worker RPC.
HASHI shared API and Supervisor processes require no menu-specific code.

## Quoted command input

Command recognition uses only the new reply body in a valid quote envelope.
Quoted source text never supplies a command. The command UI carries the bounded
quote as untrusted `reply_reference` data independently of its authenticated
Session/generation binding. A compatible HASHI Functions version consumes that
reference for message-producing commands such as `/delay`; the PAO delay owner
serializes the existing quote envelope around the delayed message and retains
the original schedule/idempotency behavior. Other control commands retain their
normal command meaning. An older HASHI rejects the added field rather than
sending the command to a model. Deploy the paired Functions change before using
quoted delayed messages. Normal quoted chat and attachment admission are unchanged.

## User behavior

Type `/` or open `+ → Commands`. Command names and descriptions come from the
connected Agent's canonical registry. The picker filters locally and supports
keyboard navigation. Selection **inserts** the command; it never executes it.
An existing ordinary draft, typed command arguments or attachments are not
silently replaced. Menu discovery does not create a chat Session.

Messages returned by commands display their supplied button rows. Callback
buttons invoke an issued action, not a model prompt. Text/markup changes update
the original card using a stable identity. Existing confirmation, Back, Cancel
and selected markers come from HASHI. When a Session-manager button changes
the active Session, Workbench carries that same card into the selected view
while loading its transcript. The original message stays in its publishing
Session. Menus can be closed independently of their command's business actions. Expired/failed projections can be locally dismissed;
this is not a rollback of an operation.

The component is shared by desktop Chat Mode, Lineup panels and mobile chat and
uses existing theme tokens. The input retains its three-column mobile layout;
the optional picker occupies a temporary row, rather than adding a fourth
permanent composer button. The current favicon/app icons are not changed.

## Boundaries

- `command_ui_proxy.js` forwards only one encoded command transport through the
  existing `HashiGatewayClient` and authenticated `/api/admin/command` path; its
  decoded fields are bounded and allowlisted, and it never accepts a route,
  token, raw callback or authoritative actor from browser input.
- The proxy snapshots an enabled connection, fences replies after selection or
  endpoint changes and supplies a process-bound connection key.
- The React context is only transport plumbing, not a second runtime store.
- HER v3 effort controls read the selected Provider/model's choices from the
  HASHI Backend catalogue. The Engine's top-level effort list is not a substitute
  for Provider-specific options, and ambiguous Provider matches hide the control.
- Plain slash submissions retain the established post-command refresh. Button
  actions reconcile `/api/config` and `/api/sessions` without reloading all
  transcripts, resetting drafts or rebuilding the command registry. This also
  updates cross-Agent actions such as Start. Catalogue/Close cause no such read.
- A current-page menu projection survives transcript hydration; revisions and
  deletions also update a frozen history-reading window. Unrelated historical
  messages and scroll-follow policy remain owned by existing components.
- Menu state is not persisted in browser storage. Reload/restart requires
  reopening the command. Configuration changes still persist through HASHI's
  existing writers when the command supports persistence.
- Client request IDs provide bounded replay fencing, not durable exactly-once.
  There is no automatic write retry or callback-to-slash/model fallback.
- New local UI text is supplied for en/ja/zh-CN/zh-TW; other existing locales keep
  their translations and fall back to English only for new keys. HASHI's own
  menus retain its current language catalogue support (en/zh-CN at the baseline).
- Local legacy/direct-API mode has no dynamic-menu admission in this version.
  An older Worker cannot mistake the reserved transport for the original slash
  command and receives an upgrade-required result without replay. A
  missing/invalid connection credential is not bypassed.

## Verification

The kit contains executable policy, proxy, controller-boundary and installation
safety tests. Its static-DOM CSS smoke is not a React application test. Run the
existing `npm run test:ui-policy` and `npm run build` in this assembled checkout
and perform the mobile/Desktop canary before promoting the change. Neither
complete build nor native Electron/iPhone/live HASHI behavior was claimed by the
sandbox results. Keep `vite.config.js`, dependencies, launchers, local connection
state, Cloudflare and previous H icons unchanged.

The assembled correction was verified locally on 2026-09-12: the authenticated
admin-command routing regression failed before the proxy fix and passed after
it; the server suite passed 373 tests, UI policy passed 255 tests, and the
production build completed. The development server adopted the proxy through
its existing file watcher. End-to-end menu behavior remains gated by the
selected HASHI Agent adopting its Worker-owned transport through `/reboot`;
no HASHI restart or shared Functions replacement is part of this design.
