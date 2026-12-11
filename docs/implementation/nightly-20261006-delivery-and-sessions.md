# Nightly repair: delivery, lifecycle and Session views

User scope: build and test in HASHI3 and an isolated Workbench checkout/profile.
Production adoption is a separate operation. Existing Workbench experience
changes were preserved in this checkout, without editing the original checkout.

Frontend Connector owns views, theme-aware lifecycle presentation, upload
transport and native installation diagnostics. PAO owns Sessions, admission,
execution, authenticated instance proof and reboot receipts. No Core change.

## Resulting behavior

- Discover owner-scoped reboot receipts irrespective of initiating frontend.
  Read durable start notices from shared PAO projection before route cutover.
  The global banner may show the persisted notice while another chat is selected.
  ACK its exact message ID only after visible paint. Theme tokens supply readable
  text and a restrained signal border/tint. Confirmed success with restored
  connectivity closes after four elapsed seconds; failed/unknown results remain.
- Browser Session selection reads a Session-specific snapshot without `/use` or
  changing PAO primary. Cache views by connection, endpoint, authorization,
  authenticated instance, Agent, Session and context generation. Poll active
  background views, retain delayed admission in its original view, observe their
  unread replies and acknowledge only the visible conversation. Commands carry
  the selected Session/generation to Worker validation. Optimistic retry retains
  its original send identity. Bound idle view caches and instance namespaces.
  Simple validates the selected Session receipt, rather than requiring it to
  become primary. Durable unread scopes also include authenticated instance
  and authorization identity, so reusing an endpoint cannot reuse another account's marks.
- Capture one authenticated route for the complete attachment transaction.
  Use byte upload for unknown/remote filesystem identity. Native local paths
  require matching physical-host proof and explicit path-reference capability.
  Validate route before each stage and instance proof immediately before Run
  admission. Never retarget a partial delivery after connection changes.
  Clean a known failed batch only through the advertised atomic unbound discard
  endpoint on that original route. Verify its instance and credentials even
  after selection changes; unknown acceptance keeps the assets and original
  send identity. Validate canonical Run/Session/request/message receipt fields
  before displaying accepted delivery. Bounded retention covers deferred cleanup.
- Windows desktop installation settings persist independently of the active
  chat. Bind only registered, authenticated targets matching physical host and
  actual interactive Windows session. Multiple routes to the same desktop are
  transports, not separate computers. Respect stored opt-out. Keep capture and
  control leases out of installation discovery; retry typed transient read
  failures finitely and preserve manual retry. Native Simple components use
  the matching preload/runtime, with specific missing-component diagnostics.

## Validation and adoption

Focused HTTP/HMAC upload, route change, local proof, opt-out, Session switching,
delayed admission, exact command scope, background unread and visible lifecycle
ACK/timeout checks pass. Renderer tests are separate from live UI observations.
Build and real Electron/browser acceptance, HASHI3 adoption, actual provider
overlap, desktop input and performance measurements are tracked in the desktop
nightly inbox and HASHI3 repair record. Mobile hardware and human hearing remain
distinct acceptance, never inferred from an automated check.

The selected chat renders PAO's real queue reason (previous turn, Agent,
instance or model capacity), with existing theme styles and four locales.
Native Simple selectors/settings/components passed actual Electron checks.
Atomic HMAC upload/route-change/cleanup tests pass; losing pre-admission cleanup
makes the focused mutation fail. Live file intake follows HASHI3 adoption.

Actual Electron acceptance found that the global banner inherited the main
application theme outside Simple's independently selected theme. Simple now
hosts the same lifecycle component inside its own qualified theme/token scope;
other layouts retain the global host. Primary text and panel surface follow
that scope, with a subtle brand-colored running signal. The first live H3 max
showed a durable start before cutover and success closed after 3.9 elapsed
seconds. Byte downloads and the completed Run proved two ordered text files,
including a Chinese filename, generated one user turn. Theme screenshots and
further live acceptance are recorded separately.

Real theme screenshots exposed a second presentation gap: a canonical notice
inside the global banner could satisfy the message ACK even when the chat had
not painted it. The source Agent's open panel now pins the stored PAO notice
above the transcript, retaining its message and origin Session identity. This
is an Agent-wide announcement view, not another history entry or a forced
Session switch. Presentation ACK requires that pinned notice when the source
chat is visible; other views acknowledge the authentic global announcement
without claiming an unopened chat was viewed. Hidden retained panels cannot
shadow the visible notice. A focused red/green test proves the banner alone
does not acknowledge an open source chat.

