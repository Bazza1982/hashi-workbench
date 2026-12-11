# Debug Call formal integration baseline — 2026-10-11

Status: merged into `main`; see the [October 13 closeout](main-closeout-20261013.md).
The dated validation and live observations below retain their original scope.

Owner: Frontend Connector, with PAO Call Function for the backend contract

Layer: external Workbench and replaceable Functions

Protected Core: unchanged

## Why branch ancestry was insufficient

The named release branches were already ancestors of `debug-call`. The
regressions came from approved and live-verified changes that still existed only
as working-tree changes in the 2026-10-09/10 release checkouts. Reconstructing a
"clean" branch from commits alone omitted those changes even though their
decision records and live receipts described them as deployed.

The authoritative recovery inputs are:

- the committed nightly, Call restore, history-order, control-visual, and direct
  Call lineage already below `debug-call`;
- the tracked working-tree patch retained by the latest
  `fix/kurage-history-order-20261010` checkout;
- the Call availability, approved restore, media-default, unread, and desktop
  decision records retained by the preceding release checkouts.

Backup `.orig` files, temporary evidence, and historical HASHI2 cloud speech
experiments are not product inputs.

## Branch and worktree reconciliation

The final audit compared `debug-call` with the recent formal Workbench branches
`fix/call-control-visual-20261010`, `fix/kurage-history-order-20261010`,
`fix/call-approved-restore-20261010`, `release/nightly-hashi3-20261008`,
`deploy/simple-nightly-20261005`, `fix/nightly-20261006`, and
`deploy/call-cloud-paired-20261006`. Their committed changes are ancestors or
patch-equivalent. Workbench's older
`origin/fix/status-path-duration-drafts-20260917` has one documentation-only
tip and one patch-unique implementation commit; its stopped/superseded terminal
handling, authoritative timestamps, and configured/workspace path facts are all
present in newer `debug-call` code, so it is not a merge input. Workbench
`main` commit `de235f0` is represented by patch-equivalent commit
`a3b82f3` for exact Session/Run cancellation and has subsequently evolved.
The divergent rolling-caption commit retains identical core streaming tests and
evolved current implementation files; its separate historical decision note is
superseded by this baseline.

The corresponding HASHI audit corrected one earlier classification:
`migration-hashi2/preserve/h2-runtime-cache-20260917` contains the formal
runtime-fingerprint cache and its tests, but those two commits were neither
ancestors nor patch-equivalent. Their still-valid behavior is ported onto the
current Function generation API. The branch is not merged wholesale because it
also carries an older dependency-drift implementation that has already been
superseded by the current `compare_function_candidate_runtime` contract.
The earlier worker-startup optimization is already an ancestor of `debug-call`.

`fix/nightly-nonvoice-20261003` is an obsolete divergent line: merging that
branch wholesale would delete later approved repairs. Its relevant immediate
media behavior is retained and checked semantically by the current Call suite.
Tracked changes from the active October 9/10 release worktrees were reviewed
separately and consolidated before this audit. After the targeted cache port,
no remaining formal branch or tracked release-worktree change is an integration
input.

## Required behavior retained by this baseline

### Restart and message recovery

- Local Workbench readiness uses `/api/config?local_only=1`, verifies the
  runtime response shape, and never waits for the selected HASHI upstream.
- HASHI reboot completion is independent of optional presentation
  acknowledgement.
- Repeated verification in one process reuses the authoritative runtime
  fingerprint only while policy, lock, protected Core source, and installed
  distribution metadata remain unchanged.
- A generation already returned by `qualified_generation()` may skip only the
  immediately duplicated source check in `prepare_generation()`. Default and
  untrusted preparation still verify, and final pre-cutover verification remains.
- Worker preparation obtains its dependency digest through that current
  fingerprint cache rather than rescanning installed distributions directly.
- Receipt persistence retries only transient Windows pre-commit replacement
  denials. Permanent permission errors, conflicts, disk errors, and
  post-commit durability failures still propagate.
- The canonical pre-reboot message stays in the source Agent conversation.
  Completion is shown only after an authoritative terminal receipt and restored
  connection health.
- The first terminal receipt observed after changing connections establishes
  that connection's baseline and is not presented as a new restart. An active
  operation and a terminal receipt first created after activation remain
  visible.
- Confirmed success dismisses automatically after four elapsed seconds,
  including while the page is hidden. Dismissal is durable for that operation:
  polling cannot resurrect it, and an old timer cannot dismiss a newer reboot.
  Manual dismissal remains available.
