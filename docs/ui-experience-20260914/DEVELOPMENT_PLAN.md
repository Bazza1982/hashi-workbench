# Workbench adaptive UI and PWA experience plan

> Status: approved development plan  
> Planning branch: `feature_UI`  
> Base: `origin/main@0259a6eee0e200fdffd94873ff54fbdfc381906b`  
> Date: 2026-09-14  
> Target terminals: iPhone, iPad, fullscreen Windows PC  
> Excluded terminals: Android and macOS  
> Commercial constraint: no Apple Developer Program, App Store review, or paid platform service

## 1. Product decision

Workbench will use one shared interaction and notification model with three
adaptive presentations:

- **Compact:** iPhone and narrow iPad Split View.
- **Regular:** iPad portrait, common iPad Split View widths, and intermediate
  windows.
- **Wide:** fullscreen Windows PC and sufficiently wide iPad landscape.

Layout is selected by available CSS viewport width. Input refinements are
selected with pointer and hover capabilities. Runtime behavior must not depend
on an iPad, Safari, Edge, or Windows user-agent string.

The same event has the same meaning everywhere. Its presentation may differ:
an answer completing in the currently visible conversation is an inline state;
the same event in another foreground view becomes an in-app banner; the same
event while a Home Screen PWA is backgrounded may become a system push.

This branch is a UI design and UI development branch. It must not add an agent,
model runtime, autonomous action, new HASHI authority, or silently change any
existing command behavior.

## 2. Goals

1. Make iPhone Home Screen usage feel deliberate, responsive, and app-like
   without native packaging.
2. Give iPad a touch-first, two-pane productivity layout rather than choosing
   arbitrarily between an enlarged phone UI and a dense desktop UI.
3. Preserve the speed, density, keyboard operation, and multi-pane advantages
   of fullscreen Windows PC.
4. Add coherent motion, visible press feedback, opt-in sound, in-app banners,
   outbound system sharing, installation guidance, update state, and a safe PWA
   shell.
5. Prepare UI adapters for Web Push and app badging without coupling the UI
   branch to an unfinished backend.
6. Keep each implementation slice small and cherry-pickable so normal
   functional development can continue on `main`.

### Explicit non-goals

- Native iOS packaging, an App Store listing, Swift/Capacitor code, Taptic
  feedback, Live Activities, widgets, Dynamic Island, Siri, or App Intents.
- Pretending that iOS Safari supports Web Share Target.
- Android- or macOS-specific design and acceptance testing.
- Offline execution of HASHI operations.
- Caching API responses, conversations, Cloudflare Access pages, tokens,
  attachments, Canvas documents, or other private user content.
- Animating every stream update, verbose event, or token.
- Custom touch edge-swipe navigation in the first release; native gesture
  arbitration is too easy to make unreliable.

## 3. Current baseline

The existing implementation already provides:

- a stable manifest identity, `display: standalone`, touch icons, theme color,
  and Apple Home Screen metadata;
- a compact layout at `max-width: 759px`;
- safe-area padding, 44 px preferred targets, 16 px mobile form fields, and
  `VisualViewport` keyboard accommodation;
- four compact destinations: Chats, Canvas, Console, and Settings;
- history-backed compact routes and browser Back support;
- preservation of the mounted chat and its in-memory draft while moving among
  compact views;
- unread state and chat-list badges;
- shared motion durations of 120 ms, 200 ms, and 320 ms, plus reduced-motion
  handling in existing animated surfaces.

The missing experience layer is:

- no regular/tablet layout class;
- no page-level navigation choreography;
- no centralized banner or feedback policy;
- no Web Share action;
- no Service Worker, install-state UX, Web Push, or app badge adapter;
- no device-local experience preferences;
- one optional post-send oscillator created only after the asynchronous send
  completes, which is unreliable under iOS audio activation rules.

## 4. Adaptive layout contract

### 4.1 Breakpoints

| Mode | Initial range | Primary target |
| --- | ---: | --- |
| Compact | `0–759px` | iPhone; narrow iPad Split View |
| Regular | `760–1099px` | iPad portrait and medium Split View |
| Wide | `1100px+` | fullscreen Windows PC; wide iPad landscape |

