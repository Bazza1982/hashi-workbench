# Workbench Familiar Theme Color Upgrade Specification

- Status: approved visual-language revision (2026-09-20)
- Scope: familiar-theme presentation tokens for chat surfaces
- Target: HASHI Workbench v2
- Baseline: existing Workbench structure, navigation, content, accessibility and behavior remain unchanged
- Out of scope: new layouts, component redesign, icon redesign, logos, third-party assets, chat protocol changes, runtime changes, Simple layout changes
- Purpose: provide five familiar chat-style themes that make Workbench feel immediately recognizable without presenting third-party branding as Workbench identity

## 2026-09-20 approved revision

The original color-only implementation was visually too generic: each theme changed hue while retaining the same card rows, selection ring, panel elevation and bubble geometry. The user approved a narrow visual-language revision on 2026-09-20.

This revision supersedes the color-only constraints below where they conflict. Theme-owned semantic tokens may now vary chat-list density, row and bubble radii, decorative borders, shadows, selection treatment and a low-contrast CSS-generated chat texture. DOM structure, panel columns, controls, data, ordering, navigation and behavior remain shared. Existing non-familiar themes keep their previous defaults. No third-party artwork or copied wallpaper may be used.

The user subsequently approved neutral, localized style names and a fifth Japan-oriented green theme. Existing persisted IDs remain stable for compatibility; only presentation labels change. The new theme starts with the neutral internal ID `jp-green`.

## 1. Fixed design rule

This work is **not** a UI imitation project.

The local implementation must keep the existing HASHI Workbench:

- layout
- panel structure
- typography
- navigation
- chat behavior
- animations
- Agent / runtime behavior

Only theme-owned presentation changes. The five familiar themes may vary chat row density, panel and bubble decoration, and selected-row treatment through semantic tokens; they must not fork components or behavior.

The five themes are visually inspired by familiar products, but Workbench must not add their logos, icons, wallpapers, illustrations, sound effects, typefaces or copied UI assets.

User-facing theme labels use the approved style-family wording below. Reference products belong only in design provenance and are not presented as an affiliation or endorsement.

## 2. Theme identities

| Internal theme ID | Approved English label | Visual reference | Character |
|---|---|---|---|
| `telegram` | **TG Style · Telegraph** | airy blue messenger language | airy, blue, light, clean |
| `whatsapp` | **WA Style · Global Green** | global green messenger language | warm, conversational, green, soft |
| `teams` | **Teams Style · Big Corp Team** | large-company collaboration language | purple, structured, professional |
| `wechat` | **Chinese Style · Homegrown Green** | Chinese green messenger language | neutral, practical, crisp green |
| `jp-green` | **JP Style · Everyone's Green** | Japanese everyday green messenger language | bright, friendly, rounded, simple |

These are five additional themes. Existing themes remain available.

Do not rename or remove the four persisted legacy IDs. Presentation label keys are neutral and localized. The new ID is `jp-green`; do not persist a third-party product name for it.

## 3. Important implementation note: chat colors

Workbench currently uses general semantic surface values for several different states. To make these five themes visually convincing without forking components, implementation may introduce **semantic chat presentation variables** where required.

Recommended semantic color roles:

| Color role | Purpose |
|---|---|
| `chat-background` | central conversation canvas |
| `chat-user-bubble` | local user's outgoing message |
| `chat-agent-bubble` | Agent / other participant incoming message |
| `chat-list-selected` | selected conversation row |
| `chat-unread-accent` | unread badge / unread emphasis |

These roles may cover color, decorative border, radius, shadow, list gap and generated background texture. They must not change component structure, routing, data, ordering or behavior.

Existing themes may map these new roles back to their current semantic colors so that existing appearance remains unchanged.

---

# 4. WA Style · Global Green

## Theme identity

- Internal ID: `whatsapp`
- Display name: **WA Style · Global Green**
- Intent: warm, familiar, conversational
- Main recognition cues: deep WhatsApp green, emerald action green, warm chat background, pale green outgoing message bubble

## Core palette

