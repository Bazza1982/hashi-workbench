# In-run question visibility

Owner: Frontend Connector, frontend application layer. PAO remains the single
question and answer state owner. User approved HASHI3/Workbench implementation
and HASHI4 source deployment; HASHI4 reboot and real Telegram clicks stay manual.

Question cards share the transcript scroll area. A pending question replaces
the typing indicator while the agent waits. No option is preselected. Explicit
confirmation submits a choice or free text. System actions keep their assigned
IDs. Unknown outcomes retry the same payload and idempotency key.

Answers in the session projection (answered or consumed) collapse into a
read-only summary. Expand it to read the question and answer. Cards use the
original run or request and creation time for placement, and stay outside
chat message storage, quoting and read acknowledgements. History is limited
to questions returned by the service and turns in the loaded transcript.
The permission prompt keeps its own approval area.

The companion HASHI change connects native Codex question RPCs and Telegram
buttons to the same PAO contract used by HERV3. Workbench submits an answer to
the original Run; it never sends the answer as another task.

Validation: four actual React card/Express proxy checks pass, covering scope,
no default answer, frozen idempotent retry, malformed input and lost response.
Production build passes. Other call, media and history changes in the paired
release are preserved. Live adoption is recorded separately from this commit.

## Full-panel rendering repair

The transcript and question dock were keyed with the same Session scope as
direct siblings. On scope adoption and subsequent live updates, React retained
orphaned transcript elements. The observed deployed page accumulated over 2,300
transcripts, collapsed their height to zero and pushed the composer off-screen.
Prefix each sibling key by its purpose while retaining the existing scope fence.

The new full AgentPanel regression fails before the repair (four transcripts
instead of one) and passes afterwards, including Session changes, repeated live
updates, no implicit answer, and submission to the selected Session. All five
focused panel/card/proxy tests and the production build pass.

Real full-application testing then exposed a separate layout failure: the dock
could shrink against a long transcript and became a narrow strip. The dock
now retains its bounded height; its own overflow remains scrollable.

Live HASHI3 validation used the complete production Workbench application,
the normal Remote HMAC proxy, and local-only Codex/HERV3 test Agents. Both real
models raised numeric questions. Browser clicks selected 2 and submitted it;
the answer API returned 200, the question became consumed and the original Run
completed with UI-QUESTION-ACK: 2. Screenshots cover visible options and completed
replies; repeated polls retain one transcript and a visible composer. No browser
page errors or question-request failures were recorded.

The earlier isolated card acceptance did not cover these full-panel failures.
HASHI4 uses the corrected Workbench assets; no HASHI runtime reboot is needed.

## Mobile question layout follow-up

Owner remains Frontend Connector, external frontend presentation layer; no PAO
state or HASHI Core change. The user's phone screenshot showed that desktop
acceptance and a consumed answer do not establish phone visibility.

Compact chat uses a grid, but the question dock had no assigned row/column.
It was auto-placed in the 48 px composer-button column, leaving the card only
26 px wide. Give the dock its own full-width row above notices and the composer.
On short windows, bound the transcript's flex basis instead of its content
height, so the dock can scroll without pushing the composer below the screen.

Focused red/green: the complete built application in a 393 x 852 browser first
failed at dock width 48/card width 26. The corrected layout passed in Chromium
phone and desktop, and WebKit phone, 320 x 568 phone and 852 x 393 landscape.
Each case checks geometry, horizontal overflow, no default/submitted answer
while polling, visible composer, scrolling to the submit button, selection and
one answer submission. Screenshots were visually inspected. The existing two
React card/full-panel checks also pass.

A separate real HASHI3 Codex native-question Run passed through normal Remote
HMAC in a 393 x 852 WebKit browser. Browser clicks selected 2 and submitted;
the answer returned 200, PAO consumed it, and the same Run completed with
UI-QUESTION-ACK: 2. The local-only QA Agent has no Telegram credentials.
Private evidence is retained in the instance's ignored mobile repair directory.

Adoption: source commit 1d7bdc9 was built from the Workbench checkout and
published to the actual service with assets first and the HTML entry last.
The two changed CSS sources were the only frontend source differences between
the release and the checkout. Existing hashed assets remain for open tabs.
Authenticated Chrome at the public entry served the new JS/CSS, completed the
update reload and displayed HASHI4/zelda with one transcript. Public ingress
asset adoption, mobile WebKit screenshots and the real Run receipt are distinct
evidence; this does not claim a click on the user's physical phone. That open
phone page must reload to adopt the assets. No HASHI runtime was restarted.

## iPad viewport and rotation follow-up

Owner: Frontend Connector, external frontend presentation layer. The ongoing
UI repair request explicitly includes iPad sizing. No HASHI Core or answer
ownership changes; HASHI4 runtime reboot is outside this operation.

Coverage now includes 15 WebKit tablet viewport cases: mini, standard, 11-inch
and 13-inch portrait/landscape, narrow/half split views, both sides of the
760/1100 responsive boundaries, and a reduced-height window. A sixteenth case
selects 2, types an answer, traverses eight sizes, then submits once. It asserts
that both values survive rotation and split view without an automatic answer.

Focused red: that rotation case preserved the values but failed on WebKit's
"ResizeObserver loop completed with undelivered notifications." The composer
observer synchronously wrote height while delivering a width notification.
Schedule those writes in the next animation frame, coalesce repeated resize
notifications, and cancel pending work on cleanup.

Green: all 21 full-application cases pass, including the existing five phone/
desktop cases and all 16 tablet cases. The rotation submits the selected
option and typed answer exactly once, with no page errors. Selected-state
screenshots for all tablet cases were visually reviewed, including scrolling
to submission in short windows. These are WebKit viewport/touch simulations,
not a claim of physical iPad or iPadOS keyboard testing.

Source commit 9ef446d was built from this checkout and published to the actual
service, with assets first and the HTML entry last. The composer hook was the
only frontend source difference from the serving release. Existing hashed
assets remain available; no HASHI runtime restart was performed.

A real HASHI3 Codex native-question Run passed through normal Remote HMAC in
an 834 x 1194 WebKit browser: choice 2 submitted with HTTP 200, PAO consumed
the answer, and the same Run completed with UI-QUESTION-ACK: 2. The final reply
was matched by its exact message identity and visually reviewed after the
question disappeared. Page errors and failed question requests were empty.
This isolated QA Agent has no Telegram credentials.

Authenticated Chrome at the public entry loaded the new bundle and activated
the service worker for 9ef446d. After reload and selection of HASHI4/zelda, DOM
inspection showed one transcript and a composer within the viewport. The
extension's final public-page screenshot timed out; the tablet visual evidence
is the separately reviewed WebKit screenshots, not that failed capture.
Existing device pages must reload to adopt this frontend-only update.
