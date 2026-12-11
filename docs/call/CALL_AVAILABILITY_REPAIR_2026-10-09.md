# HASHI3 Call availability repair — 2026-10-09

Approval: the current user requests an urgent HASHI3 `/call` repair for personal
testing. Frontend Connector owns this external frontend change. HASHI3 source,
Core, Remote and Function processes are unchanged. Original development source
and existing user applications are preserved.

## Defect and behavior

The daily frontend opted Call in for HASHI3, but availability followed its
process-wide active connection. A HASHI3 page could therefore get `enabled:false`
when another device selected another instance. The proxy also rejected explicit
HASHI3 route/context/start operations against that unrelated active selection.
Before repair, the real daily service returned false for an explicit HASHI3
availability request and `call_connection_changed` for its valid context.

Availability now reads the page's explicit registered connection. Initial Call
operations use that same connection, consistent with the already pinned media
operations. The opt-in list, enabled connection, same-origin guard, Remote HMAC,
server-generated connection key, and HASHI-owned owner/Agent/Session validation
remain enforced. Unknown/disabled connections fail closed; stale start keys are
rejected before any upstream request. Clients omitting the query retain the
active-connection availability projection.

## Verification and adoption

The strengthened real-hook test failed before repair with `false !== true`;
the proxy test failed with HTTP 409 instead of 200 when the process-wide
selection differed. Both pass with the repair, including route/context/start
targeting and stale-key rejection.

Focused command, using the installed Node 22 runtime:

```text
node --test src/features/call/call.test.js src/features/call/callReact.test.js src/features/call/callLauncher.test.js src/features/call/callMedia.test.js
```

Result: 52 passed, 0 failed, 0 skipped, 0 cancelled, no selection filter.
Vite production build and syntax/whitespace checks pass. New immutable assets
are copied before the HTML entry; previous assets remain available to open tabs.
Only the identified frontend server was replaced through HASHI managed process
control and its existing supervisor. No browser/Electron application was closed.

Actual daily-service HTTP checks now return enabled for HASHI3, disabled for
the unconfigured connection, and a valid HASHI3 context with the process-wide
selection elsewhere. The real daily-page Call button, native browser capture,
real-provider STT, HASHI3 Agent response, WebAudio playback and confirmed hangup
pass using a file microphone. The actual connection selection is made through
the normal server endpoint and restored afterward; no switch is simulated.
The original 5179 page also passes the same complete voice path.

Private receipts are in the paired HASHI3 `.tmp/call-repair-20261009` directory.
The daily canary retains a late diagnostic-collector page-close exception;
it occurs during cleanup after the required product observations and is not
relabelled as a product failure or silently removed. Physical microphone,
camera, hearing and conversational quality remain user acceptance. No HASHI4
code, Core or Agent lifecycle was changed or validated.

## Phone service status and failure explanations — 2026-11-09

This follow-up concerns the Phone Frontend Connector and consumes PAO's selected
Phone availability projection. Configuration alone appears as Unverified;
expired/invalid credentials, absent credentials, access denial, quota and provider
failure keep their distinct user-facing explanations. The entry shows an
accessible service-state control; its full localized reason opens without
starting capture. Failed call presentations remain until dismissed.

The native availability popover uses the browser top layer so header clipping
does not hide the reason. The four maintained locales retain complete labels
and frozen languages retain English fallback. A context read failure becomes
an explicit unavailable/read-failed state rather than an endless loading icon.
A rejected setup immediately updates the current configuration's availability;
late failures cannot rewrite a different configuration revision.

Known unavailable reasons are preserved in Presence desktop receipts before
media admission. Backend admission, exact target/epoch fences, microphone and
audio owners, duplicate/unknown protections and explicit retry remain in place.
A provisional setup that never acquired a durable call binding does not display
a connected-duration voice-cost estimate.

Real-hook regressions exercise missing/expired credentials, rejected starts,
context-read failure and subsequent recovery; real browser checks render the
cause, disabled dial and touch-accessible explanation. Broker tests preserve the
typed reason without calling either media owner. These are source/component
checks, not a claim that the running frontend or physical Phone passed.
