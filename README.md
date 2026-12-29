# HASHI Workbench

**Public Beta · `2.0.0-beta.1` · [Source release notes](docs/RELEASE_NOTES_v2.0.0-beta.1.md)**

HASHI Workbench is a browser and desktop workspace for chatting with HASHI
Agents, organising conversations, sharing files and designing workflows.
You can try Canvas locally before connecting a runtime.

These docs describe `main`. Check the running build commit before expecting a
recent change on a particular server or desktop package.

[User guide](docs/USER_GUIDE.md) · [Canvas and HAL](docs/CANVAS_HAL.md) ·
[Updates and recovery](docs/SELF_UPDATE.md) · [Recent changes](docs/RELEASE_NOTES.md)

**Coming Soon:** Simple Mode (the desktop default layout and its settings menu),
the Built-in Browser and Live Captions are not shown in this release.

For the planned desktop setup see [Simple Mode and the built-in browser](docs/simple-layout.md)
and [Agent Presence](docs/PRESENCE_DESKTOP_BRIDGE.md). For development, see
[architecture](docs/ARCHITECTURE.md) and [packaged browser acceptance](docs/DESKTOP_BROWSER_ACCEPTANCE.md).
Dated design, investigation and handover notes record earlier behavior; use the
current guides above for commands and supported operation.

HASHI Workbench is deliberately agent-neutral. It contains no model runtime,
does not choose agents or actions, and does not make autonomous decisions. It
stores and renders user designs, observes connected HASHI instances, and sends
the user's explicit chat, lifecycle, command, Canvas, Minato, and workflow
requests to the selected instance.

## Quick start

Install Git and Node.js 22 or 24, then run:

```bash
git clone https://github.com/Bazza1982/hashi-workbench.git
cd hashi-workbench
npm ci
npm run dev
```