The values are initial contracts, not device recognition. Actual-device testing
may adjust the regular/wide boundary, but the compact boundary stays compatible
with the current mobile policy until an explicit migration test proves
otherwise.

The root should expose one stable attribute such as
`data-layout="compact|regular|wide"`. The existing `.is-mobile` class may
remain as a compatibility alias for compact mode during migration. CSS
`(hover: hover)`, `(pointer: fine)`, and `(pointer: coarse)` queries refine
interaction affordances without changing the structural layout.

### 4.2 Compact / iPhone

- Keep the four-destination bottom navigation and full-screen nested chat.
- Preserve safe areas above the header and below the composer/navigation.
- Use a compact chat header with Back, identity, status, and one overflow menu.
- Keep the composer fixed to the visual viewport and make every primary action
  reachable with one hand.
- Animate drill-in navigation directionally: list to conversation moves
  forward; Back reverses it. Main-tab changes use a shorter crossfade so tabs do
  not appear to be nested pages.
- Present Canvas and Console as focused full-screen work areas; inspectors and
  secondary panels use sheets rather than squeezing the primary surface.
- Long tables, code, and attachments scroll inside their own bounded region;
  they must not widen the page.

### 4.3 Regular / iPad

- Add a slim navigation rail for Chats, Canvas, Console, and Settings instead
  of the phone bottom navigation.
- In Chats, show a 280–320 px conversation column beside the current
  conversation when width permits.
- Opening a conversation replaces only the detail pane; it must not slide the
  whole application as though it were an iPhone.
- Collapse the conversation column behind a toolbar control only when the
  remaining chat width would become unusable.
- Canvas occupies the main area. Its inspector is a bounded overlay sheet at
  narrower regular widths and an adjacent panel at wider regular widths.
- Console cards use one column at the low end of regular and two columns when
  card minimum widths are satisfied.
- Settings use a readable centered measure while retaining the navigation rail.
- Keep 44 px touch targets. Trackpad hover and focus indicators may appear when
  iPad exposes those capabilities.
- Rotating or entering Split View must preserve the active destination,
  conversation, draft, attachment selection, scroll anchor, and unsaved Canvas
  state.

### 4.4 Wide / fullscreen Windows PC

- Preserve the existing desktop header, multi-pane layout, draggable/resizable
  behavior, density, tooltips, and keyboard shortcuts.
- Do not introduce phone-style full-screen route transitions or a bottom bar.
- Add restrained hover, focus, selection, and status transitions.
- In-app banners appear in a bounded top-right stack and must never cover the
  primary command controls.
- Device sound and system-notification preferences are independent of the
  iPhone/iPad settings.
- Browser PWA installation may be offered when Edge/Chrome exposes the install
  event. Hide that control inside the packaged Electron application.
- Electron may use in-app feedback but must not register the browser Service
  Worker or request Web Push permission.

## 5. Motion specification

Motion communicates hierarchy and state; it is not decoration.

| Interaction | Duration | Compact | Regular | Wide |
| --- | ---: | --- | --- | --- |
| Press acknowledgement | 120 ms | scale/brightness | scale/brightness | subtle translate/brightness |
| Selection change | 200 ms | moving tint/pill | rail/list tint | tint/border |
| Main destination change | 160–200 ms | crossfade + 4 px | content crossfade | near-instant crossfade |
| Drill into conversation | 200–240 ms | directional 16–24 px | detail pane 8 px | no page slide |
| Back from conversation | 120–200 ms | inverse direction | detail pane fade | no page slide |
| Message insertion | 160–200 ms | fade + 6 px | fade + 4 px | fade only |
| Banner enter/exit | 200/120 ms | below safe-area top | top-center | top-right |
| Sheet/dialog | 200–320 ms | bottom sheet | centered/side sheet | centered dialog |

Implementation constraints:

- Animate compositor-friendly `transform` and `opacity` wherever possible.
- Do not animate transcript height, Canvas geometry, or every streaming chunk.
- An incoming message animates once when its semantic message record appears;
  subsequent streaming updates modify it without restarting animation.
- Disabled, loading, successful, and failed controls must not shift layout.
- Use the existing 120/200/320 ms design tokens before adding new tokens.
- Under `prefers-reduced-motion: reduce`, remove translation, scaling, and
  looping motion. Preserve only an optional short opacity change.
