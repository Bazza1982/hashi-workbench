# HASHI Workbench /call UI/UX Design Specification

**Status:** UI baseline with user-approved 2026-10-06 fixed-entry update

**Date:** 2026-10-06

**Scope:** Workbench UI only + /call command-menu presentation contract

**Repository baseline:** `Bazza1982/hashi-workbench-v2@main`

**Non-goal:** This document does not redesign the /call backend pipeline. It defines the user-facing interaction and visual system that should sit on top of the existing backend-authoritative call selection/configuration model.

---

## 1. Product intent

The user has two persistent calling entries in Workbench:

- Phone icon = start/return to the independently configured `/phone` call.
- Camera-shaped icon = start/return to the independently configured `/call`
  call. Its camera starts off; camera sharing is enabled inside the call panel.
- Each unconfigured entry is hidden. There is no next-call engine switch.
- The user never needs to understand `/phone` vs `/call` during an ordinary call.
- `/call` remains visible only when the user intentionally opens its configuration command.
- The call UI belongs to the **current Workbench design system and active theme**; it is not a separate “AI video conference app”.

The existing architecture already points in this direction:

- `src/themeCatalog.js` defines 12 themes.
- `src/design-system/theme-tokens.css` owns visual tokens.
- `src/features/live-call/*` already provides a global call owner, responsive call card and call controls.
- `src/features/command-menu/*` already provides the backend-authoritative command UI transport.

The redesign should therefore **reuse those ownership boundaries** rather than inventing a second UI framework.

---

# 2. Core interaction model

## 2.1 Header entry

The chat header keeps two familiar actions:

```text
┌─────────────────────────────────────────────────────────────────────┐
│  [avatar] 月如                         [ ☎ ] [ ◉▶ ] [ ⋯ ]          │
│           在线 / current agent                                     │
└─────────────────────────────────────────────────────────────────────┘
                                           voice   video
```

Recommended semantics:

| Current state | Phone | Camera |
|---|---|---|
| No active call | Start `/phone` | Start `/call` with camera off |
| Active `/phone` | Return/expand its bound call | Visible if configured; start disabled |
| Active `/call` | Visible if configured; start disabled | Return/expand its bound call; preserve camera state |
| Same-engine call with another Agent | Return to the bound `/phone` owner | Return to the bound `/call` owner |
| Entry not configured | Hide | Hide |
| Configured but temporarily busy | Keep visible; disable start | Keep visible; disable start |

The header camera-shaped button is a `/call` entry only. It never enables,
upgrades or toggles camera sharing. Camera control belongs inside the call panel,
and `/call` remains available when its optional vision service is unconfigured.
Simple keeps the same shared pair in a persistent row above the composer, since
its ordinary chat header is intentionally hidden. Phone capability and Call
readiness remain the owners of visibility; a remote busy indication disables
new dialing without hiding configured entries.

Both entries bind the currently selected, owned active conversation, including
the fresh conversation created by Simple. Starting a call does not change the
Agent's primary conversation. Current context generation, owner and Agent must
still match; archived, deleted and activity Sessions are not callable. A busy
entry describes the line as busy rather than reporting unavailable configuration.
After startup, selecting a different Agent or conversation is background reading
and does not retarget or hang up the foreground call. Its return entry restores
the bound call without redialing. An observed reset of that same bound Session,
connection replacement, read-only state or competing engine still closes media;
HASHI validates the frozen binding on every poll and media operation.
If native camera permission is refused, camera capture remains off and no image
is uploaded. Once HASHI confirms camera-off, an existing listening microphone
resumes on the same call. A localized permission notice remains visible instead
of being cleared by that confirmation. Unknown camera-off outcomes continue to
block input until resolved; hangup and background cancellation never restart it.
Permission and recovery notices sit outside the scrollable call body, immediately
above the fixed controls. They remain fully visible without scrolling; a DOM
text match alone does not prove that the caller can see the guidance.
Its row participates in layout so attachment, microphone and send controls cannot
cover either call entry, including on a narrow viewport.

---

# 3. Desktop call surface

## 3.1 Preferred desktop anatomy

The current full card is visually taller than necessary for a Workbench overlay. The redesigned default should be **compact enough to keep work visible**, while still feeling like a real call.

Recommended default width: **360–440 px**.

Recommended max height in ordinary voice mode: **~360 px**.

Video mode may grow to **420–520 px** depending on viewport.