- Conversation polling keys include Agent, Session, and context generation.
  Missing scoped cursors require a fresh snapshot, and a response that reveals
  a new generation stores its cursor under that actual scope. This restores
  post-reboot messages without mixing the old generation.

### Conversation history and unread state

- Replayed finals and delayed failures retain canonical conversation order.
- Unread received/read watermarks survive refresh and restart. Authenticated
  legacy adoption is account- and instance-scoped, idempotent, and preserves
  genuine offline replies.
- Historical paging cannot mark a proven older page unread, while later offline
  arrivals remain unread.
- Deleting an Agent is verified through observable selection and conversation
  cleanup; the retired source-string assertion is not restored.

### Call and Phone

- The fixed Phone control starts or returns legacy `/phone`; the fixed video
  control starts or returns direct `/call` and requests microphone and camera
  together immediately. The routes never fall back to each other.
- An unresolved direct route is refreshed on foreground and rechecked from the
  video launch click only. Phone startup does not inspect or select the direct
  route.
- Camera denial, absence, or failure degrades the same Call to audio-only.
- Camera off/on and microphone mute/unmute work during one Call binding.
- Ringback stops before connected speech or caller admission. Confirmed hangup
  owns the final sound and route settlement.
- Spoken output is natural telephone speech without headings or stage
  directions; the canonical Session answer remains unchanged.
- Default availability and install-time templates remain enabled. Explicit
  opt-out remains effective. Instance-bound availability does not follow an
  unrelated process-wide selection.
- The approved OpenRouter STT, TTS, and vision models, Agent model, reasoning,
  endpointing, privacy fences, retries, captions, TTS prefetch, and recovery
  behavior remain unchanged.
- The superseded HASHI2 cloud-amplitude speech experiment and assertions for
  camera-off video startup, separate Phone/video route selection, preventing a
  launcher from resolving its current route, or fixed reply length are excluded.

### Desktop and presentation

- Desktop presentation pauses unrelated conversation polling, then rehydrates
  through the scoped snapshot path when chat returns.
- Fullscreen owns the viewport; controls remain reachable, auto-hide correctly,
  and never leak local overlay input to the remote desktop.
- Temporary viewing failures never replay input. Busy-control explanations
  survive fresh frames until an explicit successful acquisition.
- Mobile fallback fullscreen, safe areas, ordered input, slow swipe handling,
  landscape controls, and external authenticated access remain intact.

## Validation gate

A release from this baseline must pass, sequentially where startup timing is
measured:

1. reboot banner, reboot policy, system restart, connection transition, Electron
   official launcher, new-renderer route receipt, and local-only readiness checks;
2. unread store, policy, controller, hook, and Agent-deletion checks;
3. the complete desktop suite;
4. the complete Call plus Phone/live suite;
5. full UI policy and server suites;
6. production build and source hygiene checks;
7. live HASHI3 restart with observed elapsed time, canonical messages, restored
   conversation, and automatic success-banner dismissal;
8. independent Phone-entry and video-entry validation after the restart: Phone
   creates only a Phone session, video creates only direct Call, and direct Call
   retains video-first media, reversible controls, captions, ringback, and hangup.

The restart gate also switches away and back before reboot, dismisses one
terminal result, polls again, and proves the old result cannot reappear.

Source, build artifacts, running Workbench service, code loaded by the Electron
renderer, running HASHI Function generation, and physical observations are
separate facts.

## Final HASHI3 integration evidence

The final `debug-call` backend commit `d1a872c8` completed real Lumi restarts
in 17.4 seconds after a cold instance start, then 14.3 and 9.8 seconds.
Canonical start preceded success. The completion banner remained for about four
seconds, dismissed automatically, and stayed absent during later polling.

The subsequent physical Electron Phone-entry smoke test started direct Call and
showed its camera preview. That result is now classified as the routing
regression: the direct Call media, controls, speech, ringback, and hangup
observations remain valid, but a Phone control entering `/call` cannot complete
gate 8. The corrected gate separately proves Phone-to-`/phone` and
video-to-`/call`, including failure paths that must not cross-fallback.

## Branch and handoff rule

The baseline has merged to `main`. Follow-up work now stays on the existing
`main` branch; do not create another branch or worktree. A new baseline must
descend from the consolidated commit containing this document. Branch ancestry
alone is not a release gate: every
approved release checkout must first have its tracked changes either committed
or explicitly rejected, and the candidate must end with a clean worktree.
