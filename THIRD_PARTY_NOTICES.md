# Third-Party Notices

**Product** · HASHI Workbench 2.0.0-beta.1

## HASHI and Kasumi

HASHI foundation · Copyright (c) 2026 Barry Li. MIT. The recorded upstream
baseline is `cdc2c9ff201153be2ed27dd824bd6d60efa1af76`. Keep its copyright
and permission notice in [LICENSES/MIT.txt](LICENSES/MIT.txt).
See [HASHI](https://github.com/Bazza1982/HASHI).

Kasumi core and the identified template-binding contracts retain their MIT
licence and contributors' notices in [kasumi/LICENSE](kasumi/LICENSE) and
[kasumi/NOTICE.md](kasumi/NOTICE.md).

Historical HASHI lineage notices identify Claw Code at
`4ea31c1bc91c4e9bcbd67d51c550c01e127e6d0d` (MIT, Copyright (c) 2026
UltraWorkers and Claw Code contributors) and separately note neonize
0.4.3.post0 (Apache-2.0) and Segno 1.6.6 (BSD-3-Clause, Copyright (c)
2016–2025 Lars Heuer) for the HASHI Remote linked-device channel.
Those are HASHI runtime/Remote notices. The Workbench source manifest and
lockfile do not include those three components as dependencies. Consult the
runtime's own inventory if redistributing it alongside Workbench.

## Source and bundled web components

- **XYFlow / @xyflow/react 12.12.0** · MIT, copyright webkid GmbH. Workbench
  reuses the upstream Canvas interaction layer and base stylesheet. Keep the
  installed licence and Canvas attribution.
- **Blackboard libraries** · Seven pinned libraries are vendored, with licence
  and copyright entries in [their notice file](public/blackboard/libs/LICENSES.md).
  KaTeX 0.16.11 retains its MIT terms for the CSS and embedded WOFF2 fonts.
  Apache ECharts 5.5.1 retains its [NOTICE](public/blackboard/libs/ECHARTS-NOTICE.txt)
  and [Apache-2.0 text](LICENSES/Apache-2.0.txt). The public Blackboard
  library catalogue omits p5.js. Core Blackboard documents and the remaining
  bundled libraries continue to work offline.
- **Call VAD** · Silero VAD v5 (MIT) and ONNX Runtime Web 1.21.0 (MIT).
  The ONNX model, WASM and JavaScript loaders retain their licence texts and
  bundled runtime component notices. See the [VAD inventory](src/features/call/vad/README.md).
- **File Share test inputs** · The MIT Word sample and its notice remain in
  the [fixture inventory](tests/fixtures/fileshare/README.md). The public
  source omits the third-party HEIC sample.
- **Media and artwork** · Only assets with documented distribution rights
  belong in the public snapshot. This rule applies to bundled avatars,
  desktop art and generated media. Existing brand use grants no trademark
  rights. Private user and partner avatar packs stay outside source packages.
- **Desktop browser and audio** · Barry Li's approved browser wrapper and
  bundled avatars are AGPL-3.0-only. The bundled timeout cue
  is generated from oscillator samples using Python's standard library
  ([generator](scripts/generate_timeout_cue.py)). The public tree contains
  neither the former Edge TTS recording nor the provider-generated profile
  preview recordings and their manifest. Separately downloaded prototype
  sherpa-onnx models remain outside the source inventory.

## Desktop and native packages

- **Electron 43.8.4** · MIT (Electron contributors and GitHub Inc.).
  **Chromium** uses BSD-3-Clause for its principal project code, and its
  separately licensed dependencies retain their own notices. Distributions
  must preserve Electron's licence and Chromium's bundled notices (including `LICENSES.chromium.html` from the matching runtime ZIP).
  The npm package licence alone does not describe the desktop binary. See the
  [Chromium licence](https://chromium.googlesource.com/chromium/src/+/main/LICENSE).
- **Sharp 0.35.5** · Apache-2.0. The optional Windows x64 binary
  `@img/sharp-win32-x64` 0.35.5 declares
  `Apache-2.0 AND LGPL-3.0-or-later` and bundles libvips 8.18.7.
  Optional packages vary by OS and architecture. Identify the actual linked
  libraries and codecs per artefact. Preserve the matched notices and provide
  the exact corresponding LGPL source and the replacement/relinking mechanism
  required for the packaging method. Keep the LGPL reverse-engineering rights
  for debugging modifications. Include any LGPL and GPL texts applicable to
  the shipped libraries.
- **Standalone Windows runtime** · CPython 3.14.10 (PSF licence) and Pillow
  13.0.0 (MIT-CMU). Preserve the Python distribution licence, Pillow wheel
  licence metadata and SBOM, and the native codec notices. Download identities
  and SHA-256 values are pinned in
  [the standalone build script](scripts/build_standalone_desktop.mjs).
  The HASHI-derived session bridge retains its upstream MIT terms.

Dependency manifests and lockfiles describe the source install. Archive an
SBOM, matched licence bundle and any required corresponding-source materials
for each redistributable build. Review that exact artefact before release.
