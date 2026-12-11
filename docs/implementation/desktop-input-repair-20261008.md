# Production desktop input repair, 2026-10-08

Owner: Frontend Connector. Layer: desktop presentation/client and retained
conversation projections. User authority retains urgent production repair and
the unlocked-screen steer; prior work and unrelated experience fixes are kept.

Browser HTTP/1 timing reproduced the click failure: a hidden conversation poll
held connections long enough for an input frame to expire before dispatch.
Desktop presentation now pauses conversation runtime/transcript/activity/feed
polling, retaining local projection state and rehydrating through the normal
owner immediately on return. No auth, route, freshness or manual/Agent lease
check was weakened. The actual Controller scenario failed on the pre-fix source
and passed with retained answers and resumed hydration.

Successful pictures previously erased failed acquisition explanations. A focused
busy-control scenario failed before the fix and now retains the error through
new frames, without automatic reacquisition. Explicit successful acquisition
clears it. Input/heartbeat failures use the same retained control-failure state.

The final served UI is rebuilt from this production checkout; its entry is
recorded in the ignored deployment manifest. Older assets remain for existing
tabs and the index is replaced after assets. The Workbench backend process/run
is unchanged. Desktop remains independently bound to HASHI3 and chat HASHI4.
The HASHI3 selected Worker adopted an optional session-bound local SYSTEM desktop
host and selected-monitor coordinate fencing; its owning decision is
`docs/repairs/DESKTOP_INPUT_REPAIR_20261008.md` in that checkout. No HASHI Core or
HASHI4 runtime was restarted or edited.

The actual served production UI delivered independently observed native Windows
left/right clicks, dragging, scrolling, keyboard shortcuts and Unicode textbox
input. Native Chromium touch emulation also delivered pointer/button/Unicode/
two-finger scroll effects and kept control in fullscreen/landscape and reconnect.
Both observed continuous 60-second control/frame intervals. WebKit browser
coverage passed all ten fullscreen, temporary-gap, swipe and layout cases.

The signed-in public Workbench separately loaded the final served entry, acquired
control, used its visible Tab/text controls, and delivered the exact public-test
sentinel to the Windows observer. Six ten-second samples retained control and
fresh decoded images without desktop errors. This public input evidence includes
the browser receipt and independent native effects, not merely HTTP success.

The Agent browser bridge owns the same OS input lock during its own operation.
A manual acquisition from inside that operation is correctly busy; an Agent
browser operation is similarly refused during manual control. The public test
waited for the browser bridge operation to finish before the visible UI acquired
control. This preserves mutual exclusion rather than bypassing it.

Private receipts/backups are in ignored `state/desktop-lock-repair-20261008/`.
Pre-fix queue/stale-frame evidence and failed driver receipts remain distinct.
Synthetic pointer IDs cannot reproduce real pointer capture; native fullscreen
window resizing and end-of-text assumptions were driver errors, not claimed
product regressions. Final native-touch and Unicode effects supersede those
failed observations without deleting them.

Physical-phone acceptance and complete Windows login with actual credentials
remain open. Earlier lock click/masked-character observations certify individual
secure input only; this steer did not relock the user's unlocked screen. Keep
the related nightly item open for those boundaries; the independent HASHI4
transport and Phone/Call items remain separate. Roll back only this follow-up's
files/assets, preserving unrelated checkout changes and user state.
