# /call local takeover: Workbench

## FYI: HASHI2 experiment review, 2026-10-04

The user reports the call test succeeded; per-device, mobile and `/phone`
acceptance are not inferred. The missing frontend-owned `/call` picker entry is
fixed on `experiment/call-hashi2-20261004`. Picking inserts only; the feature flag,
availability and backend catalogue denials remain authoritative. Focused
red/green and related checks passed (35). Keep this isolated from main and other
instances. See [menu review](CALL_MENU_REVIEW_2026-10-04.md) for the concrete
approved design to use ordinary command menus for configuration and the floating
card for active calls. The 14:28 AEDT approval is now implemented with an explicit
camera-start action and shared menu controls. Offline checks passed (78); live
bundle adoption and physical camera acceptance are recorded separately. The
user's latest screenshot shows an active `/phone` beside unstarted `/call`
settings; it does not prove camera acceptance. Existing `/phone` behavior is
preserved, with command identifiers added to its title/tooltip for clarity.

Use this repository's `feature-call` with HASHI's matching `feature-call`.
Read both `docs/call/IMPLEMENTATION.md` files and HASHI's
`docs/call/LOCAL_HANDOVER.md` for the complete paired test procedure.
Source implementation is delivered; live device/provider qualification is pending.

## Checkout safely

Locate both repositories using their remotes. Record branch, HEAD and dirty work.
Fetch `origin feature-call`; prefer separate clean worktrees over switching a
running or dirty checkout. Do not reset or overwrite local work. Keep this repo
private and do not copy its screenshots/source into the public HASHI repository.
Record both final SHAs together in the acceptance report. No main merge is implied.

## Verify and enable only the intended test instance

```bash
npm ci
node --test src/features/call/call.test.js src/features/call/callReact.test.js src/features/live-call/liveCallPolicy.test.js src/features/live-call/liveCallApi.test.js server/request_privacy_policy.test.js
npm run build
git diff --check
```

Use Node 22. Set `HASHI_WORKBENCH_CALL=1` only in the intended ignored test `.env`.
Preserve existing `/phone` settings and `HASHI_WORKBENCH_LIVE_VOICE`. Restart only
the intended Workbench process with authorization. The paired HASHI shared API
Functions and selected Agent Functions must also be adopted through its supported
process; do not modify/restart protected Core or reboot unrelated Agents.

Configure HASHI's ignored `call_profiles.json` beside its actual `api.config_path`
using its example, with real allowed model/voice IDs and server-side credentials.
The first adapter implements OpenAI-compatible STT/TTS/vision protocols. It does
not implement every vendor's API; do not relabel an incompatible endpoint.
Local targets run on the HASHI host. Cloud targets require explicit consent;
privacy level 2 or unknown metadata intentionally blocks raw cloud media.

## Required acceptance

- Preserve the existing text pane and right sidebar. Verify narrow floating audio
  card, drag, minimize/restore and usable composer. Batch captions must not look
  like fake streaming ASR. The existing single-recording microphone stays separate.
- Speak English, Chinese and mixed technical terms; confirm normal Agent/session
  behavior, exactly one Message/Run per utterance and sequential TTS. Measure
  latency and real provider usage in a small approved canary.
- Enable/deny camera, pin a frame, then move it away before speaking. Verify the
  right frame is used. The view is user camera preview with static Agent avatar,
  not generated video. Closing camera/end must release device indicators.
- Test stop playback, mute, end during reasoning, TTS retry, Agent navigation,
  context/connection changes, background suspend and lease expiry. No duplicate
  admission, automatic replay or silent cloud fallback. Ending media must not
  cancel accepted Agent work.
- Regression-check `/phone` start/mute/captions/recovery/end and reciprocal busy
  protection. Qualify mobile on real devices; mark unavailable cases untested.

Review `npm audit`: initial install reported one high-severity advisory in the
unchanged dependency lockfile. Assess and propose a focused follow-up; do not run
`npm audit fix --force`. Fix call defects on feature branches with focused tests.
Keep recorded evidence local/private and remove secrets from reports. Prepare an
integration/rollback plan, but wait for merge or broad runtime-adoption approval.
