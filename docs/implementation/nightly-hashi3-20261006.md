# HASHI3 nightly frontend repairs

User authorization on 2026-10-06 covers Workbench editing/reloading and HASHI3
testing/adoption. Frontend Connector owns these independent frontend changes;
PAO remains the only owner of questions, Runs, models and Agent state.

History pages merge by actual time between authoritative source lanes. Retained
rows remain reachable when server pagination completes; expansion preserves the
reading anchor. Late page responses are fenced by connection, Session/context and
request lifetime. Changing the Session remounts its transcript view.

Selections and panel ordering no longer silently discard Agents after nine.
Avatars use an authenticated Remote instance ID, retain endpoint write fences,
carry only the verified current route's legacy state once, and preserve old data.
An unavailable identity rejects the operation instead of inventing a scope.

Pending PAO questions appear in the active Session. No option is preselected.
Answers use existing authenticated Remote proxy routes and the original question,
without creating another task. Unconfirmed submissions retain their exact answer
and idempotency key for explicit retry. The owner decides expiry/cancellation.

Voice recording readiness is read from the instance's FC audio input contract
and the exact Agent's availability before microphone permission. Native model
audio input/output is optional; PAO transcription remains accepted. An
unsupported instance gets a clear four-locale notice, disabled capture and no
ineffective resend. Typed Safe Voice and original-Run cancellation remain intact.

The live HERV3 voice canary exposed a connector defect: a staged voice message
was sent as a generic attachment, bypassing PAO transcription and failing model
audio admission. Audio now uses the documented `audio` content block with its
actual MIME type, preserving the voice semantic role, order and Run identity.
Ordinary image/document attachments retain their existing content contract.
The actual HTTP voice regression failed before this repair and passed afterward.

Completed activity headers no longer derive their engine label from the Agent's
current backend. Switching to HERV3 cannot relabel an earlier Codex result; the
renderer omits an engine claim where the request carries no engine provenance.
The actual React transcript reproduced this change before repair and now passes.

The new React regressions exercise actual controller/card/transcript owners.
Temporary defect mutations fail for unreachable history, foreign questions,
premature microphone access and address-bound avatars; product bytes are restored.
Workbench UI policy: 704 passed. Server component suite: 648 passed. Production
build passed on the approved Node 22 runtime. Source checks do not establish
ordinary-service adoption, native browser observations or physical audio.

Unrelated existing launcher/config work is preserved separately in the checkout.
The batch source and actual served asset/connection identity are checked separately
when qualifying HASHI3 live acceptance.

HERV3 public failures use the owner's persisted `hashi.public-failure` result.
Connection errors and unknown future public error codes retain visible content,
identity and recovery instructions. They are terminal errors, not successful final
answers. Refreshes retain the durable error for the same Session/context; switching
Agents never leaks it. The generic notice no longer recommends resending after an
unknown effect. The actual controller/transcript reproduced removal on refresh,
then passed refresh, read-only/view changes, Agent switches and a fresh mount.
Current complete UI policy checks: 706 passed. Backend-defined recovery decisions
are rendered, never recalculated by Workbench.

Native voice status follows the accepted Session/Run receipt while isolated STT
continues. The latest confirmation event wins over an earlier transcript-ready
event. A refresh derives pending voice from canonical conversation state and
queries only that exact authenticated connection/Agent/Session/context/Run;
it never reuploads audio or admits another Run. Confirmation is independent of
the recording button's busy state because the native Run already exists.

The actual React conversation reproduced the missing refresh card and blocked
confirmation before repair. Voice recorder, transport and real React consumers:
57 passed; UI policy: 708 passed. The corrected complete server suite passed
653 checks. The HTTP fixtures now request an available OS test port and stop
their exact owned child before deleting its files, retaining other checkout work.
Transcript/status routes exclude private body capture. The max banner describes
a hot Agent update with an open connection, separately from cold restart wording.

Real q4 restored and confirmed its original recording after the old upload response
failed to acknowledge slow transcription; it completed without another upload.
The further HERV3 prompt projection defect is repaired and qualified on HASHI3;
q4's correct final text alone is not proof that the new projection was adopted.

Final HASHI3 live adoption replaced all eleven Workers with the committed repaired
generation. All 642 Function Python/assets matched the source, manifest and actual
Worker artifact. The final owner gate passed 792 checks with one platform skip;
committed generation, configured-observer and conformance consumers passed 43.

Independent q5 submitted a fresh Greenfield 9 recording, recovered its confirmation
after refresh, and completed the same Run with the correct phrase and zero tools.
The selected-Agent min update changed only its Worker, preserving the other ten
and Core. Real HERV3 scoped file_search plus file_read returned a private canary;
the authenticated /wiki command admitted and completed its original derived Run.
Actual /move and /clone picker clicks inserted text without admitting another Run.
A QA avatar preference persisted across an owned Workbench process restart and was
restored. The current production asset is index-DpylGdrR.js on the HASHI3-only frontend.

Desktop targets/open/view/frame passed against HASHI3's registered Windows worker.
Control acquisition correctly refused an existing controller; it was not forcibly
taken. Browser's full dual-client matrix and physical Phone/microphone/listening
acceptance remain distinct from component checks. Provider account retirement and
the historical LocalSystem credential identity are not claimed recovered by an
interactive-user canary. The shared desktop and unrelated frontend services remain
outside this test's operational scope.
