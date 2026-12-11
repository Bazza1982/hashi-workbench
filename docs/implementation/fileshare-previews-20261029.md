# File Share read-only previews — 2026-10-29

Owner: Workbench / Frontend Connector presentation and Workbench local server.
Decision: expand the existing File Share Draft PR following the user's request to
address PDF and the common missing preview formats together. Keep the library's
layout and existing P2 refresh fixes. Do not change HASHI, deploy, restart services
or merge this candidate to main.

## PDF and request provenance

The old native PDF iframe exposed a plugin/Open path that could issue a proxied
document request without accepted same-Workbench provenance. The request guard
correctly rejected that request; weakening it would not be an appropriate fix.

Use a lazy-loaded PDF.js canvas and selectable text layer. Worker, fonts, CMaps
and decoders are shipped with the build; no external viewer or CDN receives files.
Disable evaluation/XFA and automatic whole-file fetching. Keep canonical guarded
content URLs, byte ranges, private revalidation and an eight-million-pixel canvas
bound. Friendly translated errors cover password, invalid data and denied requests.
Back, download, share and history reuse AttachmentViewer; ordinary chat media
continues to use its existing viewer and cache policies.

## Other formats

Use the existing Office ZIP/XML inspector, SheetJS, JSZip and Sharp where
applicable. DOCX uses Mammoth; binary DOC/RTF expose text; modern PowerPoint
extracts ordered selected-slide text and bounded raster images. Legacy PPT follows
the current UserEdit/persist directory rather than scanning obsolete saved records.
These are simplified reading views, not Office pagination, a slide renderer or an
editor. Charts, macros, animations, embedded objects and formula recalculation
remain outside the preview contract. The original download is always available.

HEIC uses Sharp or the bundled libheif decoder; multi-page TIFF and image frames
have navigation. ZIP uses the existing bounded central-directory reader. Other
archives use 7zip WASM in its in-memory filesystem, listing only; no host filesystem
is mounted and no archive entry is extracted to disk.

A disposable Node Worker isolates parser lifetime from the request handler. Limit
source/result/text sizes, concurrent parsing, execution time and JavaScript heap;
this is not a hard native/WASM RSS sandbox. Terminate on cancellation or deadline.
Reopen the indexed source after parsing: removal, rename and replacement reject
obsolete output. Private validators include the selected page/sheet and are only
honored after reopening the current record. No derived preview cache is persisted.

HTML/SVG and converted DOCX HTML pass DOMPurify before entering an empty-sandbox,
opaque-origin iframe with a restrictive CSP. Scripts, forms, active embeds and
external resources are disabled. Raw HTML/SVG and Office files still download as
attachments; the preview descriptor never authorizes inline original bytes.

See [File Share](../FILE_SHARE.md#read-only-previews) for the complete matrix,
bounds and unsupported variants.

## Evidence and release state

The pre-fix preview API fails the new real-decoder tests. A read-only copy of the
old production build also fails the new PDF paint check after its eight existing
file-sharing flows succeed. The expanded candidate passes those checks.

Tests exercise actual DOC/DOCX/RTF, XLS/XLSX, current persisted PPT and ordered PPTX,
ZIP/7z, HEIC/TIFF and HTML/SVG content, plus removal/replacement/revision races,
private conditional reads, parser deadline cleanup, lost extensions and rejected
unsafe Office XML/encrypted ZIPs. The committed HEIC and DOC decoder samples retain
upstream provenance; all other fixtures are generated locally.

Built Chromium and WebKit run PDF pixel/text/page checks and common-format reading
at desktop, tablet and phone widths through loopback and a separate proxy origin.
They verify that script messages, active elements and external HTML/SVG requests
do not escape isolation. Corrupt PDFs and injected denied requests show translated
messages. Existing upload/video/rename/draft/navigation flows remain covered.
Hidden Windows Electron checks real PDF canvas output at three window widths.

The user's reported 18-page PDF was also copied read-only into an isolated fixture.
Both engines at all three widths paint the first page, expose selectable text and
render the second page; the downloaded bytes match the original. The private PDF
and screenshots are not committed to the repository.

Full regression and response/power gates are recorded against the candidate in
GitHub. This remains one Draft PR for independent review; it is not deployed.
Physical iPad/phone use and the real protected external entry are separate manual
acceptance evidence and are not claimed by viewport tests.
