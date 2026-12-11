# Mobile Workbench

## Scope

The browser uses the compact presentation at 759 CSS pixels or narrower and
the regular presentation at 760–1099 pixels. On a phone-sized screen (up to
959 by 500 CSS pixels in either orientation), a short landscape window also
uses compact presentation. A short desktop or tablet window keeps its normal
width-based layout, including on a touch-enabled computer; touch alone is not
used to identify a phone. If screen dimensions are unavailable, the browser
falls back to the width-based layout. Wide windows keep the existing desktop
presentation and saved layout preference.

This is a frontend composition change: the same Workbench controller, HASHI
connections, authentication, API actions and agent state are used. No provider,
server, Vite, tunnel or generated theme-token changes are required.

The default small-screen home is a name-only chat list. There are no agent
avatars in that list, invented unread counts, group-chat features, accounts,
push notifications or extra model settings. Navigation glyphs are inline SVG,
not a new icon dependency. All surfaces use the existing theme tokens. New
navigation labels support English, Japanese, Simplified Chinese and Traditional
Chinese; other existing locales retain their current text and use English for
the new labels.

## Navigation and behavior

- **Chats:** existing agent list, real status, last message and timestamp. Tap
  a name for a full-screen conversation. The compact conversation header keeps
  the Agent identity centred between equal left and right action rails; Phone
  and video entry points live in the composer's existing More menu instead of
  competing with the title. Phone still owns Live Phone and video still owns
  direct Call for the selected Agent and Session. An active entry returns to
  its current call. Tap the conversation name for the existing agent overview;
  the ellipsis opens existing per-agent runtime controls and
  activation/deactivation. Browser Back and the back button work. Desktop keeps
  its fixed header call controls.
- **Canvas:** the actual spatial Canvas, not a replacement document database.
  The tool strip scrolls horizontally; existing menus, resource shelf, node
  list and contextual inspector remain available. Inspectors use the available
  width. Import/export, approvals and workflow blocks remain available,
  including HAL. The embedded Kasumi editor and its creation/import actions
  are retired from Canvas. See [Canvas and HAL](CANVAS_HAL.md).
- **Console:** existing Minato operational surface, with stacked cards and
  controls. Existing consequential-action confirmations remain in place.
- **Settings:** the existing header's HASHI connection, theme, language,
  resource readings and connection state. A checkbox shows or hides inactive
  Agents in the shared Chat list; active-but-offline Agents stay visible.
  The Backend card includes **Remote Diagnostics**, which can check a saved
  target without changing the active Chat backend. Choose **Remote Desktop**
  in Settings to open the Windows desktop surface. Desktop layout preference
  and the existing multi-agent Workspace entry are also available here.

Returning from the list, Settings or another view keeps the current
conversation's draft and attachments. The same Workbench can sync drafts
within their connection, Agent and Session scope. Device edits that conflict
remain recoverable. See [draft rules](WORKBENCH_DRAFT_DEVICES.md). Open
**Notepad** from the Agent menu for saved notes. It supports full screen and
appending to the current chat draft for review before sending.

Mobile Enter inserts a newline instead of invoking desktop Enter-to-send,
including during input-method composition. Send and Stop reuse the existing
buttons/actions. The composer grows to a bounded height; long code/tables
scroll within the message. VisualViewport updates and safe-area padding keep
navigation/composer within the available viewport without disabling zoom.
The expanded composer stays above the virtual keyboard. iOS IME fixes protect
unconfirmed Pinyin during ordinary focus and layout changes; explicit Clear
still clears the composition. Recording can continue while the Agent is
working in a supported live chat. Microphone access still depends on origin
security, device permission and the active media route.
While the field owns the native session the composer only grows, and only when
the text needs another row: the height is written on the next animation frame,
never inside the keystroke's layout pass, the timer that ends the post-focus
window, or the task that commits an IME candidate; it is never re-measured by squashing
the field, and it settles back after the field is left, cleared or sent. The
toggle slots are reserved at all times so the first character never changes the
text width. Send and Clear end the editing session instead of pinning focus
while the value is rewritten, which is what left WebKit with a stale
`UITextInput`.
Viewport updates coalesce one animation-frame read and one bounded 300 ms
settling read after resize, orientation, page restoration and blur. A geometry
change that arrives while the field owns the session is not discarded: it is
applied once the bounded post-focus window ends, because the keyboard rise
lands there and no further event follows it. Focusing the composer or
committing a candidate never rewrites the page height.
Event listeners and pending work are removed on cleanup. Text size
adjustment stays at 100% to avoid rotation inflation without disabling pinch
zoom. Drafts and the current conversation survive these presentation changes.
Panel-level pinned messages remain above the transcript. Workbench no longer
adds global, Simple-mode or pinned reboot banners; existing canonical Agent
messages are the only reboot announcement. No hidden banner is acknowledged
as having been displayed.

## Live Phone presentation

Live Phone presentation belongs to the Frontend Connector. It does not change
the HASHI call protocol, provider selection, model selection, Agent context or
transcript authority.

- The first call on a browser shows one concise microphone/provider/transcript
  disclosure. Acceptance is remembered locally. Later taps start calling
  directly; provider, model and `/phone` configuration prose do not interrupt
  the call path.
- At 759 CSS pixels or narrower, an active call covers the viewport and safe
  areas. Agent identity, call status and duration stay above a scrolling live
  transcript; mute and hang-up controls remain reachable at the bottom.
- On desktop the same call content occupies a floating 360 × 640 CSS-pixel
  window, reduced to the available viewport. Drag its title or use the arrow
  keys while the title is focused; Shift increases the keyboard step. The
  window stays within the visual viewport, including after resizing.
