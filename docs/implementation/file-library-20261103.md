# Unified File Library implementation

Workbench's existing File Share store remains the only catalogue writer.
`FileLibraryStore` extends its metadata, revisions, retained byte ownership and guarded
native references. A derived SQLite FTS5 index owns searchable segments only. It cannot
create library membership. Secure deletion and checkpointing remove deleted segment
content; quota checks include derived storage. Upload staging and prepared retained copies
are protected across restart, and a lost metadata acknowledgement never deletes committed
bytes. Content revision is independent from organization and playback activity.

The server-owned collector consumes PAO's signed attachment-only cursor and formal public
history, without a selected chat or browser tab. It persists waiting entries and immutable
occurrences, then takes bounded verified copies. Endpoint/token/instance changes fence
late results instead of retargeting old work. Only the searchable source-message
text is capped at 200,000 UTF-16 code units after visible-text conversion, without
splitting a surrogate pair. A longer message cannot reject its attachment or
hold the catalogue cursor on that page. The canonical message, attachment
identity and complete retained bytes are unchanged; subsequent same-page and
later-page attachments still collect, including after reopening the store.
Historical timestamps do not become migration/import dates. Original-message reads recheck owner and exact attachment custody
in PAO, without selecting a live Session.

Deterministic document parsing reuses the existing bounded preview Worker. OCR/STT is an
explicit call to the selected PAO content owner; no Workbench LLM or Agent runtime exists.
The existing HMAC signs a strict JSON request containing the filename, operation, explicit configured-service opt-in and canonical base64 file bytes. No policy depends on unsigned custom headers or MIME boundary interpretation. PAO bounds both input parsing and native work to two requests; raw input stays capped at 32 MiB.
Real page/cell/slide/time locators are retained, while partial or unindexed content remains
visible as incomplete. Parser/native/input/size/concurrency deadlines stay enforced.
The natural query interpreter is conservative and visible; unrecognized text remains a
literal search and ambiguous names are not guessed. No query executes a task.

The same File Share entry owns server-side filtering/pagination, saved views, favorites,
nested folder organization, notes, explicit version groups, meaningful selection scopes,
partial batch results and recycle restoration. Chunk uploads use a durable intent and
checksummed prefix; unknown results are observed before replay. Draft handoff stages an
ordered file set once and preserves existing draft text and attachments. It does not send.
Offline files are explicit per-device copies, not arbitrary private API caching. Text previews read the retained local Blob; complex documents show their saved indexed text and actual locators with a simplified-preview notice. The original remains downloadable. Chromium covers a global offline transition and cold reload; the Windows Playwright WebKit runner uses aborted real HTTP traffic because its global offline emulation also breaks native reads of a newly-created local Blob. This runner limitation is not a physical Safari qualification.

First use pauses both collection and indexing, selects no source, and leaves media/Compute
disabled. NP validation may use only the authorized test source; source/build/service
adoption and real-device qualification are recorded separately from source/unit/browser
checks. Production adoption is not implied by a green NP test. Large-library latency is
a measurement target and is not claimed from the small synthetic fixture.

The library's permanent-delete action is explicitly local to this owner. Full forgetting
also requires authorized source-owner cleanup; a missing source or a removed index cannot
be reported as full erasure. Other registered originals and separately downloaded/offline
copies remain distinct retention owners.

Validation covers the existing File Share/draft/preview owner suite, all server tests,
UI policy and React integration, Chromium and WebKit library scenarios, and the complete
built App. The built-App check uses real library/draft/Canvas stores on loopback plus a
separate mobile proxy origin: ordered two-file draft staging across a failed acknowledgement,
durable Canvas cards, and an actual offline cold reload with explicit device bytes. The
plain-text side-preview regression checks truncation while retaining the full original.
These automated receipts do not certify physical phones, native OS file dialogs, the
large-library latency target, or production adoption.