| Role | Color |
|---|---|
| Primary brand | `#008069` |
| Strong green | `#075E54` |
| Action / accent green | `#00A884` |
| App background | `#F0F2F5` |
| Header | `#F0F2F5` |
| Sidebar | `#FFFFFF` |
| Panel | `#FFFFFF` |
| Card | `#FFFFFF` |
| Control | `#FFFFFF` |
| Chat background | `#EFEAE2` |
| User bubble | `#D9FDD3` |
| Agent bubble | `#FFFFFF` |
| Selected chat row | `#F0F2F5` |
| Hover | `#F5F6F6` |
| Pressed | `#E9EDEF` |
| Primary text | `#111B21` |
| Secondary text | `#54656F` |
| Muted text | `#667781` |
| Placeholder | `#73858C` |
| Subtle border | `#E6E9EA` |
| Normal border | `#D8DEE1` |
| Strong border | `#AEBAC1` |
| Link | `#027EB5` |
| Focus ring | `#00A884` |
| Unread accent | `#25D366` |
| Success | `#008069` |
| Information | `#027EB5` |
| Warning | `#D99A01` |
| Danger | `#D92B3A` |
| Recording | `#E53945` |
| Stop action | `#D92B3A` |
| Overlay | `rgba(17, 27, 33, 0.42)` |

## Visual result expected

The overall Workbench remains HASHI, but Chat Mode should immediately feel familiar through:

- warm beige conversation canvas
- white incoming / Agent surfaces
- pale green outgoing user messages
- deep green / emerald active controls
- restrained green selected and unread states

Do not add WhatsApp wallpaper art or WhatsApp icons.

---

# 5. Chinese Style · Homegrown Green

## Theme identity

- Internal ID: `wechat`
- Display name: **Chinese Style · Homegrown Green**
- Intent: practical, clean, neutral, highly familiar
- Main recognition cues: neutral gray application shell, vivid WeChat green, distinctive light-green outgoing messages

## Core palette

| Role | Color |
|---|---|
| Primary brand | `#07C160` |
| Strong green | `#059A4C` |
| Action green | `#07C160` |
| App background | `#EDEDED` |
| Header | `#F7F7F7` |
| Sidebar | `#F5F5F5` |
| Panel | `#FFFFFF` |
| Card | `#FFFFFF` |
| Control | `#FFFFFF` |
| Chat background | `#EDEDED` |
| User bubble | `#95EC69` |
| Agent bubble | `#FFFFFF` |
| Selected chat row | `#DADADA` |
| Hover | `#E7E7E7` |
| Pressed | `#DCDCDC` |
| Primary text | `#191919` |
| Secondary text | `#576B60` |
| Muted text | `#888888` |
| Placeholder | `#999999` |
| Subtle border | `#E5E5E5` |
| Normal border | `#D8D8D8` |
| Strong border | `#AFAFAF` |
| Link | `#576B95` |
| Focus ring | `#07C160` |
| Unread accent | `#FA5151` |
| Success | `#07C160` |
| Information | `#576B95` |
| Warning | `#FA9D3B` |
| Danger | `#FA5151` |
| Recording | `#FA5151` |
| Stop action | `#E64340` |
| Overlay | `rgba(25, 25, 25, 0.38)` |

## Visual result expected

This theme should feel flatter and more neutral than WhatsApp:

- neutral gray Workbench background
- restrained white surfaces
- vivid green action color
- strongly recognizable light-green outgoing messages
- simple gray selected states rather than tinting every surface green

Do not add WeChat navigation icons or platform-specific artwork.

---

# 6. TG Style · Telegraph

## Theme identity

- Internal ID: `telegram`
- Display name: **TG Style · Telegraph**
- Intent: airy, fast, clean, lightweight
- Main recognition cues: bright blue primary color, white panels, accessible solid-blue selected state, soft blue outgoing messages

## Core palette

