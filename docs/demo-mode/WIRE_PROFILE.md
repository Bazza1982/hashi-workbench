# Workbench consumer wire profile — Shared Demo v2

Authority: HASHI `docs/demo-mode/CONTRACT.md` at local test commit
`fb9e6979ea65320845765c68e2ff87364b9d6a8a`.
This is an implementation note for a consumer, **not a second independently authoritative protocol**.
The matching HASHI worktree and this consumer implement the same versioned prose contract and
explicit DTO tests. There is not yet a released upstream machine schema.

The missing field choices used by `shared/demo_protocol.js` and the local fixture are explicit below.
Before deployment, verify these shapes against the pinned HASHI commit or a published authoritative
schema; update this consumer and the lock together. Do not silently accept arbitrary native runtime
objects or fall back to normal APIs to bridge a mismatch.

## Confirmed contract surfaces

Exact `/api/demo/*` operations, dedicated service/visitor/CSRF headers, single HttpOnly Cookie,
config `hashi.shared-demo` / `version:2` / `mode:demo`, closed dangerous capabilities,
lease identity/expiry, bounded attachment intake, text/attachment Run admission, bounded long-poll, structured safe errors.
See the pinned upstream contract rather than copying the normative operation table here.

## Consumer choices needing schema confirmation

- `GET sessions`: `{ok, lease_epoch, sessions:[{id,title}]}`.
- `POST sessions`: `{ok, lease_epoch, session:{id,title}, replayed:boolean}`.
- Message: `{message_id, role:'user'|'assistant', text, attachments:[{attachment_id,filename,media_type,size_bytes,modality}], run_id?}`.
  No HTML format, local path, digest, raw bytes, arbitrary metadata, raw reasoning or tool payload is exposed.
- Attachment lifecycle: JSON stage metadata, bounded `application/octet-stream` content upload,
  then commit. The Run carries only `{attachment_id}` references. Browser files and object URLs
  remain in memory and are released after send/end; no upload body enters logs or browser storage.
- Snapshot: `{ok, lease_epoch, session_id, cursor, messages, activity, has_more, before?}`.
  `activity` is null or `{run_id,state}`. `before` is the next older-page opaque cursor.
- Events: `{ok, lease_epoch, session_id, cursor, events:[...]}`. Every event has
  `event_id`, nonnegative integer `sequence`, `lease_epoch`, `session_id`, `kind`.
- `message.accepted` / `message.final` carry `message` with the message shape above.
- `message.delta` carries `message_id`, `run_id`, `delta`; accepted only after a validated
  config advertises `text_deltas:true`. It is an actual incremental fragment, not the whole answer.
- `run.status` carries `run_id,state`; `run.error` carries `run_id,code`; `session.expired`
  carries only its envelope. Unknown fields are stripped, unknown event kinds rejected.
- Cancel response: `{ok, session_id, run_id, state}`. `stopping` is accepted as a public
  pending-cancellation projection, consistent with the plan's requirement not to claim completion.
- End response: HTTP 202 `{ok:true}`. This is revocation/cleanup admission, not physical purge proof.
- Pagination: response max 100 items; client retains at most 100 messages per Session and a
  256-event deduplication window. Older history uses a bounded historical window; latest reloads
  a fresh snapshot. No transcript archive in the frontend.
- Messages at most 32,768 Unicode code points; deltas at most 8,192; total upstream response
  at most 1 MiB; identifiers ASCII alphanumeric/underscore/hyphen, 1–160 characters.
  Cursors use URL-safe ASCII with dot/tilde, at most 2,048 characters.
- CSRF is header-safe ASCII, 16–256 characters. Visitor is base64url/hex-compatible opaque
  32-byte-token encoding (43–128 characters); credentials are never URLs or JSON public fields.
- Up to four attachments per message, 10 MiB each and 20 MiB combined by the default profile.
  HASHI remains authoritative for owner checks, checksums, native Session persistence, model
  modality support and lease cleanup. Upload capability never implies Tool/file execution authority.

These are fail-closed consumer safety limits. The matching HASHI branch emits these fields, while
the synthetic fixture remains no substitute for PAO/PCM/HER/Worker and provider verification.
