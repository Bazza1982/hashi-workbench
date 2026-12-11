# Built-in Robot Avatar Assets

This folder contains the 20 bundled system avatars prepared for the HASHI Workbench robot-avatar feature.

- Format: WebP
- Size: 96 × 96 px
- Count: 20
- Runtime source of truth: `../manifest.json`
- Intended display size: roughly 40–48 CSS px in familiar chat layouts.

Intended assignment: random non-repeating shuffled cycle, persisted per Workbench connection scope and agent ID.

Do not hard-code the filenames separately in UI code; read the root avatar
manifest through the avatar policy/store.
