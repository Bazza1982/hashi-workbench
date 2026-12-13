# File Share

Owner: Workbench / Frontend Connector presentation and Workbench local server.
Status: installation-owned feature; source, production adoption and device acceptance are recorded separately.

## User experience

Desktop: use Layout → File Share, without a duplicate header button in normal mode.
In Offline Read, the Layout selector stays locked and one File Share fallback button
remains available while the local Workbench server is reachable.
Simple mode: open its menu → File Share. Phone/tablet: Settings → the File Share card.
Back returns to the presentation that opened File Share; a direct link returns to Chat.
Desktop previews open beside the results, with a full-screen option. Narrow layouts
use the full-screen reader and a bottom filter sheet. Audio keeps playing in its own
mini-player while other files are browsed; opening a file alone never starts playback.
The library belongs to the Workbench installation and stays available when HASHI
is disconnected or a different connection is selected.

- Upload multiple files, drop files, paste screenshots, see progress, and cancel. While the local library is still being identified, the temporary legacy upload entry stays disabled; an upload begins only after the owning interface is ready so it cannot be cancelled by that initial transition.
- Search names, original captions and bounded document/OCR/transcript content; combine
  Agent/source/direction/date/type/folder/tag/retention/index-status filters and save views.
- Use favorites, nested folders, notes and version groups. Select this page or all matching
  files explicitly; batch results retain successes and distinguish uncertain operations.
- Preview images, PDF, Office documents, archive directories, isolated HTML/SVG,
  plain text, audio and browser-supported video. See the format matrix below.
  Videos use HTTP byte ranges, including seeking and HEAD requests.
- File actions: preview/download, copy a Workbench access link, rename, remove,
  send to an explicitly selected Agent's draft, or add a file card to Canvas.
- Native desktop selection/drop on the host registers an original-file reference
  without copying it. A host browser can register one explicit absolute path.
  Remote browsers upload bytes to the host; they cannot register host paths.
- Native desktop can reveal a registered file in its folder. Missing references
  can be relocated from the host. Removing a reference never deletes its original.

Links reuse the deployed Workbench access boundary. They are not anonymous public
share tokens. The host must remain online and reachable through the existing
Workbench entry point. No new listener, login system or Core policy is introduced.
Workbench runs deterministic parsers in bounded Workers. Explicitly enabled OCR/STT
uses the selected PAO content service, reusing its isolated native/configured local
or LAN service. Workbench does not become an Agent/model runtime.

Set `HASHI_WORKBENCH_PUBLIC_BASE_URL` on the Workbench server to its existing,
externally reachable HTTP(S) entry point (for example `https://workbench.example/`).
The value is exposed as `public_base_url` in File Share metadata; credentials and
loopback/unspecified hosts are rejected. Desktop localhost clients use this value.
Without it, copying from localhost is stopped with an explanation. A browser already
using a non-loopback entry may use that entry. Configuration does not establish
reachability or authentication: verify the actual protected entry on another device.
The browser regression uses a genuinely different forwarding origin, not two
contexts on the same localhost URL.

## Storage and limits

The library uses `fileshare/` under the configured `HASHI_WORKBENCH_STATE_DIR`.
Its durable index stores opaque file IDs, source type, private host path,
display name, timestamps and per-file revision. API listings never disclose paths.
Uploaded bytes are streamed to a temporary file, flushed, then published.
Interrupted/failed uploads do not publish a record. Original references remain
outside managed blob storage. Formal chat attachments can also be retained as verified
library copies. Source metadata and retained bytes publish together, stable IDs survive
capture and deduplication, and prepared bytes can recover after an interrupted rename.
Explicit references remain references until the user requests a library copy.

