# Demo Site Profile v1

## Purpose and owner

The Demo Site Profile owns presentation-only wording and branding for one Demo deployment. It belongs
to the Workbench Demo frontend. It does not select an Agent, change HASHI permissions, alter retention,
or contain credentials. The bound HASHI Agent and its `agent.md` remain responsible for answer content,
knowledge, and behavioural boundaries.

## Default

With no local Profile file, the site uses the built-in `hashi-demo` Profile. It preserves the existing
HASHI Demo wording in English, Japanese, Simplified Chinese, and Traditional Chinese, including the
current `HASHI DEMO` wordmark and welcome screen.

The browser fetches `/profile.json` on every page load. The Demo listener reads the configured Profile
file for that request, so a valid wording change becomes visible after a browser refresh; it does not
need a frontend rebuild. A missing default file safely uses `hashi-demo`. An explicitly configured,
invalid Profile makes its endpoint unavailable without exposing configuration details; the browser keeps
the built-in copy rather than rendering unvalidated text.

## Configure a site

Create the ignored file `demo-profile.json` beside the Workbench `package.json`, or set
`HASHI_DEMO_PROFILE` to an absolute local JSON path. The environment path takes precedence. Do not put
the Site Profile in Git if it contains customer-specific wording or design material.

Request `/profile.json` from a running Demo service to obtain the complete default Profile, save it as
`demo-profile.json`, then alter the text below. The Profile is an overlay: omitted text keeps the default
value. For a public site, provide translated copy for `en`, `ja`, `zh-CN`, and `zh-TW`; an English
override is the safe fallback while a translation is being prepared.

```json
{
  "version": 1,
  "id": "barry-li-q-and-a",
  "brand": { "primary": "Barry Li", "accent": "Q&A" },
  "copy": {
    "en": {
      "title": "Barry Li Q&A",
      "welcome": "How can I help?",
      "subtitle": "Ask about Barry Li's research and public work.",
      "placeholder": "Ask a question…",
      "assistant": "Barry Li Q&A",
      "details": "About this service",
      "endDemo": "End and clear this conversation"
    },
    "zh-CN": {
      "title": "Barry Li 问答",
      "welcome": "想了解 Barry 的研究吗？"
    }
  }
}
```

`copy` may override any existing Demo text key, including notices and service-state wording. Unknown
keys, unsupported locale names, malformed IDs, and oversized values are rejected so a typo cannot look
like a successful update. HTML is not interpreted in Profile text.

For a Climate Changes Profile, use another stable `id`, its own wordmark and localized `copy`; bind the
deployment to the appropriate HASHI Agent separately. No HASHI Core or Demo protocol change is needed.
