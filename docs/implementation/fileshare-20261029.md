# Workbench File Share — 2026-10-29

## Decision and approval

The user approved the discussed cross-device file rack and explicitly requested
branch `feature-fileshare`. Implementation uses the existing non-production
Workbench checkout, based on current GitHub main. The production Workbench and
HASHI4 are outside this development operation.

File storage/access belongs to Workbench. Frontend Connector owns the handoff
into existing Agent drafts; no runtime authority or model choice is introduced.
Architecture, ownership and user-visible limits are in [File Share](../FILE_SHARE.md).

## Implementation

The shared file contract is the single source of truth for opaque IDs, media
classification, content URLs and deep links. One disk-backed store owns the
index and uploaded blobs. Routes reuse existing Workbench request provenance;
original host paths have a narrower direct-loopback admission.
Byte-range responses and ZIPs stream instead of buffering whole media files.
Existing attachment/image viewers are reused, with installation files resolved
outside Agent/Session cache identity.

New optional Canvas note metadata preserves the file reference across persistence,
history and import/export; the card resolves the shared file and uses the same
viewer. Agent actions use existing durable draft attachments, preserve the current
draft, detect conflicts, and capture the connection selection through completion.

## Regression discovered during integration

The full browser journey restored an attachment from disk after refresh but then
an independent batch draft refresh left the visible editor's attachment list
empty. A subsequent editor pull could persist that empty list over the restored
draft. Two focused regressions reproduced the missing adoption notification and
the risk of overwriting live input before its local persistence timer fired.

The fix reads the live editor snapshot for batch reconciliation, preserves
divergent edits as conflicts, and notifies the owning editor whenever an accepted
remote snapshot updates the shared cache. Existing draft ownership, conflict,
deletion and failed-send recovery checks are retained.

## Evidence and release boundary

Initial File Share tests failed before the new implementation existed.
The two batch-refresh regressions failed before the sync correction and passed
after it. A built-UI journey now verifies upload on one browser and preview/download
on another, image viewing, actual WebM playback time advancement and seek, durable
Agent draft restoration, Canvas card restoration, reference removal without
original deletion, ZIP contents, and desktop/phone-width layout bounds.

The browser recorder was unsuitable as a video-fixture generator in this Windows
headless environment. The test uses a generated two-second VP8/WebM fixture; it
still observes actual playback and HTTP range traffic. This is not a claim about
all video formats.

Implementation/build/tests, independent review, official non-production acceptance,
production adoption and user-device acceptance must be reported separately.
This branch does not authorize production deployment or HASHI lifecycle changes.
## PR #22 review corrections

The review starts at PR head `bc6e497190ad6f1654d62c394984c1784237e693`.
The current user explicitly requests fixes in this same PR with no merge or deploy.
Functional owner remains Workbench / Frontend Connector; HASHI Core is unchanged.

- Add a configured public Workbench base URL, reject loopback copy links and test
  desktop loopback to a genuinely different forwarding origin.
- Scope private revalidation to File Share bytes/thumbnails, evaluate current
  ETags only after open/revocation checks, preserve byte ranges and prevent a
  second Express freshness check from hiding rapid thumbnail revisions.
- Serialize draft appends through the existing owner. Persist pending staged IDs,
  coalesce repeated clicks, recover confirmed acknowledgements after reload, and
  report partial/uncertain outcomes instead of unsafe rollback or restaging.
- Reclaim only old managed UUID regular files after validated-index checks.
  Protect active uploads, originals, links and unknown paths; reserve recent
  orphan bytes and measure actual persisted storage on reopening.
- Resolve each Canvas card through one descriptor endpoint. Document and display
  Chat/Telegram versus Simple Session scope. Return Windows ACL errors and explain
  their persistent effect.

New server/link/recovery regressions and draft failure/concurrent-edit regressions
were first observed failing against the original implementation, then passed
after fixes. Exact logs and native/public-entry receipts remain in private delivery
evidence, not in this repository.

The existing public entry was tested without cookies: File Share listing, content
and thumbnail requests all received the existing Cloudflare Access redirect.
This verifies the deployed entry's authentication coverage, not candidate adoption.
The user confirmed that no protected non-production external URL currently exists.
Physical-phone and authenticated candidate/proxy acceptance therefore remain
blocked. Keep this PR a draft; recommendation is hold until that evidence exists.
No production deployment, HASHI lifecycle action or authentication system was added.

## Production approval and usability follow-up

The user subsequently authorized production deployment for their own testing.
PR #22 was merged and the full version adopted; this supersedes the earlier
no-deploy instruction and phone/proxy hold for that release. Physical device
acceptance remains a separate user result.

Post-deployment feedback identified that Simple mode hides the shared layout
selector but had no File Share menu entry. Normal wide mode already included
the layout option; it now also has a direct header shortcut. Simple has its own
visible entry, phone/tablet Settings reuse the existing navigation-card style,
and Back restores the opening presentation.

Rename now edits the basename only and displays the unchanged extension as a
separate readonly suffix. Existing revision/conflict handling is retained.
Primary, filter and selection actions are grouped with touch-size controls.
The library, cards, actions and dialogs use defined theme surfaces; the initial
unresolved surface names had produced transparent menus/dialogs.

The pre-fix built release failed Simple navigation and basename-only editing
on five widths. An additional rendered regression reproduced transparent page
surfaces. The corrected build passes all 28 Chromium/WebKit journeys, including
ordinary entry points, return navigation, opaque surfaces, rename/download and
reload at 1440, 1180, 834, 390 and 320 CSS pixels. Native Windows uses the actual
Simple menu in wide, regular and compact windows. Focused tests (68), full
server regressions (806), UI pretests (93), UI policy (876), and the production
runtime build passed. Screenshots are captured after the existing navigation
completion signal, rather than during a View Transition.

Changes remain in Workbench presentation and its test/docs layer. No HASHI Core,
authentication, Agent lifecycle or production-only patch is introduced. CI, full
version adoption and the user's physical phone/iPad test are recorded separately.
