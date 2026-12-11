# Workbench unread regression repair — 2026-10-09

Owner: Frontend Connector/client presentation and Workbench-owned read metadata;
engineering placement: replaceable Functions/client layer. HASHI canonical
Sessions, message delivery, Core, and backend state writers are unchanged.

Approval: the user authorized immediate repair, publication, and Workbench
reload on 2026-10-09. Implementation and deployment evidence are separate.

## Decision and FYI

- One conversation poll key owns initialization, continuation, history paging,
  explicit refresh and backoff. A missing scoped cursor requires a fresh
  snapshot rather than a delta request from zero. A verified generation change
  saves the new cursor under its actual conversation key.
- An empty legacy unread account can upgrade only when the service observes
  the current authenticated instance/authorization, the connection, Agent,
  Session and generation match, and a source message version overlaps. A
  durable binding prevents another account from adopting that legacy scope.
- The original accepted baseline and explicit read versions survive the
  upgrade. Genuine offline replies, newer revisions, and changed compatibility
  versions retain unread status. A repeated migration is idempotent. Migration
  stores metadata only, using the existing atomic Workbench persistence owner.
- Transcript byte offsets and canonical source ordinals are positions rather
  than content revisions. They cannot order versions across compatibility
  projections. Identical recorded read content receives its read credit in
  the upgraded ledger; changed content remains unread even when its source
  ordinal is smaller. Missing true revisions use content-version markers.
- Earlier fetched history is excluded only when its source lane and ordinal
  precede a persisted boundary of the original accepted snapshot. A generic
  historical flag or a later page snapshot never suppresses offline arrivals.
  Legacy ledgers without a proven boundary remain conservative.
- Phone/desktop use the same service metadata. Existing foreground recovery,
  background pause, stable-reference reuse and power-mode backoff are retained.

## Validation

Before implementation, actual Controller tests failed in normal and power
mode: the first poll used offset 0 without the snapshot's cursor. The legacy
adoption test failed because a previously read revision remained unread. The
earlier-history test failed because a proven older page increased unread.

After implementation, these scenarios pass, including new replies, read
high-water, replay, offline arrivals, persisted boundaries, account separation,
and restart. The deleted-Agent source-string assertion was retired; the actual
Controller now verifies observable selection and conversation cleanup.

Deployment receipts, before/after metadata statistics, exact test results and
desktop reload evidence are kept in the private delivery artifact directory.
Real phone presentation after refresh remains a user-visible acceptance check;
offline simulation is not a phone battery or thermal measurement.

## Delivery status

Published the built entry and all dependent static files on 2026-10-09 AEDT,
retaining previous hashed assets. The active Workbench service was reloaded;
HASHI backend services were not restarted. The desktop window was reopened
with its existing profile and verified by renderer-ready, loaded-origin and
visible-window evidence. Served entry and JavaScript matched the candidate.

The final UI policy suite passed all 720 tests (plus 18 pretest checks), the
focused server/controller/policy checks passed, and the production build
passed. Protected Core checks passed before and after the change. Existing
call-repair edits were preserved and their 37 focused checks passed.

Applied the authenticated legacy metadata adoption through the existing
Workbench sync endpoint after backing up metadata. It corrected 1,543
previously miscounted entries while retaining unconfirmed unread versions.
Post-reload verification found zero unchanged restored entries reopened as
unread. The observed Lin Yueru and Yuhuan counts remained zero after reload.

The public route redirects an unauthenticated probe to Cloudflare Access.
That probe cannot validate the authenticated phone page or reload a phone
tab; local served-resource and desktop-load verification are complete.