| Role | Color |
|---|---|
| Primary brand | `#3390EC` |
| Strong blue | `#168ACD` |
| Action blue | `#3390EC` |
| App background | `#F4F7FA` |
| Header | `#FFFFFF` |
| Sidebar | `#FFFFFF` |
| Panel | `#FFFFFF` |
| Card | `#FFFFFF` |
| Control | `#FFFFFF` |
| Chat background | `#E7F0F5` |
| User bubble | `#DDF1FF` |
| Agent bubble | `#FFFFFF` |
| Selected chat row | `#1677B7` |
| Hover | `#F1F6FA` |
| Pressed | `#E2EDF5` |
| Primary text | `#182533` |
| Secondary text | `#536779` |
| Muted text | `#8393A3` |
| Placeholder | `#8797A6` |
| Subtle border | `#EEF2F5` |
| Normal border | `#DDE5EB` |
| Strong border | `#AEBCC8` |
| Link | `#168ACD` |
| Focus ring | `#3390EC` |
| Unread accent | `#3390EC` |
| Success | `#4FAE4E` |
| Information | `#3390EC` |
| Warning | `#E7A33E` |
| Danger | `#DF3F40` |
| Recording | `#E35353` |
| Stop action | `#DF3F40` |
| Overlay | `rgba(24, 37, 51, 0.36)` |

## Visual result expected

This blue style should remain especially light and airy:

- white major surfaces
- pale cool-blue conversation background
- clear Telegram-like blue interaction accent
- blue selected conversation state
- pale blue outgoing messages
- minimal visual heaviness

Do not introduce Telegram wallpaper graphics, paper-plane branding, or copied Telegram icons.

---

# 7. Teams Style · Big Corp Team

## Theme identity

- Internal ID: `teams`
- Display name: **Teams Style · Big Corp Team**
- Intent: enterprise, collaborative, structured
- Main recognition cues: indigo / violet, cool neutral panels, pale lavender communication states

## Core palette

| Role | Color |
|---|---|
| Primary brand | `#5B5FC7` |
| Strong purple | `#464775` |
| Action purple | `#6264A7` |
| App background | `#F5F5F7` |
| Header | `#F0F0FA` |
| Sidebar | `#F0F0F5` |
| Panel | `#FFFFFF` |
| Card | `#FFFFFF` |
| Control | `#FFFFFF` |
| Chat background | `#F7F7FA` |
| User bubble | `#E8E7F7` |
| Agent bubble | `#FFFFFF` |
| Selected chat row | `#E8E7F7` |
| Hover | `#ECEBF5` |
| Pressed | `#DEDCF0` |
| Primary text | `#242424` |
| Secondary text | `#616161` |
| Muted text | `#8A8886` |
| Placeholder | `#797775` |
| Subtle border | `#EEEDED` |
| Normal border | `#E1DFDD` |
| Strong border | `#A9A7A5` |
| Link | `#5B5FC7` |
| Focus ring | `#6264A7` |
| Unread accent | `#5B5FC7` |
| Success | `#237B4B` |
| Information | `#5B5FC7` |
| Warning | `#C19C00` |
| Danger | `#C4314B` |
| Recording | `#D13438` |
| Stop action | `#C4314B` |
| Overlay | `rgba(36, 36, 36, 0.38)` |

## Visual result expected

This theme should feel more work-oriented than the other three:

- cool neutral workspace shell
- restrained violet highlights
- pale lavender outgoing messages and selected rows
- professional white cards and panels
- purple actions without turning every surface purple

Do not reproduce Teams navigation, logos, icons or layout.

---

# 8. JP Style · Everyone's Green

## Theme identity

- Internal ID: `jp-green`
- Display name: **JP Style · Everyone's Green**
- Intent: simple, wide, bright, friendly
- Main recognition cues: bright green, clean white chrome, pale blue-gray conversation canvas, vivid green outgoing messages

## Core palette

| Role | Color |
|---|---|
| Primary brand | `#06C755` |
| Accessible green foreground | `#00512A` |
| Focus / success green | `#047A3D` |
| App background | `#F5F7F6` |
| Header | `#FFFFFF` |
| Sidebar | `#FFFFFF` |
| Panel | `#FFFFFF` |
| Card | `#FFFFFF` |
| Control | `#FFFFFF` |
| Chat background | `#DDE8EC` |
| User bubble | `#8DE055` |
| Agent bubble | `#FFFFFF` |
| Selected chat row | `#E7F8ED` |
| Hover | `#F0F8F3` |
| Pressed | `#DFF2E6` |
| Primary text | `#111111` |
| Secondary text | `#3F5047` |
| Placeholder | `#51625A` |
| Subtle border | `#E8ECEA` |
| Normal border | `#D8DFDB` |
| Strong border | `#687A70` |
| Link | `#00512A` |
| Focus ring | `#047A3D` |
| Unread accent | `#06C755` |
| Danger | `#C2323A` |
| Recording | `#D43B43` |
| Overlay | `rgba(17, 17, 17, 0.38)` |

