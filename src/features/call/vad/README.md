# Local microphone acoustic detector

Only microphone speech probability is computed here. No transcription, language
generation, Agent runtime or network model request is added. The existing
browser noise suppression and echo cancellation remain enabled. The user
approved local speech detection for the call input repair on 2026-10-05.

The files are packaged locally, with no CDN/runtime download dependency:

- Silero VAD v5, from `@ricky0123/vad-web@0.0.31`
  (`https://registry.npmjs.org/@ricky0123/vad-web/-/vad-web-0.0.31.tgz`).
  Model SHA256: `2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f`.
  Upstream: https://github.com/snakers4/silero-vad. MIT license: `SILERO_LICENSE`.
- ONNX Runtime Web 1.21.0, from
  `https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.21.0.tgz`.
  Only the WASM browser entry, single-thread runtime loader and binary are
  retained. Upstream: https://github.com/microsoft/onnxruntime/tree/v1.21.0.
  MIT license: `ORT_LICENSE`.

The detector runs in a dedicated browser Worker, warmed during connection and
reused across utterances. It consumes 512 samples at 16 kHz (32 ms), retains the
model's 64-sample acoustic context, and resets recurrent state between captures.
There is no wake-word stage. Source/package integrity and browser acoustic
verification are recorded in the original call task's private evidence.
