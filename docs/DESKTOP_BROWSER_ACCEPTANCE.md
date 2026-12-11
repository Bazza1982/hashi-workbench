# Desktop browser acceptance (packaged)

The embedded browser and the Simple Mode browser page can only be accepted in a
packaged build: `installDesktopFeatures` reports `components.sourceType = "packaged"`,
`agent_control` is off in release runtimes, and the Agent side reads the bridge
descriptor the packaged host publishes.

## 1. Build a runnable package

```
node electron/package.cjs --out D:\workbench-acceptance\app
```

The packager refuses a dirty tracked tree and records the commit it was built
from (`source_commit`, `source_dirty: false`).

A package built before `fix(package): stage every module the packaged main requires
at load` cannot boot: `main.cjs` requires `selection_proof`, `selection_release`,
`selection_revocations` and `quit_revocation_finalizer`, which `stageApplication()`
did not copy, so Electron shows its uncaught-exception dialog before
`app.whenReady()` and no window, server or debugging port ever appears.
`electron/package_staging.test.cjs` fails if that list drifts again.

## 2. Run it isolated

Set the app's own directories away from the production profile:

```
$env:HASHI_WORKBENCH_PROFILE_DIR = "D:\workbench-acceptance\profile"
$env:HASHI_WORKBENCH_STATE_DIR    = "D:\workbench-acceptance\state"
$env:HASHI_WORKBENCH_DATA_DIR     = "D:\workbench-acceptance\data"
$env:HASHI_WORKBENCH_AGENTS_JSON  = "D:\workbench-acceptance\state\agents.json"
$env:HASHI_WORKBENCH_URL          = "http://127.0.0.1:3411/"
$env:HASHI_WORKBENCH_API_URL      = "http://127.0.0.1:3411/api/config"
& "D:\workbench-acceptance\app\HASHI Workbench.exe" --remote-debugging-port=9333
```

Use a port other than 3001 so the run can never touch the installed Workbench.
`agents.json` must be real UTF-8 without a BOM; the server rejects a BOM-prefixed
file and the launcher then stays on its splash screen.

A local browser Worker makes the page report real Agent states instead of
"configure a Worker": write `<profile>\desktop\preferences.json` with
`worker: { python, root, home }` where `root` contains
`tools/device_control_worker.py` and `tools/embedded_browser_bridge.py`, and
`home\agents.json` carries `global.instance_id`.

## 3. Drive the acceptance

```
node scripts/acceptance/desktop_browser_acceptance.cjs --cdp=9333 --app=http://127.0.0.1:3411/ --pin=2468 "--agent=Test Agent"
```

It drives the real UI over CDP with real mouse/key events and prints a JSON
report: the browser settings rows, the desktop snapshot, the browser window's PIN
gate, the tab it navigates, the Agents offered for hand-off, the hand-off result,
and the settings rows again after the hand-off. The fixture listens on a fresh
loopback port by default. The tab gate requires successful navigation and a
finished active tab whose URL and title match this run's unique fixture.
A failed tab gate stops the run before Agent selection or dispatch. The script
closes the fixture server and any open debugging connections on exit.
The settings rows are page text, and `snapshot*` records the state the page renders.

The hand-off carries a read-only task (`--task=<text>` overrides it): the browser
rejects a hand-off without one with `browser_handoff_invalid`, so an acceptance
that sent only an Agent name could never reach the dispatch. Replace `Test Agent` with the isolated Agent's exact name or omit `--agent`
to use the first Agent the test instance offers online.

Every gate (`window`, `pin`, `tab`, `handoff`, `descriptor`, `settings`) is
reported as `pass` / `fail` / `not_verified` in `verdict.gates`, with the reason in
`verdict.blockers`, and the exit code follows the verdict:

| outcome | exit | meaning |
| --- | --- | --- |
| `passed` | 0 | every gate passed |
| `failed` | 1 | a gate was attempted and came back wrong: a defect or a broken payload |
| `not_verified` | 2 | nothing failed, but the environment could not supply a gate |

A run that never took a tab over therefore cannot exit 0.

## 4. What needs a live HASHI instance

`Agent 接管` (and with it `descriptorPublished`) requires an Agent that is
`online` in a reachable HASHI instance: the Workbench dispatches the hand-off
through `/api/simple/browser/handoff` to that instance, and only an accepted
hand-off makes `agent_control_active` true and starts the bridge.

With no reachable instance the product answers honestly, which is what an
isolated run records:

```
handoffAgents  -> [{ "name": "...", "online": false }]
handoffStart   -> { "ok": false, "error_code": "browser_handoff_agent_unavailable" }
agent_control_active -> false, live_handoffs -> [], descriptorPublished -> false
```

Run the same command with a live instance and an online Agent to record the last
two rows.