Final actual Simple acceptance also caught its menu's absolute top offset under
the new banner. The menu now belongs to the stage below that banner, so it remains
clickable during reboot. Ordinary 12-theme and Simple three-theme captures passed
readable text contrast; confirmed success auto-dismissed after about four elapsed
seconds. The final stored chat notice was visible 1.129 s after submission.

Native same-model/HERV3/API execution overlaps and actual Simple queue/cancel/FIFO
acceptance passed on HASHI3. Ordered byte attachment delivery passed in one Run.
The Node 22 hardened package started its bundled UI/API and native browser against
real HASHI3 in three launches across two candidate directories. Installation
desktop binding and settings survived relocation and return; app.asar assets
loaded, settings had no unrelated error, and normal quit completed each time.
These candidate proofs do not mean the existing production launcher was changed.
Three physical monitor captures passed. Native desktop input did not pass and
is retained as an explicit Windows diagnostic issue in the nightly inbox.

Further native review found that browser handoff still resolved primary rather
than the selected Session. Its context projection now includes generation; native
resolution and POST admission verify the selected canonical Session and Agent
ownership without rebinding primary. Changed generation changes the native fence.
The old primary-only behavior and missing generation fence failed focused checks;
16 route/native policy/worker checks then passed. Real native handoff adoption is
recorded after the complete reboot timing experiment, avoiding extra provider
work during those measurements.

Full startup observation separated a successful cutover from complete ingress
recovery: the former appeared about 27 seconds earlier. Reboot polling now derives
connection restoration from uncached authenticated health on the frozen connection.
Max requires health.ready; a reachable operation receipt alone cannot show success
or start its four-second dismissal. Cutover success remains authoritative and
unchanged; the interface says connections are recovering until they are ready.
Unknown/failure observations remain visible. The shared check covers command and
externally initiated discovery, without changing connections or retrying reboot.

The consolidated `debug-call` audit found a separate cross-connection lifecycle
gap. The backend intentionally retains recent terminal receipts, but the client
treated the first receipt found after a connection switch as a new restart and
could restore a manually or automatically dismissed result on a later poll. The
first terminal receipt on a newly active connection now establishes its baseline.
Running work is still recovered, new terminal work is still presented, and a
dismissed operation remains dismissed. The four-second success deadline uses
elapsed time so renderer visibility changes cannot leave a stale banner behind.
The mounted connection-transition check covers switch, reconcile, dismiss,
re-poll, and a later genuinely new operation.

Native mixed-file acceptance found three separate defects after byte delivery:
the inline-image API continuation lost original user/call history (repaired in
HASHI3 Functions), bare multipart filename parameters defaulted to Latin-1, and
a canonical user poll arriving after the final answer appended that question
below its reply. Chat and synchronized-draft parsers now use Multer's existing
UTF-8 parameter option, while explicit RFC 5987 charsets and configured limits
remain authoritative. Canonical live deltas use the existing chronology/ordinal
ordering before retention; unsequenced live streams retain their current order.

Red evidence reproduces the Chinese-name corruption through real multipart HTTP
and the late question through the actual transcript merger. The obsolete source
regex checks for Agent-only controller keys were retired: Session-specific keys
are required, and literal source matches cannot verify routing or recovery.
Mounted controller tests continue to verify canonical history, selected-Session
admission, late responses and real connection rollback. Focused results and native
candidate adoption remain separately recorded.

Sustained native observation exposed a second ordering defect after the first
canonical delta. A compatibility JSONL echo reused the Run's user message ID,
but its timestamp was written at completion, after the canonical final; replacing
the canonical question with that echo also removed its managed attachments.
The existing canonical-final guard now covers canonical Run questions as well.
Compatibility can supply a missing message but cannot overwrite the admitted
question's time, attachments or identity. A regression uses the real poll's
completion-time echo over three refreshes; it fails with assistant-before-user
on the earlier implementation. The retained native red evidence has 60 failed
post-completion observations despite an earlier single-frame order assertion.
Reload-only observations passed and are not substituted for this live boundary.
