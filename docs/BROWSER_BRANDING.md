# HASHI browser and Home Screen identity

## Approved artwork

Use the approved bold, straight **H monogram** for favicons and installed app icons. The page header retains the complete HASHI wordmark. No bridge or arch is used.
Dark: `#FF5968` on `#0E141D`. Bright: `#C9363E` on white.
CLI: `#58F4D4` on `#04131E`, with the same clear H outline.
Master: the red H with subtle red/cyan corner colour on the Dark background.
The reference board's labels, outside margins, shadows and rounded mockup
corners are not baked into installed icon pixels. Home Screen PNGs are opaque,
full-bleed squares so the operating system supplies its own corner mask.

## What changes with the theme

The existing Workbench theme selector changes both the SVG favicon and its
32px PNG fallback, plus the document's theme-colour metadata. It follows the
same saved `workbench-theme` preference; no separate preference, API or polling
is added. Theme changes are applied by the shared header even while that header
is hidden on mobile. The 16px tab icon has thick stems and a large H instead
of five tiny letters. The v2 asset paths avoid reusing the cached v1 wordmark.

The Apple touch icon and manifest always use **Master**. They do not switch
with the page theme. Updating document metadata is not an API for changing an
already installed iOS Home Screen icon. System-level icon tinting may also
affect its appearance.

## Assets and installation

`public/icons/v2/` contains self-contained outlined SVG artwork and generated
PNGs: theme icons at 512px; favicons at 16/32/64px; Master at 180/192/512px; and
a separate 512px maskable Master with more safe padding. Font files are not
needed or distributed. `public/apple-touch-icon.png` and `public/favicon.ico`
are conventional fallback resources. All versioned files are committed, so
pulling and launching the existing development server needs no generation step.

`public/manifest.webmanifest` has a stable relative identity, root start URL,
standalone display and fixed Master icons. HTML uses the Vite base URL. The
manifest link uses `crossorigin="use-credentials"` because deployment is behind
Cloudflare Access. All assets remain same-origin; no Access bypass, credentials,
new service worker, offline cache, push permission or backend change is added.
The user's existing Access policy is still required. Home Screen installation
and any subsequent login remain browser/platform controlled.

For an existing iPhone shortcut showing an older icon: first save any unsent text, open the
updated site in Safari and complete Access login. Remove the old shortcut and
add the updated site to the Home Screen again, inspecting the icon preview.
This may start a fresh app login/storage context; do not clear Safari data as a
first troubleshooting step. A page reload does not guarantee an installed
icon refresh. If the preview is still wrong, verify the versioned touch-icon
URL returns a PNG in that authenticated browser, rather than a login page.

## Maintenance and validation

Regenerate from the vector H outline with the already locked `sharp` dependency:

```sh
node scripts/generate_browser_icons.mjs
npm run test:ui-policy
npm run build
node scripts/browser_branding_smoke.mjs
```

The browser smoke uses the existing Kasumi Playwright Chromium installation
and intercepted synthetic APIs. It never connects to the user's HASHI. It
checks real production UI theme changes, preference restoration, fixed Master
metadata, and image/manifest delivery. It cannot assert actual iOS installation
or operating-system launcher cache behaviour. The maskable test verifies the
H stays within the central safe circle. Existing chat tests remain in
the full UI policy suite. Increment the asset path version deliberately for
future artwork updates instead of adding timestamps on every render.

Primary platform references:
- https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/
- https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest
- https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/icons
