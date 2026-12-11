# Workbench V2 nine-issue repair plan — 2026-09-14

Scope is the Workbench presentation and connector layers only. No HASHI Core,
Agent, instance, Remote sidecar, or scheduler restart is part of this work.

## Confirmed issues and repair

1. **Idle Agents shown as working.** Treat transcript `superseded` requests as
   terminal/cancelled and stop polling their non-terminal activity records.
2. **HASHI status stays on Loading.** A loaded overview with a missing section
   is unavailable, not still loading; bind overview reloads to both Agent and
   selected connection.
3. **Known workzone shown as unavailable.** Select the highest revision from
   the overview and current Agent registry `workzone_state` supplied by HASHI,
   then fall back to the legacy overview path when neither source is revisioned.
4. **Effort choices overflow the Windows header.** Replace the six-button strip
   with one labelled native select, preserving every model-provided value and
   locale.
5. **Conversation preview and visible body appear out of sync.** Keep the
   selected/working conversation on the fast transcript lane, reduce poll
   contention, and make reselecting a conversation return its existing view to
   the live edge.
6. **Current commentary is missing from Workbench.** Prioritize the current
   request's activity, bound historical replay, and retry brief activity
   failures quickly without permanently marking projection unavailable.
7. **Frequent “update failed” notices.** Retain the last good transcript and
   expose stale-history status only after three consecutive poll failures.
8. **Frequent read-state cache warnings.** Coalesce synchronization to one
   attempt per second, retry after five seconds, and warn only after three
   consecutive failures.
9. **Oversized Windows share icon.** Keep the accessible 40 px hit target while
   sizing its visible glyph with the defined 16 px small-icon token.

## Delivery order and acceptance

1. Correct terminal/request identity and overview/workzone binding.
2. Bound and schedule transcript/activity/read-state synchronization.
3. Apply the effort and share-control presentation fixes.
4. Run targeted unit contracts, the full UI policy suite, production build, and
   browser checks at desktop and narrow widths.
5. Commit and adopt the same commit in the Windows Workbench service. Verify its
   source commit, process/readiness, selected-Agent switching, warning state,
   commentary rendering, and final control dimensions before handoff.

Acceptance requires separate evidence for source implementation, automated
tests, committed revision, running-service adoption, and browser presentation.
