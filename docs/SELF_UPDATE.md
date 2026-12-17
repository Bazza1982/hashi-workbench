# Update and recover Workbench

[User guide](USER_GUIDE.md) · [Quick start](../README.md#quick-start) ·
[Changes on main](RELEASE_NOTES.md)

The updater changes the running Workbench installation. Update HASHI
separately. Use the operator's authorized maintenance window because browser
clients lose the Workbench service briefly during a successful cutover.

## Check and install an update

1. Open **Control Panel → Update & deploy** in a Workbench page for this
   installation. The API behind the panel is guarded by request provenance,
   not by an operator sign-in — see [Update state, status API and activity
   log](#update-state-status-api-and-activity-log). The updater needs a source
   checkout with an accessible GitHub remote, its configured build tools, and a
   supported supervisor for managed Windows restarts. For shallow installations,
   if the staging clone lacks the selected commit, the updater fetches that
   exact commit from the local installation before checkout. A failed transfer
   stops the update before the running version changes.
2. Configure the panel's **GitHub token** if needed. For the [public Workbench repository](https://github.com/Bazza1982/hashi-workbench), leave it blank. A private fork may use a read-only GitHub token for its configured `https://github.com` remote. Other remotes use existing Git credentials and never receive Workbench’s saved GitHub token. Token-authenticated fetches require the current repository URL and do not follow redirects. Workbench stores a saved token privately and shows a mask. The token is separate from the HASHI Shared Token.
3. Choose **Check for updates**. Read the checkout branch/commit, running
   build, target commit and latest check time. Check compares revisions
   without starting an update. **Refresh** rereads displayed state.
4. Choose **Pull latest and deploy**. One click starts the update: Workbench
   fetches the target, stages and builds it, validates the staged build,
   restarts this service at its existing address, then checks the running
   version. There is no second confirmation step. The only decision the panel
   still asks about is how to handle local changes (see below).
5. Follow the progress row under the heading. Its labels map to the stages:
   fetching latest code → preparing the update in isolation → installing
   dependencies → building → validating the new build → switching to the new
   version → verifying the new version (and restoring the previous version if
   the cutover fails). Follow details in **View log**.
6. After Workbench returns, refresh the page if needed and confirm that
   the running build matches the target. A checkout commit or an HTTP
   response alone is insufficient evidence of a completed update.

## Windows desktop runtime after an update

The updater stages the new desktop runtime payload beside the deployed
Workbench checkout. The candidate build preserves the payload in the deployment
named by the staging owner record and its active update lock. This also works
when the older updater clears its staging directory after switching versions.
The protected runtime is installed and verified against the deployed source.
A failed desktop install is reported separately from the Workbench update, and
the service can try once per deployed digest if the runtime is unavailable.

## While an update runs

- Progress stays on screen from the moment the server accepts the update. A
  dropped status read does not bring the deploy button back: the panel keeps
  the accepted state, retries the read a few times, and then says that the
  update was accepted but its progress is not readable yet. **Refresh** re-reads
  it and never starts a second update.
- **Cancel** is a request, not a fact. While it is in flight the cancel button
  is disabled, and only the server decides when the run ends. When the cancel
  request is accepted the progress row stays and says so until the server
  reports the outcome; when the request cannot be delivered the panel says the
  update may still be running. Read the terminal outcome in the activity log:
  old build kept, or rollback performed.
- An unverified rollback is reported as recovery required. Do not clear
  backup directories as a substitute for recovery.

## Local changes and blocked updates

The panel classifies local changes against the target commit before starting.
Untracked files that the target never touches are kept in place and do not
block the update. Tracked changes, or untracked files the target would
overwrite, need an explicit choice in a dialog that opens over the panel
(visible wherever the page is scrolled):

| Panel result | What to do |
|---|---|
| **Your local changes block an automatic update** | Choose **Stash changes & update (restorable)**, or cancel and handle the files yourself. Nothing is discarded unless you pick the stash option. The receipt records the entry that was created (`stash@{n}`) and its message. Before restoring, run `git stash list` and identify that entry by its message: a bare `git stash pop` restores whatever is on top of the stack, and the relative `stash@{n}` numbering shifts as soon as another stash is added, dropped or popped. Then restore that entry explicitly, for example `git stash pop "stash@{1}"`. |
| Local branch is ahead or diverged | Inspect the reported branch, target and commit IDs. Preserve the work on a feature branch and open a PR. Retry once the commits are part of the update target. |
| Working-tree status cannot be read | The update is refused rather than risk overwriting files it could not see. Correct the checkout (permissions, locked files) and choose **Check for updates** again. |
| Another Workbench uses this checkout | Use one running installation per checkout for an in-place update. |
| Legacy supervisor or wrong supervisor port | The panel asks for a one-time restart of the Workbench Windows service, and distinguishes this from an update failure. Have the operator complete that maintenance before retrying. |
| Cannot fetch or authenticate with GitHub | Check the configured remote URL and the Workbench host's connectivity. Verify read credentials if the remote is private. Check the activity log for the returned failure. |
| Running build and checkout disagree, or recovery is required | Inspect the failure and rollback record below. Use the verified Windows recovery path when it matches the incident. Repeating an update does not resolve a blocked release gate. |

Refusals are reported next to the buttons with the reason, and the same
refusal is written to the activity log.

## Update state, status API and activity log

The panel is a view over instance-owned state; the same state is available to
an operator on the Workbench host. All routes live under `/api/self-update`
and sit behind the same request-provenance guard as the rest of the operator
API. That guard only judges where a request claims to come from — it compares
`Host`, `Origin`, `Referer` and Fetch Metadata and rejects requests that do not
look loopback or same-origin. It is not authentication and it carries no
operator identity: there is no user session, role or token check in the guard,
in these routes, or between them, and a client writes its own request headers.
Anyone able to send a request the guard accepts — a process on this machine, or
any client of a reverse proxy that forwards those headers — can start or
cancel an update and save or clear the GitHub token.

Restricting that to an operator is therefore a deployment decision, not
something this API provides. Keep the Workbench port on loopback, or publish it
only behind a reverse proxy that authenticates the operator and writes the
provenance headers itself; treat update, cancel and token management as actions
of whoever holds that access. Request bodies on these paths (notably the GitHub
token) are excluded from HTTP diagnostics.

| Route | Use |
|---|---|
| `GET /status` | Everything the panel shows, read from state files plus the cached checkout snapshot. Safe to poll while an update runs: in steady state it runs no git and starts no child process. The cache is written by `/check` and `/start`, and by the startup reconciliation when the running build and the stored snapshot disagree. Only when no snapshot exists at all — first read after a fresh state directory — does that one request run git once to build it; after that, polling is file reads again. |
| `POST /check` | Fetch and compare revisions; writes the check record. |
| `POST /start` | Start an update. Body `{"mode":"auto"}` (default) or `{"mode":"stash"}`. Returns `202` once the sidecar owns the run. |
| `POST /cancel` | Record a cancellation request for the running update. It does not terminate the run by itself. |
| `GET /log` | Recent activity entries (up to 60) plus their text form. |
| `POST /token`, `DELETE /token` | Save or clear the GitHub token. The value is never returned; `/status` reports a mask only. |
| `POST /leftovers/cleanup` | Clear recognized leftover backup directories. Refused while an update runs or the release gate is not `absent`/`ready`. |

`GET /status` reports two independent identities. `commit`/`commitShort`/
`branch` and the working-tree fields (`dirty`, `trackedChanges`, `untracked`)
describe the checkout; `runtimeSourceCommit`/`runtimeSourceBranch` describe the
process that is actually serving the page. They differ legitimately while a new
build is being verified, and the panel shows both instead of hiding one.

Revision comparison fields are scoped to one checkout: `behind`, `ahead`,
`upToDate`, `targetCommit`, `checkedAt` and `localChangesCheck` are `null` when
the last check described a different commit, remote or branch. `null` means
unknown, not "up to date". The same applies when `checkoutStale` is true or
`gitStatusOk` is false after a restart: the working-tree fields are withheld
rather than presented as a fabricated clean tree. An explicit **Check for
updates** refreshes them. `running` holds the in-flight record, `lastRun` the
last terminal one, `deployed` and `rollback` the persisted release records.
`running.phase` and `lastRun.phase` use the stage identifiers `queued`,
`fetching`, `staging`, `installing`, `building`, `preflight`, `cutover`,
`verifying` and `rolling_back`, plus the terminal `done`, `failed`,
`cancelled`, `rolled_back` and `recovery_required`. Idle Workbench performs no
polling of its own.

## Daily auto-update window

An instance can let Workbench perform the update itself inside one daily
window instead of waiting for an operator click. The window is two local
wall-clock times (`HHMM`) stored in the same private self-update config as the
token (`autoEnabled`, `autoStart`, `autoEnd`); nothing about the update path
changes — the scheduler calls the same `POST /start` handler, so there is still
exactly one update entry point.

The scheduler ticks once a minute (the timer is `unref`'d, so a short-lived CLI
or test run is never kept alive by it). Reading the panel settles nothing about
the clock: it only reconciles a started attempt's finished sidecar run into the
recorded outcome, it does not start an attempt. An unchanged branch is checked again one hour after the last completed
check, while the same window is still open. Only a persisted up_to_date
result permits another check. A running claim, failed check or deployment
consumes the window even across a crash or restart. At most one automatic
deployment can start per window. A window spanning midnight retains its
start date until it closes. A zero-length window
(`1200`–`1200`, `0000`–`0000`) is refused rather than silently covering all day
or nothing.

| Route | Use |
|---|---|
| `GET /api/self-update/auto` | The window as the panel sees it: `enabled`, `start`, `end`, `invalid`, `unusable_reason`, `in_window` (true only while the automatic path is switched on, usable and inside the stored times), `running`, `token_available`, `last`, `lastRun`, `checkedAt`. Reading it also reconciles a started attempt's finished sidecar run into the recorded outcome of that automatic attempt. |
| `POST /api/self-update/auto`, `PUT /api/self-update/auto` | Save the window. Body `{"enabled": true, "start": "2330", "end": "0130"}`. `HHMM` and the `HH:MM` an `<input type="time">` produces are both accepted and normalised to `HHMM`. |

Save errors are explicit: `400 auto_window_invalid` when a time cannot be
parsed, `400 auto_window_empty` when start equals end. A stored value that
cannot be parsed is refused even while the window is switched off, because
otherwise it would silently re-enable as broken later.

`last.result` records the outcome of the most recent automatic attempt. Only
the first two values are non-terminal. The final states come from two sources:
the scheduler itself writes `up_to_date`, `not_run` and a
pre-start `failed` (the check or the start raised, or the start refused for a
reason other than the window), and those records are never rewritten; the
reconciliation described below only maps a sidecar terminal phase onto an
attempt that actually reached `started`.

| Result | Meaning |
|---|---|
| `running` | The occurrence is claimed and the attempt is still in progress. This is the record written before anything else can restart the process. |
| `started` | The update was accepted (`202`) and the sidecar owns it. `from`/`to` record the revisions. |
| `up_to_date` | The fetch found no new commits. Nothing was restarted. |
| `not_run` | The attempt was **not executed** — the window closed, was switched off, or moved between the decision and the commit. It is never reported as a failed update, and its `detail` carries the reason: `disabled`, `window_changed`, `window_closed`, `empty_window` / `malformed_window` for an unusable window, or the refusal reason the shared start handler returned. |
| `failed` | A real failure of an attempt that did run: the check or the start raised an error, or `POST /start` refused for a reason other than the window. |
| `succeeded` | The sidecar reached `done` **and** the verifier confirmed it (`verified: true`). A `done` without that confirmation is recorded as `failed` — an unverified finish is never a success. Its `detail` is the progress `error`, else the progress `step`; `finished_unverified` is used only when both are empty. |
| `cancelled` | The attempt was stopped before it finished. |
| `rolled_back` | The attempt switched the checkout and then rolled back to the previous revision. |
| `recovery_required` | The checkout or the runtime was left needing the recovery path. It is neither a success nor an ordinary failure. |

Not every final state comes from reconciliation: `up_to_date`,
`not_run` and a pre-start `failed` are written by the
scheduler itself, and reconciliation leaves those records alone — it only looks
at a record still at `started`. Reading the panel
(`GET /api/self-update/auto`), the once-a-minute tick and a manual `/start`
(which reconciles before it replaces the shared progress record) all reconcile
such a record first: the progress phase maps to `last.result` — `done` to
`succeeded`, and `failed`, `cancelled`, `rolled_back`, `recovery_required` to
the same names — and `phase`, `detail` and `finishedAt` are copied with it.
`detail` is the progress `error`, else the progress `step`; for an unverified
`done` it falls back to `finished_unverified` only when both are empty. The
mapped record is adopted only when the progress record carries **this**
attempt's `autoWindowKey`, so a manual update can never be reported as the
automatic result.

An update that is already running — a manual click or a previous automatic
attempt whose sidecar is still working — makes the tick wait
(`update_in_progress`) without consuming this window's single attempt.

`not_run` exists so a closed window is never mistaken for an upgrade that
broke. The same rule drives the panel: `lastRun` is only offered when the
persisted progress record is stamped with this attempt's window occurrence, so
a manual update can never be displayed as the result of the automatic attempt,
and an unfinished automatic run is shown as `running` rather than as either
success or "never ran".

## Where the GitHub token lives

The token, progress, check, release and activity records are written under the
instance private state directory: `<HASHI_WORKBENCH_STATE_DIR>/self-update/`
(`.workbench-private/self-update/` inside the checkout when no state directory
is configured). The token sits in `config.json` there and is never written into
the repository or logged.

Saving a token first tightens that directory. On the directory and on every
file and directory already inside it, Workbench runs `icacls` with
`/inheritance:r` (drop inherited entries), `/remove:g Users Everyone
"Authenticated Users"` (delete those groups' explicit grants) and `/grant:r`
only for these principals: `SYSTEM`, `Administrators`, and the SID of the
account the Workbench process runs as (dropped when it is already one of the
first two). Directories receive inheritable `(OI)(CI)F` entries so files
created later inherit the restricted set; existing files get plain `F`. The
running account's identity is resolved before anything is created; if it
cannot be resolved the save is refused.

This is a narrowing, not proof of exclusivity. `icacls` rewrites only the
principals named on its command line, so an explicit grant that already exists
for any other account or group — a local user, a domain group, an account
added by hand or by an earlier tool — survives, and a leftover inheritable
entry on the directory is inherited by files created later. A successful save
therefore does not establish that only those principals can read the
token. If that matters for the installation, check the effective entries after
saving (`icacls "<state directory>"`, plus the files in it) and remove anything
unexpected yourself; keep the state directory out of folders that carry broad
grants.

The save fails closed. If the permission change does not succeed, the token is
not persisted, any previous token is cleared, and the panel reports the failure
instead of showing the token as configured. Until a token saves successfully,
updates that need to authenticate to GitHub stay refused. Removing the token
also requests cancellation of a running update, since the run could no longer
authenticate.

## Release gate states

The sidecar and the restart supervisor coordinate through
`.wb-update-release/gate.json` in the checkout. The supervisor does not start a
server while the gate says `busy`, so a half-swapped source/dist/dependencies
combination is never served. `/status` reports the classified state, and
`POST /start` refuses with `gate_blocks_update` when the gate does not permit a
new update.

| Gate state | Meaning | What to do |
|---|---|---|
| `absent` | No update has run here yet. Valid for a fresh installation. | Nothing. An update may start. |
| `ready` | The last release is verified coherent. | Nothing. An update may start. |
| `busy` | An update, or an operation that owns the checkout, is in flight. | Let it finish and watch the progress row. If no update is running, the recorded owner process is gone: the release assets may be half-swapped. Repair the installation before retrying; do not delete the gate to force an update. |
| `recovery_required` | A cutover failed and could not restore automatically. The previous build and dependencies are preserved. | Use the verified Windows recovery path below. Repeating the update does not clear this state. |
| `unreadable` | The gate file exists but cannot be read. | Never permission to update. Inspect the file and the activity log, and let the release that wrote it finish or be repaired. |
| `malformed` | The record parses but is not a valid gate record. | Same as `unreadable`. |
| `unsupported_schema` | The record was written by a different Workbench version. | Same as `unreadable`: this build cannot interpret it, so it is not permission to update. |

Only `absent` and `ready` permit a new update. The classification is a file
read: it costs no subprocess and cannot itself modify the checkout.

## Restore a verified Windows release

If Workbench is unavailable after an update and its release gate reports
`recovery_required`, use the recovery command on the Windows host. Run it
from the Workbench repository with the installed Node runtime. If the live
checkout predates the command, run the script from a checkout that contains it
and pass the live repository with `--repo-root`.

```powershell
node scripts/recover_workbench_windows.mjs --repo-root "<Workbench repository>"
```

The default command is read-only and prints the verified commit. To restore
and start the service, open an administrator PowerShell and add `--apply`.
For an installation registered under a different Windows service name, pass
`--service "<service name>"`.

This entry covers a common interrupted cutover where the original browser
build and dependencies are still in place but the Git checkout is newer. It
checks the build's file hashes, source history and dependency lock before
touching the service. It checks out the matching commit without moving a
branch, then requires the restarted API and browser manifest to report that
commit, and resolves the gate back to `ready`. If a previous build or
dependencies are parked, preserve them for the supervisor's verified rollback
procedure.

The updater keeps the previous release in `dist.pre-update` and
`node_modules.pre-update`. During cutover it moves any older rollback assets
aside and removes them only after the new process and its HTTP health checks
pass. When the new release fails verification, rollback restores the previous
release and leaves the older recovery assets available.

The panel lists failed-install directories and clears them on explicit request
under the repository update lock. It excludes rollback generations and refuses
cleanup while an update runs or the gate is outside `absent`/`ready`.

The recovery tool restores this Workbench only. It does not establish the
running HASHI version or re-run a previous HASHI command. See
[lifecycle observation](LIFECYCLE_OBSERVATION.md) for HASHI reboot and
restart receipts.

## Windows launch and listener checks

Use the direct PowerShell -File invocation in the README as the scheduled task
or service action. Keep RepoRoot, RuntimeRoot, NodeExe, SecretsFile and Port.
The supervisor adds the manifest-selected Node directory to its process PATH.
An outer script invoking the supervisor in the same PowerShell process causes
CMD_MISMATCH. Change the configured action to the absolute service script path
during maintenance. For Task Scheduler the action can be previewed without
changing or starting the task. Supply the existing absolute deployment paths
and port in the variables below.

~~~powershell
$script = Join-Path $RepoRoot 'scripts\start_workbench_v2_windows_service.ps1'
$arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -RepoRoot "{1}" -RuntimeRoot "{2}" -SecretsFile "{3}" -Port {4}' -f $script, $RepoRoot, $RuntimeRoot, $SecretsFile, $Port
New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments -WorkingDirectory $RepoRoot
~~~

The service resolves Node from the runtime manifest. If the existing action
pins NodeExe explicitly, preserve it and check it against the manifest.
Keep the existing task account, triggers and settings. Save the old action
for rollback before changing it during a maintenance window. Restart the
supervisor once after migration. Confirm the new process
command line matches the capability record before retrying the update.

The sidecar runs System32 netstat with numeric TCP endpoints, requires one
owner for the IPv4 loopback or wildcard listener, then connects to loopback.
Timeouts, unreadable output, conflicting owners and connection failures all
block cutover. Server and supervisor identity checks still apply.
