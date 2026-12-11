# File Share post-merge review — 2026-10-29

Owner: Workbench / Frontend Connector presentation; external Workbench repository.
Base: latest main including merged #22, #23 and #25; the original review began at
7b71f320dfbc052e7ef41ce3ed0b508fc9914b2d.
Scope: one Draft PR. No HASHI Core, service restart, deployment or merge to main.

## Read lifecycle

FileShareMode owns separate list-sync and mutation errors. Both success and failure
must match the current read sequence. A successful current read clears only the
list-sync error. A confirmed write followed by a failed GET remains a successful
write with a list-sync warning, rather than being reported as a failed mutation.

The existing shared visibility-aware polling utility replaces the unbounded
interval. Hidden documents have no periodic list timer; returning visible refreshes
once, then retains the ten-second active fallback cadence after completion.
Manual refreshes join an outstanding GET. A confirmed write or visible return
invalidates older reads and aborts them; sequence checks also reject transports
that ignore cancellation. No chat, draft, unread or media cache policy changes.

## Small presentation corrections

The desktop Layout menu remains the entry; remove its duplicate header shortcut.
Simple-mode menu and phone/tablet Settings entries remain available. In Offline
Read only, the desktop gains one File Share fallback button while the Layout
selector and unrelated operations stay locked.
Bound the desktop search field to 28rem; the existing mobile full-width field
and all other File Share layout structure remain unchanged.

## Preview audit and known defect

The user reports a PDF placeholder/Open action ending in raw JSON
`canvas_origin_denied`. The shared provenance guard returns that historical Canvas
message when a document request lacks an accepted same-origin Origin/Referer/Fetch
Metadata. An originless proxied request is rejected; it is not a format-support
message. Do not loosen that guard or add authentication as a workaround.

The first revision of this PR only audited that failure: native Chromium rendered
a generated PDF, but it did not reproduce the user's fallback/Open path. Those
observations were not PDF acceptance and the defect remained open at that point.

The follow-up request expands this same Draft PR to implement the missing previews.
File Share now renders PDF through local PDF.js canvas/text layers, removing the
native iframe/Open dependency while retaining the shared provenance guard. A real
two-page fixture paints text pixels and selectable text, and page navigation works
through both loopback and a different proxy origin in Chromium/WebKit and hidden
native Windows Electron. An injected content 403 now produces translated text,
never a raw JSON document.

Office, archive directories, converted HEIC/TIFF and isolated HTML/SVG are included
in this expanded candidate. The [owning File Share guide](../FILE_SHARE.md#read-only-previews)
contains the support matrix and bounds. The
[preview implementation record](fileshare-previews-20261029.md) explains the
read-only fidelity and verification limits. The reported 18-page PDF also passes
isolated first/second-page painting and selectable-text checks in both engines at
all three widths. This is automated acceptance, not physical phone/tablet use.

Unknown types retain the translated explanation and original download. Signature
recognition recovers common PDF/Office/raster/web previews after extension loss;
it does not repair a filename or alter original host files.

## Verification

Nine deterministic tests mount the actual component, control fetch completion
order and advance only File Share's timer. They cover failed-then-successful reads,
old failure/new success, old success/new failure, mutation errors surviving reads,
hidden startup/suspension/return, single outstanding redundant read, cross-device
updates, post-write read failures and visible-return invalidation.

Red evidence: five of the initial seven lifecycle tests fail on the pre-fix
implementation. Built UI regression fails on the old duplicate desktop entry;
the compact-search assertion also checks the actual input bounds. Full validation
and CI receipts are recorded in the PR. Source, CI, adoption and user acceptance
remain separate; this PR is not deployed.

## Final review follow-up to 659fc80

Two rendered regression gaps remained in that reviewed candidate: Offline Read
disabled the sole desktop entry, and a pending **automatic** GET held the shared
visible scheduler across hide/show (the prior manual-GET case did not catch it).

File Share now cancels its list-read boundary on document hide/pagehide and
settles that boundary independently of the underlying transport. Its sequence
advances before cancellation; resumed reads can start promptly and late results
cannot commit. A 30-second deadline also bounds fetch and response-body waiting,
reports only a list-sync error, and releases manual waiters/the polling callback.
Supersession and unmount clear that deadline. This opt-in is local to FileShareMode;
the shared polling utility and every other consumer retain their existing behavior.

The Header's fallback is only present for desktop Offline Read (or the unchanged
mobile Settings entry). Normal desktop still has one Layout entry. No unrelated
read-only operation is enabled.

Five newly failing cases on the reviewed source cover missing Offline Read access,
unresolved automatic polling across visibility/page lifecycle, and fetch/body
timeouts. The automatic-poll reproduction explicitly fails because B never starts
until A completes. The updated fixture mounts the real components with controlled
completion/timers; it also covers manual coalescing, late success/failure, normal
cadence and unmount cancellation. A whole built-app Offline Read journey keeps the
local server available while HASHI health is disconnected, then opens, previews,
downloads and returns without unlocking Layout in Chromium and WebKit.