- Focus rings are immediate and never delayed by animation.

## 6. Feedback and sound

### 6.1 Shared feedback events

The UI layer may present only existing authoritative state transitions:

- local send accepted;
- answer completed;
- approval required;
- request failed;
- connection lost or restored;
- application update available.

Verbose activity, inspections, searches, commands, partial reasoning, and
stream chunks never emit sound or a banner.

### 6.2 Audio lifecycle

Replace the one-shot post-request oscillator with a device-local audio service:

1. Sound is enabled only after an explicit user choice or sound-preview action.
2. That direct action creates/resumes one persistent `AudioContext`.
3. Short local assets or locally synthesized cues are preloaded after unlock.
4. Foreground cues are permitted for send accepted, answer completed,
   approval required, and failure.
5. Background pages do not try to play audio; system notification policy owns
   background sound.
6. Audio failure is silent and never blocks the underlying operation.
7. Every cue has an equivalent visual state and accessible announcement.

Preferences are stored per browser/device rather than synchronized globally.
This permits an audible iPhone and silent office PC.

Recommended first-run behavior: remain silent until the user enables
`Sound on this device` and previews the cue. Do not infer permission from a
send click and do not show a modal on first launch.

## 7. In-app notification policy

Use one centralized policy instead of triggering banners inside individual
components.

| App/device state | Current conversation | Other destination/conversation |
| --- | --- | --- |
| Visible and focused | inline completion only; optional cue | banner + unread + optional cue |
| Visible but unfocused | banner + unread | banner + unread |
| Hidden/background | Web Push when enabled | Web Push when enabled |

Additional rules:

- Deduplicate on a stable semantic event/request identifier.
- Never show both an in-app banner and a system notification on the same device
  for the same visible event.
- Stack at most three banners; coalesce further completions into a summary.
- Approval and failure are assertive; ordinary completion is polite.
- Selecting a banner opens the exact conversation or approval surface without
  automatically performing an action.
- Existing unread state remains the durable in-app source of truth. A banner is
  transient presentation, not a second inbox.
- Notification text must support English, Japanese, Simplified Chinese, and
  Traditional Chinese. Frozen locales use the existing English fallback.

### 7.1 Completion-feedback correction (2026-09-22)

**Approval and scope:** The user asked for historical completion notices that
remain after unread is cleared to be fixed together with the avatar regression.
Frontend Connector owns this Workbench presentation correction; no HASHI runtime
or Core behavior changes.

- Only requests accepted by this Workbench, or newly discovered while a live
  transcript is actively running, are eligible to emit completion feedback.
- Initial transcript hydration and later backlog hydration never become fresh
  completion events merely because their terminal state is observed.
- An ordinary completion banner requires positive authoritative unread state.
  Clearing an Agent's unread state dismisses that Agent's transient completion
  banner.
- Repeated completion banners for the same Agent coalesce to the latest event;
  the global bounded stack remains in force.
- Failure and approval feedback retain their stronger policy and are not made
  dependent on ordinary unread state.

Implementation evidence is recorded separately from live adoption. Focused
red/green policy tests cover hydration silence, live eligibility, per-Agent
coalescing, and clear-on-read behavior; the complete UI-policy suite and
production build remain required before release.

## 8. Sharing

### 8.1 Outbound Web Share

Add explicit user-invoked sharing for:

- a selected message;
- a conversation link;
- a supported artefact/file.

Use `navigator.canShare()` for files and `navigator.share()` only inside a
direct user gesture. Fall back to copy-link, copy-text, or download without
showing a broken control.

Privacy defaults:

- sharing a conversation shares its title/link, not the complete transcript;
- message content is shared only after the user selects that message action;
- private attachments are never uploaded to a third party by the UI;
- cancellation is a normal outcome and does not produce an error banner.

### 8.2 Inbound sharing

iOS Safari does not register a PWA as a Share Sheet target. Do not add an
unused `share_target` manifest member or imply that HASHI will appear as a
native receiving app.