Startup and each new upload reclaim unindexed UUID regular files in the managed
staging/blob folders only after a one-hour grace period (longer than the upload
deadline). Live uploads in this process, all indexed paths including explicit host
references, symlinks, hard links, directories and unknown names are protected.
Unreadable metadata prevents reclamation and File Share writes without preventing
unrelated Workbench features from starting. Recent unclaimed/staging bytes reserve
quota until reclaimed; storage accounting measures actual indexed blob bytes after
restart. External original references do not count toward managed-upload quota; an
original reference that points into managed storage still reserves those actual bytes.
Resumable and prepared transfers stay protected across restart. Derived search files,
metadata, staging and retained managed bytes are included in reported library usage.

Defaults: 8 GiB per uploaded file, no artificial total storage cap (bounded by host disk space), four concurrent
uploads, 10,000 entries, a 30-minute upload deadline. Configure positive byte
limits with `HASHI_WORKBENCH_FILESHARE_MAX_FILE_BYTES` and optional
`HASHI_WORKBENCH_FILESHARE_MAX_TOTAL_BYTES`.
ZIP downloads allow up to 64 files and 2 GiB; archive bytes stream to the response.
Larger files use individual downloads; this version does not generate ZIP64 archives.
Existing reverse-proxy body limits/timeouts can impose a lower remote limit.
The unified library uses 4 MiB verified upload chunks, with 32 durable unfinished
intents and at most four active upload/hash operations. Reselect the same file after
reload; filename, size, modification time and every saved prefix checksum are checked.
Offset/hash retries are idempotent; a lost acknowledgement is observed before retry.
Cancellation does not delete a completed file. Browser file-read failure preserves
completed chunks and asks for reselection instead of inventing successful recovery.
Legacy direct upload remains supported by the existing API.

Rename edits only the basename. The extension appears separately and remains
unchanged, including common compound suffixes such as `.tar.gz`. Pasting a full
name with the existing extension does not duplicate it. Extensionless files and
dotfiles remain editable without inventing a suffix. Removing a host reference
still preserves the original file.

Renaming or removal requires the displayed file revision. A concurrent change is
rejected for refresh, not silently overwritten. Unreadable metadata is preserved
and blocks writes. Native references may change when the original is edited;
moving/removing an original makes it unavailable until relocated.
Do not run multiple independent server writers against one state directory.

Original HTML/SVG and other active document bytes download only. Their derived
previews are separate sanitized documents in an opaque, scriptless iframe with
no external requests, forms or parent-origin access. Content responses use
`nosniff`, a sandbox policy and opaque IDs. Direct/proxied request provenance
uses the existing shared Workbench guard. Host-only operations additionally require
a direct loopback request without forwarding headers. Symlink replacement is
rejected. Native file access is restricted to the trusted local Workbench window
and actual native file choices; selected Windows files reuse the existing
LocalService read grant. Grant errors/timeouts are returned through native IPC
and shown to the user; no selected paths are registered when native preparation
fails. The per-file Windows LocalService read permission is persistent, not a
revocable File Share capability. Removing a reference does not remove that ACL.
A multi-file selection that fails partway may already have granted earlier files.
Review/revoke OS permissions in Windows separately if required; automatic revocation
could disrupt another existing use of the same file.