Open the local address printed by Vite. You can use the local Canvas and import/export tools before connecting a runtime. To chat with agents, run an instance of [HASHI](https://github.com/Bazza1982/HASHI) and configure its address and shared token in Workbench Settings. See [Configuration](#configuration) for a managed setup. A GitHub personal access token is optional for private repositories. Cloning and updating the public checkout need only anonymous read access.

## Known issue on iPhone

When typing Chinese with Pinyin in Chat, the candidate bar can go blank
and composition may stall. If this happens, try typing in Notes and pasting
the finished text into Chat. Check the message before sending.
[Issue #98](https://github.com/Bazza1982/hashi-workbench/issues/98) tracks
the investigation and explains how to report a reproduction safely.

## HASHI Suite

**An open-source ecosystem for human–AI collaboration.**

HASHI Suite brings together four open-source projects and the optional source-available Sidecar. People and
AI agents can work in a shared environment while retaining control over their
own tools, data and infrastructure.

| Project | Role and licence |
| --- | --- |
| [HASHI](https://github.com/Bazza1982/HASHI) | Local-first Agent runtime, engine integration and event-driven orchestration (MIT) |
| [HASHI Workbench](https://github.com/Bazza1982/hashi-workbench) | Desktop and web workspace for interacting with and managing HASHI Agents (AGPL-3.0-only with optional commercial licensing) |
| [HASHI Whiteboard](https://github.com/Bazza1982/Hashi_whiteboard) | Shared task ownership, coordination and handoffs for people and AI agents (MIT) |
| [HASHI Agent Presence](https://github.com/Bazza1982/hashi-agent-presence) | Optional local Windows desktop companion and character-based experience (MIT for software, with separate character-pack terms) |
| [HASHI Sidecar](https://github.com/Bazza1982/Hashi-Sidecar) | Optional standalone Windows System Service (Session 0) bridge for coordinating authorized user-account and elevated administrator tasks (UNLICENSED, public source) |

HASHI Hub, SOK, and Compute are closed-source products. Workbench’s normal installation and local workflow tools run independently of those services.

Start with HASHI for Agent execution or Whiteboard for standalone team
coordination. Workbench is an independently maintained client; Agent Presence
and Sidecar are optional (Sidecar is for Windows System Service deployments that
need explicit Session 0 to user/administrator task routing). Each project has its
own installation instructions, release
status, licence and third-party notices. Source availability follows each
repository's current publication status.

Contributions, reproducible bug reports and documentation improvements are
welcome through the relevant project's GitHub Issues and pull requests.
See [Contributing](CONTRIBUTING.md) for project-specific guidance.

## Operating model

Use Workbench on its own for Canvas design, Minato views, local previews,
File Share, and the built-in Windows Remote Desktop. Cached conversations can
be read when available and drafts can still be edited. Sending messages,
issuing runtime commands and running Agent-backed workflows requires the
appropriate connected HASHI instance. Opening **Remote Diagnostics** or
using the Workbench updater does not require an online Agent.

The **Backend** selector chooses the Chat instance. Workbench can retain
multiple local or LAN connection records and verifies discovered instance
identities before using them. Desktop and rule receipts have their own
targets; changing Chat backends does not retarget them.

In **System Settings → HASHI Shared Token**, an authorized local operator can
save and verify the instance-trust credential. The server resolves
`HASHI_REMOTE_SHARED_TOKEN` first, then the private Workbench value, then an
inherited HASHI `secrets.json`. The server signs requests with
`hashi-shared-hmac-v1`. The connection registry stores public routing fields;
the UI reads back only a mask, fingerprint and verification state.

On a fresh profile, Workbench opens in **Chat Mode** with the first supported
system language (the native OS language list in Electron, or browser language
preferences on the web), falling back to English. Simplified and Traditional
Chinese are matched by script or region. Theme, language, layout, agent
selection, and panel order are saved in the current browser/Electron profile
and restored on later starts. Existing choices, including Lineup Mode, take
priority over first-run defaults and later system-language changes. Separate
profiles or web origins have separate interface preferences.

Chat also saves a profile-local **Show inactive Agents** preference. Mobile
places it in Settings; desktop places the same control above the conversation
list. Agent Registry remains the place to find, inspect and reactivate hidden
Agents. [Agent groups](docs/USER_GUIDE.md#agent-groups) can stay local to this
Workbench or come from the selected HASHI instance. A localized moving-dot
preview in the list indicates work observed from either the current Workbench request or the connected HASHI Agent snapshot.

The Control Panel's **Manage Agents** drawer provides a compact registry and a
per-Agent **Telegram** action. A Bot token entered there is sent only in the
private request body to the selected HASHI instance, verified with Telegram,
and never read back into Workbench. A newly saved token stays pending when
Agent-scoped activation cannot complete. Use **Remove
Token and disconnect** to stop an individually configured bot, even if its
credential is already invalid. See [Telegram setup and disconnect](docs/USER_GUIDE.md#telegram).

The selected **Backend** is saved in the local server's connection registry.
Its instance identity remains selected across restart and address refreshes
while that instance can still authenticate. If it is absent from a verified
live refresh, Workbench selects another authenticated instance when available.

Chat's **+** button opens a quiet, theme-aware attachment menu. In Electron,
choose files or a folder to go directly to the native picker, or drag files
and folders onto the chat panel to attach path references. Duplicate paths
are kept once, and removing an attachment releases its local grant. The menu
supports arrow keys, Escape, and outside-click dismissal. Clipboard files
and browser file attachments remain uploads; attachment chips identify path
references separately from uploaded copies. Folder references require the
desktop app. Electron attachment changes require a full desktop-app restart.

Agent-delivered attachment budgets are owned by the selected HASHI instance
and advertised by its capabilities API. Standard defaults are 16 files,
64 MiB per file and 64 MiB aggregate across the task's incremental results and
final reply. Updated HASHI instances can configure these budgets in their
instance attachment-limits document and adopt them through the shared
Functions lifecycle. Workbench preserves complete canonical attachment groups
in chat and the file library; the library keeps its page, response-size and
origin validation without imposing a second 16-file ceiling.

## Update or recover Workbench

On supported installations, open **Control Panel → Update & deploy** to check
the target commit, prepare a build and restart this Workbench. The
[update and recovery guide](docs/SELF_UPDATE.md) explains local changes,
failed updates and the read-only Windows recovery preview.

## HASHI Workbench capabilities

| Area | What you can do |
|---|---|
| Chat and Agent controls | Switch between focused Chat and Lineup, browse sessions, use Agent commands, attach files, and keep [Agent notes and drafts](docs/USER_GUIDE.md#chat-and-notepad). |
| Canvas and project work | Edit shared Canvas documents, manage typed relations, tasks, approvals and artefact references. Use [HAL blocks](docs/CANVAS_HAL.md) for event-driven work. Existing Minato, Shimanto, Nagare, Superloop and workflow-package functions have their own requirements. |
| Files and previews | [File Share](docs/FILE_SHARE.md) supports uploads, host references, previews, downloads, Agent drafts and Canvas file cards. Read-only Office previews and existing artefact exports remain available. |
| Desktop and browser | Use the [Windows Remote Desktop (zh-CN)](docs/remote-desktop/README.zh-CN.md) or connect Agent Presence where installed. The integrated browser is hidden in this beta. |
| Administration and accessibility | Use System Settings, mobile Settings, Remote Diagnostics and the supported Windows updater. The actively maintained UI locales are English, Japanese, Simplified Chinese and Traditional Chinese. |

The embedded Kasumi editor and WORDO/Nexcel create/import actions were retired
**from Canvas**. Existing artefacts remain readable/exportable and compatible
services outside Canvas are retained. The old Aptenra runtime/submodule was
retired and its browser functionality is part of Workbench. New event
automation is authored as a HAL block, with an explicit migration path for
existing HEA rules. See [retirements and recent changes](docs/RELEASE_NOTES.md#retired-and-replaced).

Earlier Workbench file extensions and contract namespaces are accepted on read
where persisted data needs migration. New files and state use current
**HASHI Workbench** names. Temporary field-level compatibility shims are
independently tracked and test-gated in `COMPATIBILITY_SHIMS.json`.

Chat Read aloud, Workbench /say and voice replies now keep [saved reading cards](docs/SAVED_READINGS.md). Completed audio can be replayed without another model call, actual automatic-performance direction remains visible, and one player continues across Agent/page navigation. Stop keeps any completed prefix; Delete recording removes the saved result. A page refresh restores the object for an explicit Play gesture.

## Configuration

Environment configuration is optional. To connect a managed local HASHI instance, copy `.env.example` to `.env` and set the actual address and secrets file. For example:

```dotenv
HASHI_WORKBENCH_CONNECTIONS_JSON={"active_connection":"hashi1","connections":[{"id":"hashi1","display_name":"HASHI1","remote_url":"http://127.0.0.1:8766","enabled":true}]}
HASHI_WORKBENCH_SECRETS_FILE=/path/to/hashi/secrets.json
HASHI_WORKBENCH_CLIENT_ID=WORKBENCH
```

The connection registry is written to
`state/workbench/connections.json` by default and is ignored by Git. It never
contains the token. Use System Settings for ordinary token management. An
operator can also manage connections through the loopback API:

- `GET /api/hashi/connections?probe=1`
- `POST /api/hashi/connections`
- `PATCH /api/hashi/connections/{id}`
- `DELETE /api/hashi/connections/{id}`
- `POST /api/hashi/connections/{id}/select`
- `POST /api/hashi/connections/{id}/probe`

For migration, setting `BRIDGE_U_API` keeps the original direct local HASHI API
mode. A configured V2 Remote connection takes precedence.

## Run and test

Release candidates use the [HASHI3/Workbench non-production acceptance
standard](docs/NON_PRODUCTION_ACCEPTANCE.md) and its
[versioned required checklist](docs/acceptance/hashi3_workbench_non_production.json).
Offline test results and real frontend acceptance are separate evidence.
The supported development runtimes are Node 22 and Node 24. The Windows
service uses the separately installed, signed Node version pinned in
`packaging/windows/node-runtime.json`, independent of the system Node on PATH.
Choose the checks your change affects: the [testing policy](docs/TESTING_POLICY.md)
says how, and the [CI policy](.github/CI_POLICY.md) says which suites run where.
Documentation-only changes need static checks; a complete CI run is scheduled
separately and is not a daily pull-request step.

```bash
npm ci
npm run dev
```

On Windows, the native source launcher is:

```powershell
npm run app:start
```

### Windows service and LAN deployment

Build and run an exact clean commit. This managed-deployment example uses an
existing HASHI `secrets.json` and passes its path to the supervisor. The
Workbench UI never returns the credential value.

```powershell
$RepoRoot = 'C:\path\to\hashi-workbench'
$SecretsFile = 'C:\path\to\HASHI\secrets.json'
$RuntimeRoot = Join-Path $env:ProgramData 'HASHIWorkbenchV2'
$ManifestPath = Join-Path $RepoRoot 'packaging\windows\node-runtime.json'
$Manifest = Get-Content -Raw -LiteralPath $ManifestPath | ConvertFrom-Json

powershell.exe -NoProfile -ExecutionPolicy Bypass -File `
  "$RepoRoot\scripts\install_workbench_windows_runtime.ps1" `
  -ManifestPath $ManifestPath -RuntimeRoot $RuntimeRoot
if ($LASTEXITCODE -ne 0) { throw 'Workbench Node runtime installation failed.' }
$NodeDir = Join-Path (Join-Path $RuntimeRoot 'runtime') $Manifest.extracted_directory
$NodeExe = Join-Path $NodeDir $Manifest.executable
$NpmCli = Join-Path $NodeDir 'node_modules\npm\bin\npm-cli.js'
$env:PATH = "$NodeDir;$env:PATH" # affects this shell only

git -C $RepoRoot status --short
& $NodeExe $NpmCli --prefix $RepoRoot ci
if ($LASTEXITCODE -ne 0) { throw 'Workbench dependency installation failed.' }
& $NodeExe $NpmCli --prefix $RepoRoot run build
if ($LASTEXITCODE -ne 0) { throw 'Workbench build failed.' }
powershell.exe -NoProfile -ExecutionPolicy Bypass -File `
  "$RepoRoot\scripts\start_workbench_v2_windows_service.ps1" `
  -RepoRoot $RepoRoot -NodeExe $NodeExe -SecretsFile $SecretsFile `
  -RuntimeRoot $RuntimeRoot -Port 5176
```

For a per-user logon entry there is a smaller template,
`scripts/start_workbench_v2_windows_login.ps1`. It starts the built server with
plain `node` (no `--watch`, no Vite, no `concurrently`), removes a stale
listener only when its command line belongs to this checkout, never merges the
child's stderr into the PowerShell stream (5.1 turns that into a terminating
error), and reports success only after the loopback API and the built client
both answer. It is not a service supervisor and does not register anything.
A copied `.env.example` turns both discovery switches on, and the logon
template never sets `HASHI_WORKBENCH_AUTO_DISCOVERY` itself, so an explicit
`0` in the environment or in the copy still wins.
`start_workbench_v2_windows_service.ps1` is only a child-process supervisor.
It does **not** register a Windows service or Scheduled Task, publish the
loopback listener to the LAN, create a reverse proxy/portproxy, or change the
Windows Firewall. A production task must call it with explicit `-RepoRoot`,
`-NodeExe`, `-SecretsFile`, `-RuntimeRoot`, and `-Port` values. Do not rely on a
developer account path or a particular HASHI instance folder.

The default Node listener uses `127.0.0.1`. Configure the direct LAN HTTPS listener
below for diagnostics sign-in. For existing plain HTTP access, an administrator
may publish one specific host address and restrict the firewall rule to the
local subnet, for example:

```powershell
$LanAddress = '192.0.2.10' # replace with this Windows host's real LAN address
netsh interface portproxy add v4tov4 listenaddress=$LanAddress listenport=5176 connectaddress=127.0.0.1 connectport=5176
New-NetFirewallRule -DisplayName 'HASHI Workbench LAN' -Direction Inbound `
  -Action Allow -Protocol TCP -LocalAddress $LanAddress -LocalPort 5176 `
  -RemoteAddress LocalSubnet
```

The LAN browser URL is then `http://<windows-host-lan-ip>:5176/`. Plain HTTP
now supports Workbench correlation IDs without a black screen, but browser
features that inherently require a secure context (for example some media APIs)
may still require HTTPS.

Remote diagnostics (Settings › Remote diagnostics logs) opens a one-hour,
read-only log window. Flipping that switch needs a *verified* operator, because a
`portproxy` relays a LAN browser to `127.0.0.1` with no forwarding header, so
neither the socket address nor the Host header says who is asking:

- a page in a browser already signed in at the trusted ingress switches it
  directly. Workbench verifies the Cloudflare Access assertion the ingress
  attached (`Cf-Access-Jwt-Assertion`) against the team's published keys, so no
  extra key or second login is involved;
- the page opened at `http://127.0.0.1:5176/` on this machine switches it
  through a loopback control port that is chosen fresh on every start and never
  published;
- a page opened at the LAN HTTPS address signs in to Workbench once. After
  sign-in it can open and close the window from the same Settings panel;
- the plain HTTP LAN URL can show the state, but reading logs from there needs the
  HTTPS sign-in first. Use the HTTPS sign-in link in Settings or Cloudflare
  Access to switch the window.
- reading the logs follows the same identity, not the address: a page that proved
  who it is (trusted ingress or LAN sign-in) may list and read the logs from any
  entry, the tunnel included, even when it opens the log address straight in a
  new tab. A request that cannot prove who it is stays refused and its address
  buys nothing — the LAN included, and the plain HTTP portproxy entry included:
  `netsh interface portproxy` relays the browser onto `127.0.0.1`, so the server
  cannot tell that connection from one made on this machine. **Remote entries
  read logs at the HTTPS sign-in address (or through Cloudflare Access), after
  signing in.**
- this machine's own page reads without signing in through the loopback control
  listener instead: a port chosen fresh on every start and never published, so a
  relayed caller cannot reach it. The Settings panel shows that address (it
  carries a read-only handle in its path) while the window is open. That address
  is meant to be opened, copied and bookmarked, so it is deliberately not the
  handle that opens and closes the window: a leaked address can read logs while
  the window is open and nothing else. A `127.0.0.1:<port>` address only means
  anything on the machine it names.

### Always-on redacted LAN log API

Diagnostics Agents on the LAN poll the structured logs without a window, an
operator sign-in or a switch. `GET /api/diagnostics/lan-logs` is always available
(no TTL, GET/HEAD only) and never returns a raw line: every record is parsed,
filtered and redacted first.

- reachable from loopback or RFC1918 addresses only. A request carrying
  forwarding headers (`X-Forwarded-For`, `Cf-Connecting-Ip`, …) is refused, so a
  proxied or tunnelled entry cannot read it;
- `[REDACTED]` replaces user message / chat body / prompt text and every
  credential field (token, API key, `Authorization`, cookie, password, secret),
  plus credential-shaped substrings pasted into free text;
- timestamps, severity, event names, error codes, stack traces, file paths and
  line numbers, HTTP method/path/status, `duration_ms`, request / correlation /
  trace / session ids, component and pid are preserved untouched;
- `?source=<name>&level=all|warn|error&since=<ISO-or-minutes>&limit=200`. The
  answer carries `sources`, `entries`, `truncated` and a `scanned` summary.
  `source` must name one of the listed `*.jsonl` files exactly: separators, `..`
  and absolute paths are refused.

The same `portproxy` caveat applies here — it relays a caller onto `127.0.0.1`
with no forwarding header — so publish that relay only on the trusted local
subnet.

Remote switching through the tunnel is enabled by configuring the trusted entry;
the direct-LAN entry has its own sign-in, documented after it. With neither
configured the switch stays closed for every page except this machine's own:

```powershell
# Team host name from Cloudflare Zero Trust › Settings › Custom Pages
$env:WORKBENCH_ACCESS_TEAM_DOMAIN = 'your-team.cloudflareaccess.com'
# Application Audience (AUD) tag of the Workbench Access application
$env:WORKBENCH_ACCESS_AUD = 'replace-with-the-application-aud-tag'
```

For direct LAN sign-in, use a DNS name that resolves to this machine's private
IPv4 address and a certificate trusted by the operators' browsers and valid
for that name. Configure the HTTPS listener in the supervisor's environment:

```powershell
$env:HASHI_WORKBENCH_LAN_HTTPS_ORIGIN = 'https://workbench.lan.example:5443'
$env:HASHI_WORKBENCH_LAN_HTTPS_BIND = '192.0.2.10' # replace with the machine's LAN address
$env:HASHI_WORKBENCH_LAN_HTTPS_CERT = 'C:\path\to\fullchain.pem'
$env:HASHI_WORKBENCH_LAN_HTTPS_KEY = 'C:\path\to\privkey.pem'
$env:WORKBENCH_OPERATOR_LOGIN_SECRET = 'replace-with-a-long-random-passphrase'
```

Allow the configured HTTPS port only from the trusted local subnet. Connect
directly to this listener so Workbench can rate-limit the connecting client
individually. Use the existing Cloudflare Access entry for tunnel traffic.
Settings lists the LAN HTTPS sign-in address once its listener is ready, alongside
the existing LAN log addresses. A sign-in creates a Secure, HttpOnly,
SameSite session cookie for 12 hours. Sessions issued before HTTPS require a
fresh sign-in. Changing the passphrase also ends existing sessions. Five wrong
attempts lock sign-in for that client address for five minutes.

After starting or reloading the supervisor, run the deployment gate against the
actual user URL and the instance that must be authenticated:

```powershell
$Commit = git -C $RepoRoot rev-parse HEAD
$ExpectedInstance = 'replace-with-authenticated-instance-id'
$ExpectedConnection = 'replace-with-workbench-connection-id'
npm --prefix $RepoRoot run verify:deployment -- `
  --url "http://127.0.0.1:5176/" `
  --expected-commit $Commit --expected-branch main `
  --expected-instance $ExpectedInstance --expected-connection $ExpectedConnection `
  --output "$RepoRoot\test-results\deployment\receipt.json"
```

The gate verifies the server and built UI are the expected clean commit, the
selected HASHI target is authenticated and ready, the real page has no browser
render errors, Chat is visible, narrow layout does not overflow, refresh works,
and the page still boots when `crypto.randomUUID` is unavailable. Service state
or HTTP 200 alone is not deployment acceptance. A failed or unrun gate must be
reported as not verified. `--artifacts-dir` can add screenshots to a private,
Git-ignored evidence directory; screenshots may contain user-visible content.

For WSL source development, the repository includes
[`scripts/start_workbench_v2.sh`](scripts/start_workbench_v2.sh). Set
`HASHI_WORKBENCH_SECRETS_FILE` explicitly to the intended private secrets
file before starting the discovery launcher. The default loopback UI port
is `5176` and the launcher API port is `3004`; both can be configured.

Discovery requests the authenticated refreshed `/peers` directory from a
verified HASHI Remote, then directly HMAC-probes and identity-matches both saved
and advertised routes before updating the Backend selector. Instance names are not
restricted to the `HASHI*` prefix, so trusted LAN instances such as `INTEL`
and `SAMANTHA-ENGINEERING` are eligible. A fresh registry still prefers the
first reachable `HASHI*` bootstrap instance as its initial selection. An
instance whose older Remote process does not yet expose the Workbench Gateway
is shown as gateway unavailable and cannot be selected until that Remote is
updated and restarted.

Discovery remains active after launch. A HASHI instance that joins later is
authenticated and added automatically. When an instance address changes, the
old route is replaced only after the new route authenticates as the same
instance. Powered-off or otherwise absent instances are removed after another
instance establishes a verified live snapshot and are added back if they
return. A completely empty refresh retains the saved bootstrap routes rather
than treating a trust-domain or credential outage as an authoritative empty
network.

The launcher preserves later connection choices in private runtime state and
supports `--status`, `--stop`, and `--self-test`. Stop operations target only
the process group created by this launcher; HASHI instances are never stopped
or restarted.

Verification commands:

```bash
npm run test:server
npm run test:ui-policy
npm run test:browser-compat
npm run test:offline
npm run test:desktop
npm run build
npm run verify:deployment -- --help
```

Deterministic and live Nagare execution require Python 3 with
`PyYAML>=6.0.2,<7.0.0`. Set `HASHI_WORKBENCH_PYTHON` when the desired Python
executable is not available as `python3` (Linux/macOS) or the Python Launcher
(`py.exe`, Windows). HASHI may point this variable at its managed Python
runtime. If the Windows LAN CI service Python lacks PyYAML, select a Python
with the Workbench requirements installed via `HASHI_CI_PYTHON_WORKBENCH`.

Package the Windows Electron application from a clean source checkout with:

```powershell
npm run app:package
```

The default output is
`%LOCALAPPDATA%\HASHI\Workbench\App\HASHI Workbench.exe`.

## Licensing

Copyright (c) 2026 Barry Li. Independently developed Workbench code in the public source is offered under **AGPL-3.0-only**, which permits personal and commercial use under its terms. The copyright holder may offer separate commercial licences for code they have rights to relicense. Inherited HASHI and Kasumi code keeps its MIT terms. Third-party components retain their own licences and notices. See [LICENSE_SCOPE.md](LICENSE_SCOPE.md) and the repository’s per-path licence declarations.

## Runtime and private data

The server and Electron UI bind only to loopback. Local state defaults to
`state/workbench/`; project logs use `data/`; generated Nagare and Superloop
runs use their respective ignored runtime directories. `.env`, tokens, state,
user designs, transcripts, generated previews, run ledgers, and build outputs
are all excluded from Git.

Set `HASHI_WORKBENCH_STATE_DIR` to relocate durable private state and
`HASHI_WORKBENCH_CONTENT_ROOT` to provide an external docs/Nagare content root.
Workbench-owned configuration uses the `HASHI_WORKBENCH_*` namespace.

## Repository boundaries

- This repository contains the public Workbench source.
- Public HASHI owns agents, models, queues, transcripts, execution, and the
  authenticated Remote Gateway.
- Deployments may package HASHI and HASHI Workbench as separate components and
  connect them through their stable APIs.
- Workbench and the HASHI runtime are maintained in separate repositories.

### Hub microphone

Both chat layouts use the native recorder. In Hub-managed workspaces recording
stops after ten minutes and retains the audio for review. The normal standalone
limit is unchanged. Reaching the limit does not send a message.