An optional no-cost iOS Shortcut may be specified later for text and URLs:
copy the selected content, open a scoped Workbench route, and require the user
to preview/paste before sending. It must not contain a long-lived shared token,
bypass Cloudflare Access, upload silently, or claim reliable arbitrary-file
support.

## 9. Installation, Service Worker, update, and offline state

### 9.1 Installation UX

- iPhone/iPad Safari, not standalone: expose a dismissible Settings card that
  explains Share → Add to Home Screen.
- Home Screen standalone: hide installation coaching and report the installed
  state.
- Windows Edge/Chrome: show an install action only when the browser provides an
  install event.
- Electron: report the packaged state and hide browser installation controls.
- Never repeatedly nag, and never imply installation is required for ordinary
  foreground use.

### 9.2 Service Worker boundary

Registration conditions:

- production build;
- secure browser context;
- not Electron;
- never the Vite development build.

Initial cache policy:

- network-first HTML;
- runtime-cache immutable hashed JS/CSS and approved icon/font assets;
- no API or WebSocket routes;
- no Cloudflare Access responses;
- no user data, transcript, attachment, Canvas, preview, workflow, or Minato
  response;
- explicit cache version and bounded cleanup on activation.

Offline behavior is an honest shell:

- display application identity and a clear offline/unavailable state;
- never render stale data as current;
- disable consequential operations;
- reconnect and refetch authoritative state when connectivity returns.

Update behavior:

- download a new worker without taking over an active editing session;
- display an `Update ready` banner;
- activate/reload only after user confirmation and only when no guarded draft
  or unsaved edit would be lost;
- provide a safe recovery path if the worker fails.

## 10. Web Push and app badge adapter

Web Push on iPhone/iPad requires an HTTPS Home Screen app, a Service Worker,
and permission following a direct user action. It requires no Apple Developer
membership. Windows browser support is progressive and optional.

The UI branch owns:

- capability detection;
- per-device Settings controls and permission states;
- subscription creation/removal adapter calls;
- notification-click routing;
- badge presentation and foreground suppression policy;
- disabled/unavailable/denied explanations.

A separate functional branch owns:

- VAPID key management;
- authenticated subscription persistence and revocation;
- delivery from existing authoritative completion/approval/failure events;
- retry/expiry handling;
- server tests and operational diagnostics.

Proposed API capability boundary, to be finalized with the functional branch:

- read browser-push capability and VAPID public key;
- register/replace one device subscription;
- revoke one device subscription;
- never send a notification merely because the UI requests one.

Push payloads should contain a request/event identifier, bounded display label,
event kind, and destination route. They should not contain prompts, complete
answers, command output, attachment content, credentials, or private Canvas
data. Notification click fetches authoritative content only after normal
Cloudflare Access and Workbench authentication.

Badge rules:

- derive the foreground value from the existing unread ledger;
- update the Home Screen badge from a push event when supported;
- clear/reconcile after the user reads the authoritative conversation;
- treat the API as optional and never make unread correctness depend on it.

## 11. Device-local Experience settings

Add one `Experience on this device` section:

- Sound effects: off/on, with Preview.
- In-app completion banners: on by default.
- System notifications: capability/status/action.
- Installed-app status and installation help.
- Update ready/current version state.
- Reduced motion: follow the operating system; show the detected state rather
  than adding a conflicting animation preference in v1.

Settings are versioned, local to the device, and resettable. Permission-denied
states explain how to change the browser/system setting without repeatedly
calling the permission API.

## 12. Accessibility and interaction requirements

- Maintain zoom and current VisualViewport behavior.
- Preserve at least 44 px touch targets on coarse pointers.
- Keep visible keyboard focus on iPad hardware keyboards and Windows.
- Use `aria-live="polite"` for completion and connection recovery, and
  assertive messaging only for approval-blocked or failed states.
- Do not use sound, color, movement, or an icon as the only indication.
- Do not steal focus when a banner appears.
- Dialogs/sheets trap and restore focus; Escape works with a keyboard.
- Touch press styling must not suppress text selection inside messages.
- Support dark, bright, and CLI themes using existing semantic tokens.
- New customer-visible strings are supplied in English, Japanese, Simplified
  Chinese, and Traditional Chinese.

## 13. Proposed UI architecture and ownership

Prefer additive, isolated modules:

- `src/features/ui-experience/layoutMode.js`
- `src/features/ui-experience/useLayoutMode.js`
- `src/features/ui-experience/feedbackPolicy.js`
- `src/features/ui-experience/WorkbenchFeedbackProvider.jsx`
- `src/features/ui-experience/FeedbackBannerHost.jsx`
- `src/features/ui-experience/audioFeedback.js`
- `src/features/ui-experience/shareWorkbenchContent.js`
- `src/features/ui-experience/installExperience.js`
- `src/features/ui-experience/pwaRegistration.js`
- `src/design-system/patterns/adaptive-workbench.css`
- `src/design-system/patterns/experience-feedback.css`

Policy modules must remain dependency-light and testable without a browser.
Browser APIs are behind narrow adapters so unsupported environments return a
normal capability result instead of throwing.

Integration points:

- `App.jsx`: provider host and layout attribute.
- mobile Workbench composition: compact compatibility and regular navigation.
- Settings: device-local controls.
- chat/unread controller: observe existing semantic transitions.
- Canvas/Minato: presentation classes only; no operation changes.

High-conflict files currently used by functional chat work include
`AgentPanel.jsx` and `chat-panel.css`. Early UI slices should avoid them:
build providers, policies, banners, adaptive layout, and additive CSS first.
Extract the existing send cue through a small integration commit only after
the active chat changes land. Server files are outside this branch.

## 14. Parallel development and merge strategy

The `feature_UI` branch lives in a sibling worktree and starts from the
current remote `main`. The dirty/running main worktree is not switched or
cleaned.

Rules for parallel safety:

1. Rebase or merge committed `origin/main` changes into `feature_UI`
   regularly; never copy uncommitted files from the running main worktree.
2. Prefer new modules and additive CSS over broad edits to shared components.
3. Keep commits aligned to one slice so they can be reviewed or cherry-picked
   independently.
4. Do not mix server Push work into UI commits.
5. Put any unavoidable `AgentPanel.jsx` integration in its own late commit.
6. Every UI commit includes relevant policy/source-contract tests.
7. Resolve semantic conflicts with the current functional behavior; do not
   restore an older snapshot merely to make a rebase clean.

Recommended commit sequence:

1. planning document and acceptance contract;
2. layout-mode and feedback policy primitives/tests;
3. additive shared motion and banner host;
4. regular/iPad composition;
5. audio lifecycle and outbound sharing;
6. install/update UI and production-only Service Worker;
7. Push/badge UI adapter;
8. late chat integration and full validation.

## 15. Development slices

### Slice A — low-risk quick wins

- Press, selection, message-entry, menu, dialog, and banner motion.
- Reduced-motion source-contract tests.
- Banner host with synthetic policy fixtures.
- Outbound message/link sharing with copy fallback.
- Device Experience settings shell.

No backend or restart dependency.

### Slice B — adaptive iPad layout

- Add regular layout policy and navigation rail.
- Two-pane Chats; adaptive Canvas inspector; responsive Console cards.
- Rotation/Split View state preservation.
- Fine/coarse pointer refinements.

No backend dependency.

### Slice C — reliable foreground feedback

- Persistent, explicitly unlocked audio service.
- Replace the existing post-await one-shot cue.
- Bind completion/approval/failure to centralized feedback policy.
- Verify foreground deduplication and per-device preferences.

No backend dependency. Integration may touch active chat files and therefore
lands after their functional changes.

### Slice D — PWA shell and lifecycle

- Installation state/help.
- Production-only Service Worker.
- Safe static-asset caching, offline shell, and update-ready flow.
- Browser/Electron guards.

Requires a production build and installed-PWA verification, but no Apple
registration.

### Slice E — Web Push and badge

- UI adapter and Settings states on `feature_UI`.
- Server subscription/delivery implementation on a separate functional branch.
- Merge only after the contract and privacy review pass.

Requires a Workbench server deployment/restart to activate backend endpoints;
it must not require a HASHI runtime restart.

### Slice F — optional no-cost iOS Shortcut

- Write a limited text/URL capture specification.
- Require an authenticated, reviewed draft in Workbench.
- Ship only if it does not require embedded secrets or an Access bypass.

This is not a release blocker and is never described as native Share Target
support.

