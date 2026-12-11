# Familiar Theme Visual Review — 2026-09-20

Owner: Frontend Connector / Workbench design system

## Approval

The user approved the proposed visual-language improvement on 2026-09-20, including a Workbench reload and live screenshot review. Scope is limited to Workbench presentation. HASHI Runtime and Core are out of scope.

## Implementation

Completed on local `main`. The shared chat components remain unchanged and consume theme-owned semantic tokens for list rows, selected states, panels, bubbles, composer shape and optional CSS-generated texture. Existing non-familiar themes retain the former defaults.

- WhatsApp: flat white list, neutral selected row, warm chat canvas, pale-green outgoing bubbles.
- WeChat: compact neutral list, gray selected row, flat panels and low-radius green/white bubbles.
- Telegram: accessible blue selected row, airy blue canvas, soft blue/white rounded bubbles.
- Teams: Fluent neutrals, pale lavender selection with a purple leading marker, restrained elevation.

Focused red evidence first showed the missing presentation roles. The finished implementation passed the complete UI policy suite (529 tests) and the production build.

## Live verification

Completed against the reloaded local `HASHIWorkbenchV2` service on port 5176. All four themes were rendered from the live service at 1440×900, 700×900 and 390×844. No horizontal overflow was observed, chat remained operable, and keyboard focus retained a visible 2px theme-appropriate outline.

Evidence was captured outside the repository under the HASHI4 media area in `theme-review-20260920`. The screenshots contain no copied third-party assets; the WhatsApp and Telegram textures are CSS-generated.

## Conversation follow-up — 2026-09-21

### Approval

The user requested that selected Agent avatars appear inside conversations, that
message timestamps never be covered by following bubbles, and that each familiar
style retain its own recognizable conversation layout. Chinese Style should use
a practical square-avatar, two-edge messenger grammar.

### Implementation

On `feature/chat-avatar-theme-20260921`, the transcript reads one scoped Agent
avatar record and routes it through every incoming message rather than issuing
a request per bubble. Familiar messenger styles reserve a timestamp lane for all
message kinds, including activity cards; grouped messages retain their compact
gap because their duplicate footer is hidden. Chinese Style shows square Agent
photos on the incoming edge and a local user identity on the outgoing edge.
Simple Mode remains deliberately avatar-free.

### Focused verification

The avatar transcript test proves selected images render beside every assistant
message with one avatar-state read. Mobile layout coverage proves a timestamp
lane is reserved for every familiar-style message and preserved for grouped
messages. An isolated local preview checked all five familiar styles at phone
size, plus Chinese Style at desktop size: images rendered and no visible
timestamp intersected its following message. This was a presentation-only
check; it did not adopt or restart the running Workbench service.