### Voice call — expanded

```text
                                  ┌────────────────────────────────────┐
                                  │  ● 月如                  02:14  ▾ │
                                  │    语音通话 · 已连接               │
                                  │                                    │
                                  │              (头像)                │
                                  │               月如                 │
                                  │            可以说话                │
                                  │                                    │
                                  │  “刚才那件事，我们继续。”          │
                                  │                                    │
                                  │      ◉          ▣          ●       │
                                  │     静音       摄像头       挂断    │
                                  └────────────────────────────────────┘
```

### Design rules

1. **Agent name is the title**, not “Live Phone”, “/call”, provider or instance.
2. Secondary line contains:
   - “语音通话” or “视频通话”
   - current truthful state.
3. Duration is visible but visually quiet.
4. The avatar is **medium**, not the dominant visual object.
5. Default transcript area shows only the **latest useful utterance**, max ~2–3 lines.
6. The complete transcript stays in the chat.
7. Controls remain in **fixed positions** so status/transcript changes do not move the hang-up button.

---

## 3.2 Desktop minimized state

Minimizing must not imply ending or muting.

```text
┌──────────────────────────────────────────────────────────────┐
│ ●  月如 · 语音通话   02:14     🎙 on   📷 off     [展开] [挂断] │
└──────────────────────────────────────────────────────────────┘
```

Recommended behavior:

- Dock near the lower edge of Workbench, above composer/system overlays.
- Click body or “展开” = restore.
- Hang up remains directly reachable.
- Show microphone/camera state as icon + state, not color only.
- Switching chats does **not** change the bound Agent.
- If the user switches to another chat, the minimized bar still reads the original Agent’s name.

Do **not** use × for minimize.

Use a clear minimize/chevron control.

Hang-up remains a phone-end icon with danger treatment.

---

# 4. Video call surface

## 4.1 Expanded video call

The user camera is the meaningful visual content. Do not fake a two-person video conference where the Agent side is only a static avatar.

```text
                                  ┌────────────────────────────────────┐
                                  │  ● 月如                  03:42  ▾ │
                                  │    视频通话 · 已连接               │
                                  │                                    │
                                  │  ┌──────────────────────────────┐  │
                                  │  │                              │  │
                                  │  │        我的摄像头画面         │  │
                                  │  │                              │  │
                                  │  │  ● 画面已共享                │  │
                                  │  └──────────────────────────────┘  │
                                  │                                    │
                                  │ [头像] 月如 · 正在准备回复          │
                                  │ “我看到了，你现在拿着……”          │
                                  │                                    │
                                  │      ◉          ▣          ●       │
                                  │     静音      关闭摄像头      挂断  │
                                  └────────────────────────────────────┘
```

### Video state wording

Use only states the system can actually prove:

- 摄像头已开启 = local device active.
- 画面正在共享 = backend has received current frame/observation.
- 画面更新中 = local camera exists but current backend observation is pending/stale.
- 画面共享已暂停 = background/browser/device condition interrupted updates.
- 摄像头已关闭 = no new visual input is being sent.

Never show “Agent 正在看” merely because local preview is visible.

---

# 5. Conversation state language

The UI should expose **human interaction state**, not pipeline state.

| System condition | User-facing state |
|---|---|
| Acquiring transport/media | 正在连接… |
| Connected, listening | 可以说话 |
| Microphone muted | 麦克风已静音 |
| User speech detected | 正在听 |
| Turn accepted / agent generating | 正在准备回复 |
| TTS actually playing | 正在说话 |
| Current TTS stopped by user | 已停止播报 |
| Long task accepted | 正在处理你的任务 |
| Recoverable call interruption | 通话中断 · 可重新连接 |
| Service unavailable | 暂时无法连接 |
| Camera stale | 画面更新中 |
| Camera unavailable | 当前仅支持语音 |

Avoid:

- “Transcribing”
- “Submitting to Agent”
- “ASR complete”
- “TTS pending”
- provider/model names
- route names
- connection IDs

Those belong in diagnostics, not the ordinary call surface.

---

# 6. Call controls

## 6.1 Persistent primary controls

The bottom control row should have **three stable slots**:

```text
       [ microphone ]      [ camera ]        [ hang up ]
            静音            摄像头              挂断
```

Rules:

- Touch/click target >= 44×44 CSS px.
- Desktop visual icon target ~48–58 px depending on theme.
- Mobile visual icon target ~56–64 px.
- Labels remain visible on mobile and recommended on desktop.
- Mute and camera state use crossed icons + label; never color alone.
- Hang-up is the only strongly destructive control.

## 6.2 “Stop speaking” is contextual, not a fourth permanent primary button

When Agent audio is playing, show a contextual action above the control row:

```text
              月如正在说话
        [ ■ 停止当前播报 ]
```

After activation:

- audio stops quickly;
- call remains connected;
- microphone returns to listening according to the turn policy;
- already accepted work is **not cancelled**.

This action disappears when no Agent audio is playing.

Do not shift the three primary controls when it appears.

## 6.3 Camera switching

Approved 2026-10-13: when more than one camera is available, expose a separate
44×44 switch control inside the video preview. It is not a fourth bottom-row
control. Call startup still acquires only one default camera; camera discovery
after permission must not open every device.

The control uses a recognizable camera body with two compact swap arrows, not
bare full-width directional arrows. A restrained translucent circular surface
keeps it legible over light or dark video without looking like a primary call
control. Its accessible name, keyboard focus, and 44×44 touch target remain
independent of the decorative SVG.

Switching replaces the local video source within the existing Call and sends an
immediate observation without changing the normal frame cadence. While the new
observation is pending, the preview must say that the Agent may still see the
previous image. A failed replacement keeps the working camera where possible;
if the browser has already lost it, the same Call degrades to audio-only. Front
camera previews are mirrored, while a reported rear/environment camera is not.

An older server snapshot must not override a camera transition that began after
that snapshot request. Such a response is ignored for camera state while its
unrelated Call/turn projection may still be applied.

---

# 7. Mobile experience

The current code uses a full-screen call surface below 760px. Keep a full-screen **expanded** mode, but add a true compact minimized state so users can return to Workbench.

## 7.1 Expanded voice call

```text
┌─────────────────────────────────┐
│ ‹ 聊天          语音通话   02:14 │
│                                 │
│             (头像)              │
│              月如               │
│            可以说话             │
│                                 │
│ “刚才那件事，我们继续。”         │
│                                 │
│                                 │
│   ◉          ▣          ●       │
│  静音       摄像头       挂断     │
│                                 │
└─────────────────────────────────┘
```

- Top-left “‹ 聊天” minimizes/returns to Workbench; it does not end call.
- No second transcript history.
- Main call controls stay above safe-area inset.
- Portrait camera preview fills the available middle zone without pushing controls off-screen.

## 7.2 Mobile minimized bar

```text
┌─────────────────────────────────┐
│ ● 月如 · 02:14   🎙  📷     ☎✕  │
└─────────────────────────────────┘
```

Place above the composer/navigation safe area. Tap body to reopen.

---

# 8. /call command configuration UI

## 8.1 Principle

`/call` remains a **backend-owned command menu**, but its presentation must feel like a settings hierarchy, not a bot keyboard.

The command transport/protocol can remain generic. The backend should return concise rows and navigation actions; Workbench should render them using the existing `CommandMenu` component family and theme tokens.

No permanent gear icon is added to the call surface.

Users reach configuration by:

- typing/selecting `/call`, or
- a recovery action such as “打开通话设置” when call setup is missing.

---

## 8.2 /call home menu

Recommended first page:

```text
/call

通话
当前：/call 已启用 · 当前 Agent
语音识别：已配置
语音输出：Gemini Flash-Lite · Aoede
视觉：已配置

┌─────────────────────────────────┐
│ 🎙 语音识别                     │
├─────────────────────────────────┤
│ 🔊 语音与声音                   │
├─────────────────────────────────┤
│ 📷 视觉                         │
├─────────────────────────────────┤
│ ⚙ 高级设置                      │
└─────────────────────────────────┘

范围：当前实例 · 当前用户 · 当前 Agent
```

The activate/restore route controls are retired. Settings configure `/call`
independently of `/phone`; old route actions only refresh the current menu.

### Important

The literal `/call` and `/phone` terms are appropriate **here**, because the user deliberately entered technical configuration. They should not leak back into the ordinary call UI.

Configuration and calling are separate:

- changing STT/TTS settings does not start media;
- each fixed entry always selects its own engine;
- neither entry deletes or changes the other engine's configuration.

---

## 8.3 Voice recognition submenu

