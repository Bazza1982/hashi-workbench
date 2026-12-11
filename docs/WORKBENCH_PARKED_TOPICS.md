# Parked topic deletion: Workbench contract

The Workbench deletion control is available only when the connected HASHI overview supplies a 64-character lowercase hexadecimal `deletion_revision` for the displayed topic. Without that revision, Workbench continues to show the existing restore action and offers no deletion control. There is no fallback to the unguarded `/park delete` command.

After the user confirms the specific topic, Workbench posts `expected_revision` and `authorization: explicit_user_authorization` to `/api/agents/{agent}/parked-topics/{slot}/delete-if-unchanged` on the selected, scope-fenced HASHI connection. A `409 snapshot_changed` means the item was retained; an uncertain outcome is not retried automatically.

The required HASHI counterpart must compare the exact parked-record identity and revision atomically with deletion. Slot numbers can be reused, so a slot alone is insufficient. A successful operation removes only the parked record and does not delete the conversation. An overview revision may be exposed only when that guarded operation is actually supported.

Workbench and the HASHI3 development checkout implement this interface with offline checks. Live Worker adoption, production integration and user acceptance remain unverified.
