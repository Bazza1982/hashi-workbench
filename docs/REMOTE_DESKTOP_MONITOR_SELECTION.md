# Remote Desktop screen selection

The first view chooses one primary display; an explicit stored multi-selection is retained. Preferences and user-entered aliases are keyed by the current installation/connection scope, actual physical target/session identity and display ID, excluding Worker generation and primary-list position. Single-display setups hide cycling controls. The picker supports one-click selection of any display, a physical arrangement map, previous/next controls that wrap, and the existing multi-display checkbox selection. The toolbar identifies the single display being viewed or explicitly states how many displays are selected, with the total shown separately. Touch devices use a native modal bottom sheet. The fullscreen controls remain open while the chooser or a switch is pending. The picker opens toward available space near screen edges. Picker arrows and Enter work locally; Escape closes the chooser before leaving page fullscreen. A browser may consume Escape to leave native fullscreen without delivering keydown; that native exit also closes the chooser and releases remote input, without reopening fullscreen. Local controls never forward their typed key codes. The shared desktop surface tracks only keys it pressed, and resets held remote input when focus leaves; this also protects other local controls while preserving balanced remote-key release.

Switches serialize, coalesce waiting intentions and use increasing sequences on Workers that advertise support. A request is shown as pending until a matching target picture arrives; older confirmations/frames cannot replace the final target. Lost acknowledgements read the actual view without replaying a mutation or guessing a rollback. Hot-plug updates the physical map, invalidates removed choices and explains the change.

Independent thumbnails use the Workbench desktop session and its optional
`previews` operation. The active Chat backend does not select the desktop. They do not cycle the main view, change its input frame, take control or create model work. A request covers at most four displays and the Worker admits one batch per two seconds; each picture is at most 320×180 and 40 KiB. The front end requests at least 2.2 seconds after the prior response, never overlaps its own reads, and retains only bounded, short-lived memory data. Larger layouts are read in batches. Closed, inactive, hidden, reconnected and changed-layout pickers clear and abort their old pictures. Permission rejections stop retries. Legacy Workers still allow direct screen selection with a clear preview-unavailable message. Thumbnail labels report elapsed time since receipt and never claim to be live; read-only preview errors cannot imply that remote input executed.

The proxy strips unexpected returned fields and validates display membership, revision, dimensions, lifetime and JPEG bytes; connection fencing and private request logging remain unchanged. Preview failure does not replace the main view's state. Native dialog Escape/focus behaviour keeps mobile background controls inaccessible while the sheet is open.

Automated qualification uses four synthetic displays with negative coordinates, a monitor above the main display and a portrait monitor. It covers direct selection without intermediate views, physical positions, wraparound, multi-selection, small-screen layout, bounded reads, close/late-response races, inactivity/visibility, connection replacement and permissions, alongside existing fullscreen/input/streaming regressions. Physical Windows and phone acceptance is recorded separately; no real desktop is captured by these tests.


A locked/secure status label does not disable main pictures or independent
previews when the native adapter can return them. Native capture/transport
errors remain visible and cannot be reported as successful connection/frame
delivery. Screen/input ownership and permission checks are unchanged. The
label-only frontend refusal and native admission regression are qualified
separately from physical Windows screen acceptance.

The local Worker declares the capture modes in its open response. Turbo Tiles
can use HTTP polling as well as the stream. For an HTTP viewer that declares
patch support, the full JPEG keyframe establishes the canvas for subsequent
tiles. A delta for a different view triggers a fresh keyframe. The local
Worker advertises the modes it can actually encode.

GPU Video is available when the local Worker's H.264 hardware probe succeeds
and the browser supports AVC. The Worker encodes independent Annex B
keyframes with the first usable NVIDIA, AMD or Intel encoder. The browser
draws decoded frames directly. A missing encoder or decoder falls back to
Turbo Tiles. The Windows build packages the pinned PyAV wheel and the
upstream notices carried in it. Picture presets and Auto apply to both
transports without opening a new desktop session. Auto follows the viewport
and device pixel ratio within the local 3840x2160 capture ceiling.

The hardware browser acceptance uses the packaged interpreter and isolated
synthetic capture so it can exercise the hardware encoder without capturing
a user's desktop. Set the test process's WB_GPU_TEST_PYTHON to that interpreter
and run the remoteDesktopEngine browser suite. Physical monitor acceptance
requires the target installation and its actual displays.