- Minimize leaves the name, call state, duration, mute/reconnect and hang-up
  controls available in a small bar. Expand restores the window. Display
  position and minimization are local preferences, without call identity or
  conversation content. Restricted browser storage does not prevent calling.
- There is one Phone host in the application theme container. Chat no longer
  embeds a second call panel, so opening a call does not resize chat history or
  its composer. Moving, minimizing, navigating and changing theme preserve the
  same call presentation and do not restart media. No desktop-wide backdrop
  intercepts interaction with the rest of Workbench.
- Identity stays attached to the originating call and instance when Workbench
  selection changes. The text Minimize call button only collapses the window;
  it does not change the selected conversation or connection.
- Action labels derive only from HASHI's canonical action state: accepted,
  running, verified, failed, unknown or cancelled. Only a verified result is
  presented as completed, with a server evidence reference. Without a real
  action, there is no activity label.
- Every theme keeps the same familiar phone anatomy. Existing Workbench theme
  tokens own colour, background, imagery and typography. A theme may vary the
  avatar/control shape and restrained call animation without moving the main
  controls or changing their meaning.
- A short dial cue is followed by repeating ringback while the connection is
  being established. Ringback stops on connection, cancellation or failure.
  Busy/conflict responses use a busy cue and label; network, permission and
  service failures remain distinct failures instead of pretending to be a busy
  line.
- The selected familiar phone family is the classic North American pattern:
  350+440 Hz dial cue, 440+480 Hz ringback at two seconds on/four seconds off,
  and 480+620 Hz busy at half a second on/half a second off. Non-busy failures
  use the distinct international 950/1400/1800 Hz SIT sequence.
- Reduced-motion preferences disable optional animation. Ending a call returns
  to the existing conversation; call transcripts continue to use the existing
  HASHI persistence path.

Floating-window behavior is checked in an isolated Chromium instance:

```sh
node --test src/features/live-call/liveCallWindow.browser.test.js
```

The focused checks cover pointer/keyboard movement, unchanged chat geometry,
minimize/restore/navigation continuity, reload and viewport bounds, mobile
portrait/landscape, all catalogue themes and the four maintained locales,
canonical action presentation and recovery/hang-up controls. The pre-fix
desktop-size scenario fails because the prior card is 720 pixels wide rather
than 360. These checks do not establish actual microphone, provider audio or
physical phone acceptance.

The media boundary accepts a qualified server-selected protocol descriptor;
only the existing OpenAI Live codec is currently qualified in this client.
Media readiness and local input activity are separate from transcript and
playback observations. Playback-time progress with observed model output is
an estimated playback signal, not proof that a particular sentence was heard.
Delayed events, recovery notices and callbacks from a retired call cannot
change a newer call. Explicit hang-up after a startup fault preserves the
fault observation and submits a separate user termination request.

Node 22 focused checks on 2026-09-30 passed 150 tests across Phone transport,
controller, API/proxy, presentation, existing voice/chat integration, mobile
layout and theme contracts. These are offline implementation checks; runtime
adoption and physical microphone acceptance remain separate release evidence.

Canvas and Minato are mounted only while selected, avoiding hidden editors
listening to keyboard shortcuts or executing actions. Their existing save and
unmount behavior is unchanged.

Mobile navigation uses the `#wb/` fragment namespace, for example
`#wb/chats`, `#wb/chats/agent-id`, `#wb/chats/agent-id/controls`,
`#wb/canvas`, `#wb/console`, and `#wb/settings`. It does not add server routes or
change the saved desktop layout when a mobile tab is selected.

## Verification

Run the dependency-free navigation and source-contract checks:

```sh
node --test src/features/mobile-workbench/mobileLayoutPolicy.test.js
```

They are also included in `npm run test:ui-policy`.

Development verification for this change: 13 navigation/source-contract tests
passed; changed JS/JSX parsed/transpiled; mobile CSS parsed. An isolated Chromium
fixture exercised the actual new App, ChatMode, Header and navigation hooks
with test doubles for the existing controller, AgentPanel, Canvas, Minato and
overview boundaries. Its 87 assertions covered navigation, current draft and
attachment retention, mobile Enter, sending, desktop/mobile resize, reduced
viewport height, language/theme selection, and outer overflow at widths 320,
390, 430 and 700 in the three themes. This fixture used locally available
React 18.2 and an inspected base-style subset, not the repository's full
production dependency bundle. No generated fixture data or screenshots are
committed.

The isolated checks do **not** certify a full application build, live HASHI
requests, Canvas/Kasumi editing, or iOS keyboard behavior. The full build/test
suite could not be run in the dependency-limited editing environment. Before
releasing, run the existing project build and test suite in a complete checkout,
then check on an actual phone:

1. Open a long conversation; type Chinese/English, paste an attachment, send,
   and stop a running request. Confirm that the keyboard does not cover Send.
2. Visit controls, details, list and Settings; return to the same conversation
   and confirm its unsent draft remains. Reload only after saving the draft.
3. Exercise Canvas menus, inspector close, node list, imports/exports and the
   embedded editor; verify Minato operations and confirmation/cancel paths.
4. Resize between mobile and desktop; compare all three themes and languages.
5. Confirm that backend switching resets the current chat instance and that
   offline/unavailable states still come from the real backend.

### Live Phone verification, 2026-09-29

The disclosure, busy/failure classification, bounded audio cues, theme ownership
and mobile full-screen contracts have focused regression coverage. The complete
UI policy suite passed 646/646 and the production build completed successfully.
An isolated Chromium visual review covered 320x568, 390x844 and 430x932 in Dark,
WhatsApp, WeChat, Telegram and Teams themes; the phone screen filled each
viewport without card overflow. This is implementation and visual evidence,
not a substitute for one real microphone call on the target phone.