## 16. Validation matrix

### Automated policy and source checks

- layout classification at 320, 375, 390, 430, 744, 768, 820, 1024, 1100,
  1366, 1440, and 1920 CSS px;
- route/draft preservation across compact, regular, and wide transitions;
- feedback policy for focused, unfocused, hidden, denied, and unsupported
  states;
- banner deduplication and stack bounds;
- audio locked/unlocked/suspended/failure lifecycle;
- share, copy, and file-capability fallbacks;
- Service Worker registration guards and cache-deny patterns;
- notification capability, permission, subscribe, revoke, and badge fallbacks;
- all three themes and required new translations.

### Browser/device acceptance

| Target | Required scenarios |
| --- | --- |
| iPhone Safari | compact layout, keyboard, install help, sharing, denied permissions |
| iPhone Home Screen | standalone launch, safe areas, audio unlock, update, Push/badge |
| iPad portrait | navigation rail, two-pane chat, touch targets, sheet inspector |
| iPad landscape | regular/wide transition, Canvas, keyboard/trackpad |
| iPad Split View | compact/regular transition without losing state |
| Windows Edge/Chrome fullscreen | wide layout, keyboard, hover/focus, optional PWA install/Push |
| Windows Electron fullscreen | wide layout, in-app feedback, no browser SW/Push prompt |

Actual iPhone/iPad Safari and installed Home Screen testing is mandatory;
desktop WebKit emulation is evidence but not certification.

### Regression commands

- targeted new Node policy tests;
- `npm run test:ui-policy`;
- `npm run build`;
- existing mobile Workbench checks;
- existing chat, unread, Canvas, Minato, import/export, preview, and Electron
  contract checks proportional to touched files.

### Performance acceptance

- pressed feedback begins within the next animation frame;
- ordinary navigation choreography completes within 240 ms;
- streaming does not repeatedly create animations or AudioContexts;
- no layout shift in composer, transcript, header, or navigation;
- no long-running work is added to scroll handlers;
- resizing/rotation settles without a render loop;
- no unbounded banner, subscription, or cache growth.

## 17. Risks and controls

| Risk | Control |
| --- | --- |
| Stale UI from Service Worker | production-only registration, bounded versioned cache, user-confirmed update |
| Cloudflare login accidentally cached | explicit route/content exclusion and network-first navigation |
| Duplicate phone/iPad/PC notifications | per-device subscription, visibility suppression, semantic event IDs |
| Office PC unexpectedly plays sound | explicit local opt-in and preview |
| Desktop becomes slow or toy-like | wide-mode restrained motion; no page slides |
| iPad treated inconsistently | width-based regular mode plus pointer capability |
| Streaming transcript stutters | animate semantic insertion once, never chunks/layout |
| Functional branch conflicts | additive modules/CSS and late isolated chat integration |
| Sensitive data in Push/share | minimal payloads and explicit user-selected sharing |
| Unsupported API breaks UI | feature-detected adapters and normal fallbacks |

## 18. Definition of done

The plan is complete in product terms when:

- iPhone, iPad, and fullscreen Windows PC each receive the intended layout and
  choreography without OS user-agent layout branches;
- compact/regular/wide transitions retain all user work and authoritative
  application state;
- foreground feedback is meaningful, deduplicated, accessible, and silent
  until locally enabled;
- outbound sharing has safe fallbacks;
- PWA install/update/offline behavior is honest and does not cache private
  content;
- Push/badge UI is capability-driven and has no hidden permission prompt;
- Windows Electron remains free of browser Service Worker and Push side
  effects;
- existing HASHI authority, operations, Canvas, Minato, Kasumi,
  import/export, preview, themes, and locale behavior remain intact;
- required automated checks and actual-device acceptance pass;
- the branch is updated against current `main`, with any chat integration
  conflict resolved in a dedicated reviewed commit.

## 19. Release recommendation

Release quick wins and the regular/iPad layout first because they are UI-only,
reversible, and immediately visible. Follow with the production PWA shell.
Integrate Web Push only after its separate server contract passes privacy,
authentication, and actual-device tests.

This order delivers most of the perceived native quality without Apple
registration while keeping the higher-risk lifecycle and backend work isolated.
