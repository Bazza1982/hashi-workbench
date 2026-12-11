# L2 approval presentation

Owner: Workbench presentation. HASHI Frontend Connector Functions own request
projections and trusted HTML; PAO owns identity requirements, issued decisions,
scope, expiry, execution and cleanup. This change is a review candidate, not
production activation or a replacement for governed native isolation acceptance.

## Behavior

- Discover every page of pending requests for the exact selected connection,
  Agent, Session and generation. Each request/revision has its own compact card.
  Deferring one card leaves the other requests available for review.
- Show purpose, resource name and requested actions from the versioned server
  summary. Writing explicitly warns that existing content may be replaced.
- Open a centered dialog in Simple, a right drawer in desktop Chat, and a bottom
  sheet below 640px. Long details scroll while the action area stays reachable.
- Full paths are expandable and copyable. Internal identifiers and request
  expiry are secondary details. Never parse prose to infer decision choices.
- Use existing opaque command menus for action submission. Governed L2 opens
  the trusted HASHI page; no password form, identity store or L2 grant writer
  is added to Workbench.
- The trusted page defaults to policy-issued once approval and denial. Existing
  broader choices are under More authorization options with scope guidance.
- Escape and Decide later close the selected review. Each request/revision
  retains its own uncertain-result lock across closing and reopening. Explicit
  refresh reads status before fresh controls are displayed. After menu issue,
  another complete scoped read confirms the selected request revision.
- Expiry disables controls at the displayed deadline. Discovery failure locks
  existing controls until a complete scoped snapshot succeeds. Generic Command
  UI links honor the same blocked state as callback buttons.
- The trusted page explicitly labels a recorded denial as Denied.
- A terminal/disappearing request removes controls and shows a neutral status
  directing the reader to the conversation. Approval, execution and resource
  cleanup are distinct observations. The trusted page reads current lease
  status and removes revoke controls after consumption, expiry or revocation.
- EN/JA/zh-CN/zh-TW use the same frontend behavior; frozen locales fall back to
  English. The trusted page follows HASHI's supported runtime catalogs.

## Theme boundary

All Workbench content inherits the nearest owning mode's semantic tokens.
Simple retains its independent theme preference. Theme hints on the trusted
approval link carry only allowlisted theme/mode names; they confer no identity
or authority. No iframe or arbitrary return URL is introduced.

Generate the trusted page's token snapshot from the existing token owners:

    node scripts/export_approval_theme.mjs <HASHI-checkout>/orchestrator/permissions/approval_theme_tokens.css

The snapshot contains presentation tokens only; qualify it with both checkouts.
The trusted renderer uses hash-authorized static CSS and no script or external
asset. It keeps same-origin forms, CSRF, HttpOnly cookies and restrictive framing.

## Focused verification

Run the permission React tests, command-menu policy and permission proxy route
test, then the normal build with a supported Node version. Browser fixtures are
isolated and never contact a HASHI instance or grant real access:

    node scripts/permission_prompt_layout_smoke.mjs --out=<ignored-evidence-directory>

For actual trusted HTTP renderer previews, run the HASHI human-approval test
with HASHI_APPROVAL_PREVIEW_DIR pointing at an ignored directory, then pass its
trusted-pages.json using --trusted-pages=<file> and pending-requests.json using
--pending-requests=<file>. The latter is the actual two-request discovery
projection consumed by the frontend with its original Session binding.
These fixtures use disposable test identities. They are layout/HTTP evidence,
not production adoption or manual user acceptance.

Review follow-up red/green checks cover explicit Denied output, all discovery
pages, independent request deferral and uncertainty, expiry timers, failed reads,
request revision changes during menu issue, and blocked generic URL controls.
The six frontend regressions fail on the original PR implementation and pass
with the fixes. The denial regression follows an actual governed HTTP decision
and refresh and verifies that access and file effects stay denied.

Red/green evidence: the original popup fails the new compact-card and drawer
checks, and the original trusted page retains a revoke control after once access
is consumed. The new checks pass. The built-app test also exposed and fixed
composer overflow with simultaneous question/approval cards on narrow and
low-height screens. The broad legacy question smoke stopped at its unrelated
call-entry fixture prerequisite and is not counted as passing; the focused
combined-card test covers the changed question layout and submission boundary.

The built-app regression also checks the shared decision dock, a visible composer,
and low-height layouts in both browsers. Approval cards and Run questions share
the same mobile grid slot without overlapping each other. The focused built-app
check selects and submits a real question card alongside a pending approval in
all 16 cases. Each case now opens and defers two separate permission requests,
then verifies one saved question answer. Permission operations remain explicit.

The matrix covers all 12 Chat themes and 3 Simple themes in Chromium and WebKit,
plus phone portrait, narrow phone and landscape layouts. Simple's combined
approval/question dock is height-bounded so its composer remains reachable. It checks reachable
actions, wrapping, panel position, safe theme handoff, deferral and exact
non-duplicated action submission. Existing HTTP tests retain owner, CSRF,
origin/proxy, replay, revocation, expiry and unknown-outcome protections.