## Visual result expected

This theme is the brightest and friendliest green style:

- white application chrome and list surfaces
- pale blue-gray conversation canvas, without copied wallpaper art
- vivid green outgoing messages and white incoming messages
- rounded rows and bubbles with restrained elevation
- dark text on the bright primary green; small white text must not be placed on `#06C755`

Do not introduce third-party logos, character stickers, official fonts, copied icons, chat wallpaper or exact bubble-tail artwork.

---

# 9. Semantic mapping summary

The local agent should map each palette into the existing Workbench semantic theme system.

At minimum, every new theme should provide values for the existing color roles corresponding to:

- brand primary
- focus ring
- link
- app surface
- header surface
- sidebar surface
- panel surface
- card surface
- control surface
- hover surface
- pressed surface
- selected surface
- information surface
- success surface
- warning surface
- danger surface
- primary text
- secondary text
- muted text
- placeholder text
- disabled text
- subtle border
- normal border
- strong border
- action stop
- recording
- status success
- status information
- status warning
- status danger
- overlay

If the optional chat-specific color roles are added, use the exact values defined above for:

- chat background
- user bubble
- Agent bubble
- selected chat row
- unread accent

Existing radius, spacing, typography, motion, z-index and control-size tokens must remain unchanged.

# 10. Theme selector

Present the five chat styles together in the existing Workbench theme selector.

Recommended presentation order:

### Standard

1. Dark
2. Bright
3. CLI

### Familiar

4. TG Style · Telegraph
5. WA Style · Global Green
6. Teams Style · Big Corp Team
7. Chinese Style · Homegrown Green
8. JP Style · Everyone's Green

### Retro

9. Apple II
10. Nintendo
11. Win32
12. ATM

If the current selector does not support section headings cleanly, keep one catalog-driven list in the order above rather than creating another source of truth.

Do **not** create a new theme selection UI for this task.

# 11. Explicit non-goals

This task must not:

- alter layout
- alter desktop / tablet / mobile breakpoints
- alter panel width
- copy a third-party chat bubble implementation
- alter navigation structure
- alter Agent cards
- add avatars
- replace HASHI icons
- add third-party logos
- add copied branded backgrounds or wallpaper assets
- copy external app illustrations
- change animations
- change runtime behavior
- change chat behavior
- change Simple Mode
- rename persisted legacy theme IDs

# 12. Acceptance criteria

A correct implementation should satisfy all of the following:

1. Switching familiar themes changes theme-owned colors and chat presentation while preserving the shared component tree and behavior.
2. Workbench columns, navigation, controls, data flow and responsive breakpoints remain structurally unchanged.
3. WA Style is immediately recognizable through green + warm beige + pale-green outgoing messages.
4. Chinese Style is immediately recognizable through neutral gray + vivid green + bright light-green outgoing messages.
5. TG Style is immediately recognizable through airy white + blue + pale-blue outgoing messages.
6. Teams Style is immediately recognizable through cool neutrals + indigo/violet + pale-lavender communication states.
7. JP Style is immediately recognizable through bright white + pale blue-gray + vivid green rounded communication states.
8. All ten locale catalogs expose the approved names; frozen locale text outside these labels remains untouched.
9. Existing `telegram`, `whatsapp`, `teams` and `wechat` stored preferences continue to resolve after display-name changes.
10. Text, controls and focus states retain accessible contrast.
11. Danger / warning / success states remain distinguishable from the theme's primary brand color.
12. Existing Bright / Dark / CLI / Retro themes remain visually unchanged.
13. No external branding assets, logos, fonts, stickers or copied artwork are introduced.
14. No new component architecture is introduced merely to support these themes; shared components consume semantic tokens.
15. Local agent should run existing theme / design-system tests and update only assertions that legitimately enumerate the new supported theme IDs.

# 13. Final implementation instruction

Treat this as a **semantic theme-token extension**, not a component fork or product redesign.

If a desired visual distinction cannot be achieved because one existing semantic token serves incompatible roles, add the **smallest possible chat presentation role** rather than changing component structure.

The intended result is:

> Same HASHI Workbench. Same structure and behavior. Five chat personalities that feel immediately familiar.