```text
/call › 语音识别

当前
Provider     Grok / OpenRouter
Model        …
Language     Auto

[ 更换服务 ]
[ 更换模型 ]
[ 语言 ]
[ 测试麦克风/识别 ]   ← only if backend truly supports a bounded test
[ ‹ 返回 ]
```

Do not show every advanced parameter on the first page.

---

## 8.4 Voice output submenu

```text
/call › 语音与声音

当前
Provider     Gemini
Model        Flash-Lite TTS
Voice        Aoede
Language     Auto
Style        Natural

[ 更换服务 ]
[ 更换模型 ]
[ 选择声音 ]
[ 语言 ]
[ 说话风格 ]
[ 试听声音 ]            ← only when service supports it
[ ‹ 返回 ]
```

Voice list should be a **single-select list with current mark**, e.g.:

```text
选择声音
✓ Aoede
  Kore
  Puck
  …
[ ‹ 返回 ]
```

Avoid select/dropdown widgets embedded into the call card.

---

## 8.5 Vision submenu

```text
/call › 视觉

状态：已配置
当前服务：Gemini Vision

[ 更换服务 ]
[ 更换模型 ]
[ 视觉输入：开启 ]
[ ‹ 返回 ]
```

Sampling frequency, freshness thresholds, frame size, concurrency and cost caps are **backend policy**, not ordinary user controls.

If you later expose expert controls, place them only under “高级设置”.

---

## 8.6 Advanced submenu

Only genuinely user-adjustable items belong here.

Potential categories:

```text
/call › 高级设置

[ 回答语言 ]
[ 语音风格 ]
[ 允许摄像头观察 ]
[ 恢复默认值 ]
[ ‹ 返回 ]
```

Do **not** expose:

- frame sampling rate by default;
- internal queue sizes;
- transport timeouts;
- adapter names;
- PCM/PAO/HERV3 implementation terms;
- connection IDs;
- raw endpoint URLs.

---

# 9. Missing-configuration and failure UX

## 9.1 Not configured

```text
┌────────────────────────────────────┐
│ 通话尚未配置                       │
│ 配置语音服务后即可开始通话。        │
│                                    │
│ [ 打开通话设置 ]        [ 关闭 ]    │
└────────────────────────────────────┘
```

“打开通话设置” invokes the existing `/call` command flow. It does not create a new frontend settings page.

## 9.2 Microphone permission denied

```text
无法使用麦克风
请允许 Workbench 使用麦克风后重试。

[ 重试 ]   [ 返回聊天 ]
```

## 9.3 Camera denied during an active voice call

```text
摄像头没有开启
语音通话仍在继续。

[ 重试摄像头 ]   [ 知道了 ]
```

Do not tear down the valid voice call.

## 9.4 Service failure

```text
暂时无法连接
你选择的通话方式目前不可用。

[ 重试 ]   [ 打开通话设置 ]   [ 返回 ]
```

Never silently fall back from /call to /phone.

---

# 10. Theme integration

## 10.1 One anatomy, twelve visual voices

The call component must inherit the existing Workbench tokens:

- `--ui-surface-*`
- `--ui-text-*`
- `--ui-border-*`
- `--ui-brand-*`
- `--ui-status-*`
- `--ui-chat-avatar-*`
- `--ui-radius-*`
- `--ui-shadow-*`
- spacing and font tokens

Do **not** introduce a separate “call palette”.

The existing theme catalog currently includes:

`dark`, `bright`, `cli`, `telegram`, `whatsapp`, `teams`, `wechat`, `jp-green`, `apple2`, `nintendo`, `win32`, `atm`.

## 10.2 Theme-specific visual behavior

### dark / bright
Baseline Workbench appearance. Neutral surface, clear status, brand-accented active states.

### telegram / whatsapp / jp-green
Circular call controls are appropriate. Keep familiar light conversational surfaces, but do not copy branded app layouts beyond the existing Workbench theme language.

### teams
Slightly squarer controls, restrained card depth, enterprise presentation.

### wechat
Rounded-rectangle avatar/control treatment is appropriate; keep compact spacing.

### cli
Use terminal-like hard edges and token colors. Avoid glossy shadows and blur. Status can visually resemble a terminal status line while keeping the same semantic hierarchy.

Example:

```text
┌─ CALL / 月如 ─────────────────────┐
│ STATUS  connected  02:14         │
│ INPUT   listening                │
│                                  │
│ > 刚才那件事，我们继续。           │
│                                  │
│ [MUTE]   [CAMERA]   [HANG UP]    │
└──────────────────────────────────┘
```

### apple2
Pixel/terminal personality, square geometry, monochrome green token set. No modern glass blur, no circular floating glass buttons.

```text
+----------------------------------+
| CALL: 月如              02:14    |
| STATUS: READY                    |
|                                  |
|        [ AGENT AVATAR ]          |
|                                  |
| > 可以说话                       |
|                                  |
| [MUTE] [CAMERA] [HANGUP]         |
+----------------------------------+
```

### nintendo
Use the existing cream/red visual language. Chunkier button geometry is fine, but keep call controls semantically standard; do not turn controls into game actions.

### win32
Use Win32-native visual metaphor: square dialog frame, inset/outset borders, title-bar-like heading, rectangular buttons.

```text
┌─ 月如 - 语音通话 ────────────────┐
│ Connected                    2:14│
│                                  │
│            [avatar]              │
│            可以说话              │
│                                  │
│ [ 静音 ] [ 摄像头 ] [ 挂断 ]     │
└──────────────────────────────────┘
```

Avoid pill controls in this theme.

### atm
Large high-contrast rectangular controls and generous spacing. Keep labels explicit. This theme should work particularly well on touch screens.

---

# 11. Theme token recommendations for call-specific semantics

Prefer a **small semantic extension** only where existing tokens cannot express call state.

Recommended additions:

```css
--ui-call-surface
--ui-call-control-surface
--ui-call-control-active
--ui-call-media-shared
--ui-call-media-paused
```

Each should default to existing general tokens, e.g. surface/control/success/warning. This allows themes to override without duplicating the entire call stylesheet.

Do not add hardcoded theme colors in `liveCall.css` unless a theme genuinely requires geometry/motion differences.

The current theme-specific overrides for control radius and avatar animation are a good pattern; extend that pattern rather than creating twelve call stylesheets.

---

# 12. Component-level implementation map

This is a UI implementation map, not a mandate to rewrite everything.

## Existing components to evolve

### `src/features/live-call/LiveCallUI.jsx`

Refactor the visible hierarchy into:

- `CallHeader`
- `CallIdentity`
- `VideoPreview` (conditional)
- `CallCaption`
- `SpeakingInterruptionAction` (conditional)
- `CallControls`
- minimized presentation

The current long transcript panel should no longer be the visual center of the call surface.

### `src/features/live-call/GlobalLiveCallDock.jsx`

Keep as **global ownership layer**. Add expanded/minimized state here or in the call controller so call ownership survives chat navigation.

### `src/features/live-call/liveCall.css`

Keep one stylesheet driven by theme tokens. Replace full-screen-only mobile behavior with:

- expanded full-screen mode;
- explicit minimized mobile strip;
- theme-aware video preview and compact caption.

### Header call actions

Use the existing chat header action location. Add camera next to phone; both consult the same backend capability/binding state.

### `src/features/command-menu/CommandMenu.jsx`

Keep transport and action semantics. Improve presentation for menu metadata if backend sends a title/status/summary in ordinary chat content. Rows should feel like a settings list.

If the protocol cannot carry descriptive section metadata cleanly, keep descriptions in the accompanying assistant message and buttons in the command menu; do not fork a frontend-only /call configuration protocol.

### `src/features/command-menu/command-menu.css`

Add hierarchical settings-list styling using existing tokens:

- stacked full-width rows when a menu is settings-like;
- current-state check marks;
- right chevron for submenus;
- destructive/revert row separated visually;
- mobile-friendly 48px+ rows.

Do not special-case `/call` with a completely separate visual system.

---

# 13. Recommended visual hierarchy

For every theme, preserve this order:

1. **Who am I talking to?** — Agent name/avatar.
2. **Is the call working?** — connection/listening/speaking state.
3. **What media is active?** — voice/video/mute/share status.
4. **What did they just say?** — lightweight caption.
5. **What can I do right now?** — mute/camera/hang-up, contextual stop-speaking.
6. **Technical configuration** — only after deliberately opening /call.

If a visual treatment makes provider/model information more prominent than Agent/status, it is wrong.

---

# 14. Accessibility and ordinary-user behavior

