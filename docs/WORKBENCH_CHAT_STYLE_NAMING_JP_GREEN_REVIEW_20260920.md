# Chat Style Naming and JP Green Review — 2026-09-20

Owner: Frontend Connector / Workbench design system

## Approval

The user approved the neutral chat-style naming scheme, retained `Teams Style`, and authorized implementation of the Japan-oriented green theme on branch `agent/chat-style-jp-green-20260920`. The user then clarified that labels must be native to the active UI language: English shows only the short style name, while Chinese, Japanese, and the other supported locales show only their localized descriptive name. The user also approved a stronger visual pass and a separate browser preview that must not replace the running Workbench.

## Implementation

Implemented on branch `agent/chat-style-jp-green-20260920`, beginning with commit `08ba5a7`.

- Existing persisted IDs `telegram`, `whatsapp`, `teams`, and `wechat` remain unchanged so saved preferences continue to work.
- Presentation labels now follow the locale-only contract in all ten Workbench locales. For example, Simplified Chinese shows `国产绿泡泡` and `日本全民绿`, Japanese shows `中国の緑バブル` and `みんなの緑`, and English shows `Chinese Style` and `JP Style` without a bilingual prefix or suffix.
- New theme `jp-green` uses a stronger Japan-oriented chat grammar: a blue-gray conversation canvas, compact white incoming bubbles, vivid green outgoing bubbles, asymmetric tails, local initial avatars, outside timestamps, and grouped consecutive messages. It contains no third-party logos, fonts, stickers, wallpaper, or copied assets.
- The Telegram-, WhatsApp-, WeChat-, and Teams-oriented themes received the same structural treatment instead of relying on color alone. Teams remains a flat collaboration feed; the other familiar themes use their own list density, selection language, bubble geometry, canvas treatment, and metadata hierarchy.
- Avatar initials and message grouping are derived locally from existing chat data; no remote profile images or additional identity source were introduced.
- The shared theme catalog remains the source of truth for selector order, browser branding, Canvas color mode, and preference normalization.
- The selector accommodates longer localized names and preserves bidirectional text presentation.
- New browser icons use the Workbench `H` artwork and the theme's accessible green palette.

HASHI Runtime, PCM, PAO, HER v2, protected Core, and the existing Workbench service were not changed.

## Validation

- Focused red evidence: 9 assertions failed before the catalog, locale, token, and branding implementation existed.
- Focused green evidence: 59 theme, localization, contrast, preference, Simple Mode, and browser-branding checks passed.
- Complete UI policy suite: 530 tests passed.
- Post-adjustment focused contract checks: 52 tests passed.
- Production build completed with Node 22. Existing bundle-size advisories remained warnings only.

## Live verification

The production build was launched as an independent local preview on port `5187`. The existing Workbench on port `5176` remained online and kept its original process.

The preview was checked at 1440×900 in all five familiar themes. The live page reported the expected theme classes and locale-only labels, local avatars rendered for every visible conversation, and no horizontal overflow. The Chinese JP Green selector label was `日本全民绿`. Screenshots were saved to an ignored external HASHI4 state evidence area. The preview remains running for user review.
