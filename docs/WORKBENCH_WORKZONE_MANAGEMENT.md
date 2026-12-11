# Workbench Workzone management contract

Workbench presents the authoritative configured slots, including disabled and unavailable paths. The HASHI owner remains responsible for path validation, persistence and runtime activation.

For copying or importing slots across Agents on one instance, use the
[HASHI /workzone commands](https://github.com/Bazza1982/HASHI/blob/main/docs/USER_GUIDE.md#projects-and-workzones)
when the connected Agent offers them. The Workbench overview reads the revised
configuration from HASHI; it does not maintain a separate slot store.

The add, edit and remove controls appear only when the overview advertises `workzone.management_supported: true` together with a complete, valid slot snapshot and non-negative integer revision. A newer registry revision suppresses controls until the overview catches up. Slots are `main` and `1` through `9`; no displayed row index is used as an ID.

The scoped, authenticated HASHI interface is:

- `PUT /api/agents/{agent}/workzones/{slot}` with `expected_revision`, `mode` (`add` or `replace`) and `path`.
- `POST /api/agents/{agent}/workzones/{slot}/delete-if-unchanged` with `expected_revision` and `authorization: explicit_user_authorization`.

HASHI must atomically reject an occupied add target, a missing replace target, or a stale revision; it must validate the path using its own platform and existing Workzone rules. Remove detaches the Workzone only and must never delete the directory. A revision conflict is reported as `workzone_revision_conflict` or `snapshot_changed`; unknown outcomes are not blindly retried. The capability must be advertised only when both operations meet these requirements.

Workbench and the HASHI3 development checkout implement this interface with offline checks. A pending-activation notice explains that newly submitted requests use the saved revision; already admitted requests retain their snapshots. Live Worker adoption, production integration and user acceptance remain unverified.