- All icon actions have visible tooltip + accessible name.
- State changes are not communicated by color alone.
- Critical controls use >=44px hit targets.
- Keyboard: Tab reaches call controls in logical order; Escape does not hang up.
- Reduced-motion disables avatar pulses/rings and entrance animation.
- Captions must not be a constantly chattering `aria-live` token stream.
- RTL and existing Workbench language set remain supported.
- Text enlargement must not move hang-up offscreen.
- Camera/microphone permission failures have an explicit next action.
- No gesture-only controls.

---

# 15. User-flow examples

## Flow A — ordinary voice call

```text
Chat with 月如
   ↓ phone
Connecting…
   ↓
月如 · Voice call · You can speak
   ↓ user talks
Listening
   ↓
Preparing reply
   ↓
Speaking
   ↓
You can speak
   ↓ hang up
Call ended
```

## Flow B — add camera mid-call

```text
Voice call
   ↓ camera control inside the Call panel
Camera permission (system/browser if required)
   ↓
Local preview appears
   ↓ backend confirms frame
“画面正在共享”
   ↓
Call mode label becomes “视频通话”
```

## Flow C — configure /call

```text
/call
   ↓
Call home menu
   ├─ Speech recognition
   ├─ Voice & sound
   ├─ Vision
   ├─ Advanced
   └─ Profile settings
```

## Flow D — user changes chat while call continues

```text
Call with 月如
   ↓ minimize
Compact call bar: “月如 · 02:14”
   ↓ open another agent/chat
Bar remains “月如”
   ↓ tap bar
Return to 月如 call / bound conversation
```

---

# 16. Acceptance checklist — UI only

A UI build is not accepted merely because calls technically work.

- [ ] Phone and camera actions are understandable without knowing /call or /phone.
- [ ] The call surface never shows route/provider/model/instance identifiers.
- [ ] Agent name is the dominant identity.
- [ ] Mute, camera off, stop speaking and hang up are unambiguously different actions.
- [ ] Stop speaking does not cancel the underlying task.
- [ ] Desktop expanded mode does not unnecessarily cover the Workbench.
- [ ] Desktop and mobile both have a true minimized ongoing-call state.
- [ ] Switching chats does not visually imply the call target changed.
- [ ] Video shows “my camera”, not fake Agent video.
- [ ] Local preview alone is never labelled as successfully shared.
- [ ] Missing configuration has a direct “Open call settings” path.
- [ ] /call configuration is hierarchical and readable, not a giant grid of buttons.
- [ ] Fixed Phone and Call entries do not alter the legacy next-call route preference.
- [ ] /call and /phone names only appear in deliberate technical configuration.
- [ ] All 12 themes preserve the same interaction anatomy.
- [ ] CLI / Apple II / Win32 / ATM do not inherit visually inappropriate glossy/pill styling.
- [ ] Controls remain >=44px targets and usable on real mobile devices.
- [ ] Reduced-motion behavior is respected.
- [ ] Full transcript remains in normal chat; call surface only shows lightweight captions.

---

# 17. Recommended first implementation slice

To avoid changing too much at once, implement UI in this order:

1. **Call anatomy + minimized state**
   - compact desktop card;
   - mobile expanded + minimized;
   - fixed 3-control row;
   - lightweight caption.
2. **Camera UI**
   - second header action;
   - user preview;
   - truthful share/update/paused states.
3. **Contextual “stop speaking”**
   - appears only during actual playback.
4. **/call hierarchical command menu**
   - home page first;
   - STT / TTS / Vision / Advanced second-level pages.
5. **Theme pass**
   - first verify dark + bright;
   - then messaging themes;
   - then CLI/Apple II/Nintendo/Win32/ATM.
6. **Real-device usability pass**
   - Windows desktop;
   - iPhone/Safari or installed PWA path actually used by Workbench;
   - narrow/landscape phone;
   - keyboard and reduced-motion.

Do not redesign backend behavior while doing the first UI slice unless the UI requires a missing truthful state/capability field.

---

# 18. Final design decision

**The call experience should feel like a native layer of HASHI Workbench, not a separate communications product.**

Ordinary users see:

> **Agent + call state + camera/mic state + one-line conversational feedback + three obvious controls.**

Advanced users who intentionally enter `/call` see:

> **a hierarchical, backend-owned settings menu with provider/model/voice controls. Fixed entries select their own engine without a route-switch step.**

That separation preserves both usability and HASHI's provider-agnostic architecture.