Video playback depends on the browser's codecs (common H.264/AAC MP4 and WebM).
There is no automatic transcoding. The original download remains available for
every format. Read-only Office previews remain available after the embedded
Kasumi editor and WORDO/Nexcel create/import actions were retired from Canvas.
See [retained and retired features](RELEASE_NOTES.md#retired-and-replaced).

## Read-only previews

| Formats | File Share preview |
| --- | --- |
| JPEG, PNG, GIF, WebP, AVIF, BMP | Existing browser image viewer |
| PDF | Local PDF.js canvas and selectable text, previous/next page; no native plugin or Open jump |
| DOCX | Sanitized document content, including bounded embedded raster images |
| DOC, RTF | Extracted document text |
| XLS, XLSX, XLSM, XLSB | Worksheet selection and formatted cell values; no formula or macro execution |
| PPTX, PPSX, POTX | Ordered slide text and bounded embedded raster images; previous/next slide |
| PPT | Current persisted presentation's slide text; previous/next slide |
| ZIP, 7z, RAR, TAR, GZ, BZ2, XZ | Archive directory (names and sizes), never extraction to the host |
| HEIC, HEIF, TIFF/TIF | Bounded WebP rendering with frame/page navigation |
| HTML/HTM, SVG | Sanitized, isolated local content; scripts, forms and external resources disabled |
| TXT, MD, CSV, JSON, LOG, YAML/YML, XML, JS, PY | Existing bounded plain-text view |
| Browser-supported audio/video | Persistent audio player with seek/speed/queue, native video range/seek support, actual transcript time points |
| Unknown formats | Translated explanation and original download |

Office previews are simplified reading views, not exact Office page/slide layout.
Charts, embedded objects, animations, macros and formula recalculation are not
supported. Legacy DOC/PPT and RTF show text rather than full formatting. The UI
states this limitation. No private document is sent to an external viewer.
Common PDF, OOXML/OLE, raster and HTML/SVG signatures can recover preview when a
filename lost its extension; this does not rename a file or alter its bytes.

Derived previews use a disposable parser Worker, at most two concurrently, with
a 15-second deadline and a 128 MiB JavaScript heap limit. This heap limit is not
a hard native/WASM memory cap. Source bytes are limited to 32 MiB, derived JSON
to 4 MiB and display text to 2 MiB. Office ZIP/XML reuse the existing package
bounds and DTD rejection. Images are limited to 80 megapixels and rendered within
1600×1600. Workbooks display at most 64 sheets, 500 rows and 64 columns per
selected sheet, with a bounded window around a selected search cell; archive directories display at most 1,000 entries. Truncation is
reported for tables and directories. Office previews can omit unsupported or large
embedded images/objects. ZIP64 and some archive variants remain outside the bounded
ZIP reader.
Password-protected, damaged, unsupported or oversized inputs get a localized
explanation with the original download action; no password is requested.

PDF uses its separately lazy-loaded browser Worker, local fonts/CMaps/decoders,
range reads and an eight-million-pixel canvas bound. Active PDF scripting and XFA
are disabled. It does not depend on the browser's plugin or navigate raw API
error documents. The existing same-Workbench request guard remains unchanged.

## Content caching


List refresh is visibility-aware: cancel and invalidate a pending list read when
hidden/page-hidden, then refresh promptly on return even if the old transport
ignores cancellation. A File Share-only 30-second deadline bounds both fetch and
response-body waiting. Keep the ten-second cadence after completion; manual
refreshes coalesce with the current read. Successful reads clear only list-sync
errors; mutation errors remain independent. Shared polling defaults and other
consumers are unchanged. See the
[post-merge review](implementation/fileshare-postmerge-20261029.md) and
[preview implementation](implementation/fileshare-previews-20261029.md) for evidence.
Content, thumbnails and derived previews use
`private, no-cache, max-age=0, must-revalidate`.
Lists, mutations, ZIP responses and unrelated APIs retain their existing no-store
policy. Each conditional request passes the existing request guard and reopens the
current indexed file before evaluating its ETag, including HEAD. Thumbnail validators
include the transformation version; derived preview validators also include the
selected page/sheet. Completion reopens the file to reject removal or source/revision
changes during processing. Weak If-None-Match comparisons and lists are supported.

Mutable references can change more than once per second, so date-only freshness
and date-only If-Range fall back to a full response. Exact ETag If-Range still
returns 206; ordinary ranges, suffix ranges and 416 remain supported. Removal,
relocation, rename and host-file replacement invalidate reuse. A browser may keep
private bytes, but ordinary HTTP reuse must revalidate. Explicit device copies are a
separate opt-in Cache API owner, never a service-worker rule caching arbitrary APIs.
Only copied files are offered when the server is unreachable, with stable Blob URLs
across offline refresh. Limits are 256 MiB per device copy and 512 MiB per device.
Browser quota/availability may impose a lower limit. Device copies and downloads
remain under that device's control after library deletion. Already displayed/downloaded bytes
and a response already streaming cannot be recalled.

## Agent and Canvas handoff

Agent actions append to the existing connection/endpoint/Agent-scoped draft using
the shared draft store. The destination is **the current Chat/Telegram draft** for
that Agent, not a Simple-mode Session draft. Simple uses its selected Session scope;
File Share deliberately does not guess a Session from an Agent selection. The dialog
states this destination. They never submit a request automatically. Chat attachment
limits remain 64 MiB combined and 16 attachments. The operation aborts when its
connection selection changes and never forwards a host-only path to a remote Agent.
A staged draft attachment is a snapshot; later changes/removal in File Share do not
rewrite that draft.

Appending runs through the existing serialized draft writer, reading the live
editor at execution time and notifying it of attachment adoption. Same-file clicks
coalesce while in flight. A browser-local receipt retains the staged descriptor per
ordered file set/target through 409, 500, lost acknowledgements, library revisions and reload.
Retries reuse that ID rather than staging another attachment; existing text and
concurrent edits are preserved. A confirmed server snapshot can recover a lost
volatile attachment cache after reload without restaging.

Unsafe rollback is not attempted: the UI reports prepared-but-unconfirmed state
and directs the user to the Chat/Telegram conflict controls. An ambiguous staging
response, a changed offline draft, or an attachment sent/removed elsewhere pauses
automatic replay for manual review. Receipts are per browser, not cross-device
handoff transactions; separate deliberate actions on another browser are separate
handoffs. Normal temporary draft-attachment expiry remains unchanged.

Canvas stores a validated `shared_file_id` on an ordinary note card, using the
existing mutation queue and revision contract. Cards survive reload/export/import,
offer preview/download, and resolve the current shared resource on the same
Workbench installation. They do not embed file bytes or grant access to another
installation. Removing a shared file leaves a visible unavailable reference.

## Collection, search and deletion

Collection and content indexing always run: the server collects every enabled connection in
the background, whether or not a browser is open, so there is no cross-machine switch to
configure. The library list follows the instance this browser is attached to - switching
instances switches the list immediately, and an explicit source filter still wins. The
collection dialog edits what a person actually chooses: content indexing, media
recognition, the compute target and the recycle-bin retention. Saving sends only the fields
that changed, so a value another window saved meanwhile is never overwritten by a draft
that was already open; a write that lands after the last refresh is still reported as a
conflict. The server owns historical backfill and incremental capture
while the browser is closed. Signed per-source cursors, instance/token/endpoint fences,
metadata-first waiting entries and verified retained copies survive reconnect/restart.
Hidden/internal traffic and uncommitted draft attachments are excluded. Source failures
keep the known directory and cannot masquerade as an empty completed history.
A failed connection pauses catalogue polling for 30, 60, 120, 300, then at most
900 seconds across consecutive failures. A successful poll clears its pause and other
connections keep polling. Catalogue timeouts use the sync error code
`fileshare_source_timeout`.

Native text extraction covers PDF pages, Office text/cells/slides, archive names and
plain/isolated-web text within parser limits. OCR and audio/video transcription require
a separate media-processing opt-in and pinned PAO connection; Compute additionally
requires explicit permission in that configuration. Limits are 32 MiB source input,
2 MiB derived text and 10,000 segments per file, with bounded per-operation time and
concurrency. Truncated/failed/unavailable content is reported as incomplete search,
never silently as content without matches. Time locators come from actual transcription
segments; a text-only service cannot produce a seek point. Captions/metadata remain
searchable without waiting for content extraction.

Source identity and all original occurrences remain immutable after retention. Legacy
history with unknown Agent incarnation retains Session custody, rather than being
assigned to a new same-name Agent. Date/direction/Agent conditions must match one
occurrence. Rename changes only the display name; equal bytes deduplicate, while
same-name different bytes remain separate. Recently viewed/playback activity has its
own revision and never invalidates content or conflicts with ordinary note editing.

Default removal moves a library item to its 30-day recycle bin; restore preserves
organization, provenance and indexed content. Permanent deletion requires a separate
confirmation and removes owned bytes/derived text only when no other registered
original retains those bytes. Durable occurrence exclusions prevent historical replay
from resurrecting a removed file; a new actual source event is treated separately.
Original chat messages, external originals and other devices' copies are separate
owners. This UI performs library-only deletion and never claims global forgetting.
An explicit request to forget underlying material must coordinate PAO/PCM source
removal and this library's matching retained/derived data, reporting partial completion
when either owner is unavailable. Clearing only a search index is not full forgetting.

## Development verification

Run `npm run test:fileshare` for the focused persistence, permission, preview,
range and draft-handoff checks. After `npm run build`, use
`npm run test:e2e:file-library` to exercise the built UI against isolated local
stores. The command includes both the File Library browser and File Share UI
scenarios. Set `HASHI_WORKBENCH_LIBRARY_TEST_BROWSER=webkit` to select WebKit
for the File Library scenario; it does not switch the File Share fixture.

These checks do not establish a real HASHI hand-off, native OS picker, Windows
ACL, physical phone, or external proxy result. Record applicable checks
separately under the [non-production standard](NON_PRODUCTION_ACCEPTANCE.md).

## Explicit /getfile retention

A user-selected HASHI `/getfile` creates one incoming canonical attachment and
explicitly retains that file in the existing File Library even when background
capture is paused. The authenticated native receipt supplies source identity,
SHA-256 and byte size; the gateway streams the existing attachment route.
The copy uses the same quota, hash verification, atomic retention and preview
sandbox as other library files. Copy failure leaves a durable source intent;
`POST /api/fileshare/library/retry-copy` accepts its opaque file ID and never
resends a conversation message. See [GETFILE_WORKBENCH.md](GETFILE_WORKBENCH.md).

## Indexed chat attachments (no local copy)

Background capture indexes a chat attachment as metadata only: the row records
`source: "remote"` with the origin identity (connection, Agent, message, attachment
and binding) plus size, media type and preview kind, and keeps **no bytes and no
local path**. Uploads and explicit host references are unaffected, and a corrupt
indexed row fails closed instead of making the rest of the library unreadable.

Preview, content and ZIP download resolve that origin on demand through the
attachment route of the instance that actually holds the file, so an indexed entry
costs no disk on the Workbench host:

- `GET /files/:id/content` streams the origin bytes, forwards `Range` (and trims the
  body itself when the origin answers a ranged request with the whole file), and
  keeps the same ETag/304 and HEAD rules as local files;
- `GET /files/:id/preview` runs the origin bytes through the same preview sandbox
  and answers the same `{ok, preview}` JSON as a local file;
- `POST /download` zips indexed and local entries together;
- `GET /files/:id/thumbnail` draws a local tile for an indexed image instead of pulling
  the original: a list renders every image row, so the origin is only asked for bytes
  when the user opens, plays or downloads the entry.

A download stays a download end to end: when the library would not inline the file
(or the caller asks for `?download=1`) the origin request carries `?download=1`, so
the origin applies its download bound instead of the smaller inline one (HASHI:
25 MiB inline, 64 MiB download); the direct download and the ZIP both pass it.
Inlining follows the same allowlist as local files, and the proxy keeps the
sandboxed `Content-Security-Policy` and the origin's own `Content-Disposition`, so a
file the origin forces to download is never opened inline here.

An indexed entry is served only while its stored binding still matches the
connection (token, address and instance) and that connection is enabled — the
same two conditions the gateway applies to a forwarded request. Otherwise the
request fails with `fileshare_source_unavailable` rather than reading a stale
host. Both are proven before any conditional answer, so a matching
`If-None-Match` cannot turn a rebound or a disabled entry into a 304.
