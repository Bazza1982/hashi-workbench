

## 2026-11-03 — Recover speech tasks independently of HTTP delivery
Workbench negotiates speech-tasks-v1 from authoritative HASHI voice state. It starts one stable preparation/generation identity and uses short status requests; a lost accepted response recovers by that identity. Only a confirmed missing task permits re-submission of the same identity. A generation deadline remains bounded and cannot be extended by polling. If the native estimate exceeds its hard limit, the client recursively splits the untouched text before execution and reuses the original 9B plan. Existing playback batches, persistent recordings, replay and connection/Agent boundaries remain intact. Older HASHI versions retain the legacy protocol until Functions hot adoption.

DOM TimeoutError/AbortError are normalized to typed speech errors rather than numeric DOM codes 23/20. Timeout, cancellation and uncertain-outcome messages have four-locale presentation. The frontend never owns model inference, native process lifecycle, quotas or planning decisions.
Validation includes accepted-response loss, confirmed missing identity, cancellation with a fresh control signal, one-plan 5000-character delivery, complete existing speech delivery/recording tests and DOM exception normalization. Exact deployment/real-inference evidence is separate.
