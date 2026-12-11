# Bundled Avatar Packs

`manifest.json` is the single source of truth for every bundled system avatar.
It defines the packs, their localized labels, the asset paths, and the default
automatic pool. Runtime code reads this manifest; UI code must not copy its
file names or pack lists.

The default pool remains `robots`, preserving existing assignments. The other
bundled packs can be enabled per Workbench connection and mixed evenly for new
automatic assignments. A manually selected system avatar may come from any
installed pack and is not changed by automatic reshuffling.

All assets are 96 px WebP portraits intended for the existing circular avatar
slots. This directory is the **bundled** catalogue: it is versioned with the
product and ships inside every install package.

Private or licensed partner packs must **not** be added here. They belong to the
user source, `<state dir>/avatars/packs/<pack-id>/`, which is git-ignored, stays
outside the install package, and is presented in the UI as a separate group. See
the [user pack guide](../../docs/implementation/avatar-pack-sources-20261202.md)
for the manifest shape, ID rules, and packaging verification steps. Rights and
approval remain the responsibility of the pack provider.
