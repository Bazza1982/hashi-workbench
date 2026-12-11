# Avatar pack sources: bundled vs user

Status: implemented (2026-12-02). Supersedes the note at the end of
`public/avatars/README.md` that told pack providers to extend the bundled
manifest.

## Why the two sources are separate

Avatar packs used to have exactly one home: `public/avatars/manifest.json` plus
the asset files next to it. That directory is versioned with the product and is
copied into the built UI, so any pack placed there travels into every install
package and every clone. Licensing a portrait set, or adding a private set for
one machine, therefore meant editing the repository — and the "bundled by the
product" and "added by this user" cases were indistinguishable at runtime.

Packs now have two sources:

| Source | Location | In git | In install package | URL prefix |
|---|---|---|---|---|
| `system` | `public/avatars/manifest.json` + assets | yes | yes (through `dist/`) | `/avatars/...` |
| `user` | `<state dir>/avatars/packs/<pack-id>/` | no (`state/` is ignored) | no | `/api/user-avatars/<pack-id>/...` |

`<state dir>` is the same private runtime state directory already used for
avatar preferences (`state/workbench` by default, `HASHI_WORKBENCH_STATE_DIR`
when overridden). User packs live next to `preferences.json`, i.e. in
`<state dir>/avatars/packs`.

## Runtime behaviour

- The catalogue reports `source: "system" | "user"` on every pack and every
  avatar. `GET /api/avatar-catalogue` returns this information.
- Bundled packs are listed first, in manifest order; user packs follow, sorted
  by pack id.
- A user pack may never shadow a bundled pack id, and a user avatar id that is
  already taken by a bundled avatar is dropped. The bundled manifest is the
  product contract; user data may add to it, never redefine it.
- A malformed user pack is skipped, never fatal: invalid JSON, `id` that does
  not match its directory name, an ill-formed label set, a non-`.webp` file, or
  a file name containing a path separator. One broken pack cannot take the
  bundled catalogue down.
- A manifest entry only becomes an avatar when the pack really holds that image:
  the file has to sit next to the manifest as a regular, non-empty file whose name
  already ends in `.webp`. A missing file is dropped from the catalogue and from
  the assignment pool, so a picker can never save an id that no `<img>` can
  render. There is no decoding step and no scan cache: existence plus the file
  name is the rule, which keeps a browsing directory read cheap.
- A selected user avatar that later disappears (pack removed) is repaired by the
  existing reconcile pass, exactly like a retired bundled avatar: the agent or
  profile keeps its display mode and gets a valid avatar again.
- Assignment and shuffle draw from the enabled packs of the same merged
  catalogue the pickers show, so a user pack behaves like a bundled one.
- Asset files are published by a controlled route
  (`/api/user-avatars/:packId/:file`, `createUserAvatarAssetRouter`), never by
  mounting the pack directory. The store answers only for a catalogue
  entry of a user pack, re-reads that file from its own pack directory after
  checking the path still resolves inside it, and returns `image/webp` with
  `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`. Notes, extra
  pages and files a manifest did not list are unreachable. The root is the state
  directory; the UI bundle is never consulted.

## UI

Both avatar surfaces group packs by source and label the groups
("Bundled avatars" / "My avatar packs"):

- agent avatar picker — `src/features/agent-avatar/AvatarControls.jsx`
- user profile picker — `src/features/user-profile/UserProfile.jsx`

The user group is rendered only when at least one user pack exists, so a machine
that never added a pack sees exactly the previous interface.

## Adding a user pack

```
<state dir>/avatars/packs/my-portraits/
  manifest.json
  portrait-01.webp
```

`manifest.json`:

```json
{
  "version": 2,
  "id": "my-portraits",
  "labels": { "en": "My portraits", "zh-CN": "我的肖像" },
  "avatars": [
    { "id": "my-portrait-01", "file": "portrait-01.webp" }
  ]
}
```

Rules: the directory name must equal `id`; `version` must be `2`; `labels` follows
the bundled manifest contract; each `file` is a bare coordinate in the same
directory and the named image must be present there as a real WebP; ids must be
unique and must not collide with bundled ids. Restart or reload the catalogue
afterwards — packs are read on demand.

## Verifying that user avatars never enter the install package

1. **Repository** — `git status` stays clean after adding a pack: `state/` is in
   `.gitignore`, and the pack lives under it.
2. **Copy list** — `electron/package.cjs` copies `dist/` (the built UI, which
   contains the bundled `public/avatars`), `public/kasumi-app/`, the required
   `node_modules` subset, and a short list of root files. It contains no `state`
   or `avatars` path segment; see the guard test below.
3. **Built artefact** — after `npm run build && npm run app:package`, search the
   packaged output for the user pack directory or a pack id:
   `Get-ChildItem -Recurse -Filter manifest.json <package dir>` must return only
   the bundled catalogue, and `<pack id>` must not appear.
4. **Guard test** — `server/agent_avatar_store.test.js` contains
   *"the release package copies the bundled UI but never the user avatar packs"*
   and *"user avatar files are served from the state directory, never from the
   packaged UI bundle"*, plus *"user avatar images are published by a controlled
   route, never a folder mount"*. Reverting the source change makes the source-separation
   tests fail; these two stay green in both directions and act as regression
   guards on the packaging contract.

## Out of scope

Pack signing, licensing metadata, and per-pack enable/disable policy are
unchanged: user packs participate in the same enabled-pack list and automatic
assignment cycle as bundled packs once the user ticks them.
