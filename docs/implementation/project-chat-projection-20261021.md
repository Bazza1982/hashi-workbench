# Project chat projection ownership, 2026-10-21

## Decision

Frontend Connector reads of HASHI chat are projections, not project-log writes.
Accepted user and assistant chat is owned by HASHI canonical Session, Run, and
Message records. Workbench owns only user-directed project activity written
through `log_append` or `POST /api/project-log/entry`, including manual
`type: chat` excerpts.

An automatic project-chat projection requires a frozen authenticated instance
and an explicit binding containing project, instance, owner, Agent, Session,
and accepted Run identities. Session and Run ownership must agree with that
binding. Visible conversation Messages are deduplicated only by canonical
Message identity; equal text under different Message IDs remains distinct.

Without that proof, legacy Minato and JSON chat entry points still send chat but
do not automatically archive it to a guessed recent project. Transcript GET and
poll routes have no project-log write side effect. An outbound intent is not
recorded as accepted chat before admission succeeds.

## Persistence boundary

`project_log.js` remains authoritative for manual notes, decisions, actions,
milestones, and manual chat excerpts. New manual entries carry
`origin: manual_activity`. Historical rows without an origin remain readable as
`origin: unknown`; loading them never rewrites or deletes their files.

`project_chat_projection.js` is a pure read model. It does not write files or
call the manual activity writer. A future consumer may expose its output only
after it has obtained the required trusted binding and canonical records.

## Validation and adoption FYI

The focused server regression sends through the former legacy capture path,
then polls the same transcript twenty times and verifies that every manual
project file remains byte-for-byte unchanged. Separate projection checks cover
instance, owner, Session and Run fencing, hidden/non-conversation filtering,
same-ID deduplication, equal-text/different-ID preservation, and conflicting
source rejection. Manual note and chat entries are reloaded from disk with their
provenance intact.

This decision is implemented on the isolated repair branch. Runtime adoption,
main integration, and user-facing live acceptance are separate release facts.
