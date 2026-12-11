# Blackboard libraries

Vendored, pinned, and inlined into the sandbox on demand — never part of the
main bundle, never fetched from a CDN at runtime. A document asks for a library
by name (`"libraries": ["three"]`) and the mode inlines exactly what the
manifest allows.

| Name | File | Version | Global | Licence |
|---|---|---|---|---|
| `motion` | `motion-12.23.6.min.js` | 12.23.6 | `Motion` | MIT |
| `konva` | `konva-9.3.16.min.js` | 9.3.16 | `Konva` | MIT |
| `three` | `three-0.160.1.min.js` | 0.160.1 | `THREE` | MIT |
| `matter` | `matter-0.20.0.min.js` | 0.20.0 | `Matter` | MIT |
| `echarts` | `echarts-5.5.1.min.js` | 5.5.1 | `echarts` | Apache-2.0 |
| `katex` | `katex-0.16.11.min.js` + `katex-0.16.11.min.css` | 0.16.11 | `katex` | MIT |

Documents that request p5 see it listed as unavailable. The sandbox does not
fetch replacement scripts from the network.

Copyright lines and licence identifiers per library are in `LICENSES.md`; the
manifest carries the same values as data so the UI can name them.

`manifest.json` is the allowlist: a document that asks for a library not listed
here is rendered without it, and the mode says so in its status strip. Adding a
library means adding the pinned file, its manifest entry, and its licence note.

## `katex-0.16.11.min.css` is generated, not downloaded

Upstream ships the sheet with `url(fonts/*.woff|ttf)` references. The sandbox is
an opaque origin with `font-src data:` and no network, so nothing under
`fonts/` can ever load. The committed sheet is the upstream 0.16.11 sheet with
each of the 20 `@font-face` sources replaced by a single `data:font/woff2`
URI (the `woff`/`ttf` fallbacks dropped). Regenerate with:

```sh
# download dist/katex.min.css and dist/fonts/*.woff2, then, for every woff2:
#   src:url(fonts/<stem>.woff2) format("woff2"),url(fonts/<stem>.woff) \
#       format("woff"),url(fonts/<stem>.ttf) format("truetype")
# becomes
#   src:url(data:font/woff2;base64,<b64>) format("woff2")
# and assert no `url(fonts/` reference is left behind.
```

The result is ~367 kB of CSS: larger than the script but still well inside the
per-library inline budget, and it removes the only remaining network reference
in the whole library set.
