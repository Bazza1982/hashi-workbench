# Workbench grouping local review — 2026-09-19

## Scope

- Functional owner: Frontend Connector.
- Engineering layer: Workbench presentation and local roster-layout persistence.
- Review branch: `local-roster-review`, based on `origin/feature-roster-grouping-draft` at `6e5513d`.
- The running Workbench checkout, HASHI instances, user conversations, drafts, and `main` were not changed.

## Review fixes

- Kept one shared roster controller for Chat and Agent Registry while moving the integration wiring out of `App.jsx` to preserve the UI architecture boundary.
- Added a repeatable browser acceptance test using the real React UI and CSS with synthetic local API fixtures only.
- Pinned byte-compared Template Binding JSON files to LF so the complete server suite is stable in a fresh Windows worktree.

## Validation results

- `npm run test:roster`: 40 passed.
- `npm run test:ui-policy`: 498 passed.
- `npm run test:e2e:roster`: passed.
- `npm run build`: passed with the repository's existing bundle-size and mixed-import warnings.
- `npm run test:server`: 500 passed, 5 failed. The five failures are the existing workflow-runner timeout cases reproduced outside this feature; all roster routes, persistence, concurrency, privacy, and contract tests passed.

The browser acceptance covers:

- edit group → save → immediate grouped Chat display;
- two independent windows making stale concurrent edits, with the second write rejected and reload offered;
- phone-sized touch scrolling and group collapse, with no horizontal overflow;
- current-member group-label search, historical-result opening, and return to the current conversation;
- retention of the existing transcript and unsent draft across roster editing, layout changes, and search navigation;
- no runtime, agent, or conversation mutation calls from roster actions.

## Still requiring product acceptance

- A real iPhone/Safari pass and packaged Electron pass were not available in this local review.
- No live HASHI connection was used, intentionally, so this review did not alter real user state.
- The five baseline workflow-runner timeouts remain a separate repository issue and are not caused by grouping.
