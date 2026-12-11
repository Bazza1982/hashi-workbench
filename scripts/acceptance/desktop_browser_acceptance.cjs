// Packaged desktop-browser acceptance for the Workbench embedded browser.
//
// Run against a PACKAGED app started with --remote-debugging-port:
//   "HASHI Workbench.exe" --remote-debugging-port=9333
//   node scripts/acceptance/desktop_browser_acceptance.cjs --cdp=9333 --app=http://127.0.0.1:3411/ --pin=2468
//
// It drives the real UI over CDP (no Playwright) and prints a JSON report:
// open window -> PIN lock -> unlock -> open a tab -> settings rows -> handoff.
//
// The Agent side is the only part this script cannot supply by itself, so every
// gate is reported as pass / fail / not_verified and the exit code follows the
// verdict instead of the tab count:
//   0 = every gate passed (window, PIN, tab, handoff, descriptor, settings page)
//   1 = a gate was attempted and came back wrong: a real defect
//   2 = nothing failed, but the environment could not supply a gate
// A run that never took a tab over must not exit 0.

const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const http = require("node:http");

const arg = (name, fallback) => {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const CDP = Number(arg("cdp", "9333"));
const APP = arg("app", "http://127.0.0.1:3411/");
const PIN = arg("pin", "2468");
// Empty means "use the first Agent the instance offers online".
const REQUESTED_AGENT = arg("agent", "");
const FIXTURE_PORT = Number(arg("fixture", "0"));
const CDP_TIMEOUT_MS = 15_000;
// The Agent needs a task to accept a tab: createHandoff() rejects a handoff
// without one with browser_handoff_invalid, so the acceptance sends a read-only
// task of its own instead of leaving the field empty. Read-only is the permission
// as well; nothing here clicks, types or submits on the page.
const TASK = arg(
  "task",
  "Read-only acceptance check: report the page title and the number of links on it. Do not click, type or submit anything."
);

const EXIT_CODE = Object.freeze({ passed: 0, failed: 1, not_verified: 2 });

// Settings-page wording of workbench_browser_agent_active, one per locale: the
// page is only telling the truth if it says an Agent is in the tab.
const TAKEOVER_TEXT = [
  "智能体正在接管标签页",
  "Agent is controlling a tab",
  "エージェントがタブを操作中",
  "智慧體正在接管分頁",
];

// Refusals that mean "this environment cannot run the takeover", not "the
// acceptance asked for something wrong".
const ENVIRONMENT_BLOCKS = new Set([
  "browser_handoff_agent_unavailable",
  "browser_handoff_unavailable",
  "browser_handoff_private_tab",
  "browser_context_required",
  "browser_context_changed",
  "browser_session_changed",
  "browser_page_unavailable",
  "browser_locked",
]);

function handoffPayload(agentName, task = TASK) {
  return { agent_name: String(agentName || ""), task: String(task || ""), permission: "read" };
}

function handoffRefusal(response) {
  if (!response || typeof response !== "object") return "browser_handoff_no_response";
  if (response.ok === false) return String(response.error_code || "browser_handoff_failed");
  return "";
}

function fixtureTabLoaded({ fixture, navigate, tab }) {
  return Boolean(
    fixture?.url && fixture.title && navigate?.ok === true &&
    tab && tab.tab_count >= 1 && tab.locked === false && tab.loading === false &&
    tab.url === fixture.url && tab.title === fixture.title
  );
}

function acceptanceVerdict(report) {
  const steps = (report && report.steps) || {};
  const gates = {};
  const blockers = [];
  const pass = (name) => {
    gates[name] = { result: "pass" };
  };
  const fail = (name, reason) => {
    gates[name] = { result: "fail", reason };
    blockers.push(`${name}: ${reason}`);
  };
  const skip = (name, reason) => {
    gates[name] = { result: "not_verified", reason };
    blockers.push(`${name}: ${reason}`);
  };

  const opened = Boolean(steps.snapshotAfterOpen && steps.snapshotAfterOpen.opened === true);
  if (opened) pass("window");
  else fail("window", "the browser window never reported itself open");

  if (steps.unlocked === true) pass("pin");
  else fail("pin", "the PIN screen never cleared");

  const tabReady = fixtureTabLoaded(steps);
  if (tabReady) pass("tab");
  else fail("tab", "the active tab did not finish navigating to this run’s fixture");

  const refusal = handoffRefusal(steps.handoff);
  if (!tabReady) {
    skip("handoff", "load the acceptance fixture before dispatching a handoff");
  } else if (!refusal) {
    if (steps.agentControlActive === true) pass("handoff");
    else skip("handoff", "the handoff was accepted but no takeover was reported");
  } else if (/-invalid/.test(refusal)) {
    fail("handoff", `the acceptance payload was rejected (${refusal})`);
  } else if (ENVIRONMENT_BLOCKS.has(refusal)) {
    skip("handoff", `this environment could not supply it (${refusal})`);
  } else {
    fail("handoff", `the handoff was refused (${refusal})`);
  }

  const handoffPassed = gates.handoff.result === "pass";
  if (steps.descriptorPublished === true) pass("descriptor");
  else if (handoffPassed) fail("descriptor", "no Agent-bridge descriptor was published for the takeover");
  else skip("descriptor", "no Agent bridge was started, so nothing could be published");

  const settingsText = Array.isArray(steps.settingsAfterHandoff)
    ? steps.settingsAfterHandoff.join(" ")
    : String(steps.settingsAfterHandoff || "");
  const showsTakeover = TAKEOVER_TEXT.some((line) => settingsText.includes(line));
  if (!handoffPassed) skip("settings", "the settings page cannot report a takeover that never happened");
  else if (showsTakeover) pass("settings");
  else fail("settings", "the settings page did not report the Agent takeover");

  const results = Object.values(gates);
  const outcome = results.some((gate) => gate.result === "fail")
    ? "failed"
    : results.some((gate) => gate.result === "not_verified")
      ? "not_verified"
      : "passed";
  return { outcome, gates, blockers };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function targets() {
  return new Promise((resolve, reject) => {
    const request = http.get({ host: "127.0.0.1", port: CDP, path: "/json/list" }, (res) => {
      res.setEncoding("utf8");
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("error", reject);
      res.on("end", () => {
        try {
          if (res.statusCode !== 200) throw new Error(`CDP target listing returned HTTP ${res.statusCode}`);
          resolve(JSON.parse(body));
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on("error", reject);
    request.setTimeout(CDP_TIMEOUT_MS, () => request.destroy(new Error("CDP target listing timed out")));
  });
}

class Page {
  constructor(socket) {
    this.socket = socket;
    this.seq = 0;
    this.pending = new Map();
    socket.addEventListener("close", () => {
      for (const waiter of this.pending.values()) {
        waiter.reject(new Error("CDP connection closed"));
      }
    });
    socket.addEventListener("message", (event) => {
      const reply = JSON.parse(event.data);
      const waiter = this.pending.get(reply.id);
      if (!waiter) return;
      this.pending.delete(reply.id);
      reply.error ? waiter.reject(new Error(JSON.stringify(reply.error))) : waiter.resolve(reply.result);
    });
  }
  send(method, params) {
    const id = (this.seq += 1);
    const { promise, resolve, reject } = Promise.withResolvers();
    this.pending.set(id, { resolve, reject });
    const timer = setTimeout(() => reject(new Error(`CDP ${method} timed out`)), CDP_TIMEOUT_MS);
    try {
      this.socket.send(JSON.stringify({ id, method, params: params || {} }));
    } catch (error) {
      reject(error);
    }
    return promise.finally(() => {
      clearTimeout(timer);
      this.pending.delete(id);
    });
  }
  async eval(expression) {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "evaluation failed");
    return result.result.value;
  }
  async click(selector) {
    const rect = await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!rect) throw new Error(`missing ${selector}`);
    await this.mouse(rect.x, rect.y);
  }
  async mouse(x, y) {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await this.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 });
    }
  }
  async typeInto(selector, text) {
    const rect = await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!rect) throw new Error(`missing ${selector}`);
    await this.mouse(rect.x, rect.y);
    await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.setSelectionRange(0, el.value.length); })()`);
    await this.send("Input.insertText", { text });
  }
  async enter() {
    for (const type of ["keyDown", "keyUp"]) await this.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  }
  close() { try { this.socket.close(); } catch { /* already closed */ } }
}

async function attach(match) {
  const target = (await targets()).find((item) => item.type === "page" && item.webSocketDebuggerUrl && (!match || String(item.url).includes(match)));
  if (!target) return null;
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const listeners = new AbortController();
  const signal = AbortSignal.any([listeners.signal, AbortSignal.timeout(CDP_TIMEOUT_MS)]);
  try {
    await Promise.race([
      once(socket, "open", { signal }),
      once(socket, "error", { signal }).then(() => { throw new Error("CDP WebSocket failed to connect"); }),
    ]);
    return new Page(socket);
  } catch (error) {
    socket.close();
    throw error;
  } finally {
    listeners.abort();
  }
}

const rows = (text) => {
  const start = text.indexOf("访问状态");
  if (start < 0) return "";
  const end = text.indexOf("本地浏览器 Worker");
  return text.slice(start, end > start ? end : start + 400).split("\n").map((line) => line.trim()).filter(Boolean);
};

const parseJson = (raw, fallback) => {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
};

async function collectAcceptance(report, connect) {
  const app = await connect(APP);
  if (!app) throw new Error("workbench UI target not found; start the packaged app with --remote-debugging-port");
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  await app.eval(`(() => { const s = document.querySelector("#layout-select"); if (!s) return "no layout select"; s.value = "simple"; s.dispatchEvent(new Event("change", { bubbles: true })); return s.value; })()`);
  await sleep(1500);
  const settings = async () => {
    let lines = rows(await app.eval("document.body.innerText"));
    if (lines.length === 0) {
      const card = await app.eval(`(() => { const el = [...document.querySelectorAll('.simple-settings-link,[role="button"],button')].find((n) => (n.innerText || "").trim().startsWith("浏览器")); if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      if (card) await app.mouse(card.x, card.y);
      await sleep(1200);
      lines = rows(await app.eval("document.body.innerText"));
    }
    return lines;
  };
  const snapshot = async () => JSON.parse(await app.eval("(async () => JSON.stringify(await window.hashiDesktop.getState()))()")).browser;

  for (const label of ["设置"]) {
    const rect = await app.eval(`(() => { const el = [...document.querySelectorAll('button,[role="button"]')].find((n) => (n.innerText || "").trim() === ${JSON.stringify(label)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (rect) await app.mouse(rect.x, rect.y);
    await sleep(1200);
  }

  const browserCard = await app.eval(`(() => { const el = [...document.querySelectorAll('button,[role="button"]')].find((n) => (n.innerText || "").includes("浏览器")); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (browserCard) await app.mouse(browserCard.x, browserCard.y);
  await sleep(1200);
  report.steps.beforeOpen = await settings();

  await app.click("#simple-browser-open, button.simple-browser-open").catch(async () => {
    const rect = await app.eval(`(() => { const el = [...document.querySelectorAll("button")].find((n) => /打开浏览器/.test(n.innerText || "")); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (rect) await app.mouse(rect.x, rect.y);
  });
  await sleep(4000);
  report.steps.afterOpen = await settings();
  report.steps.snapshotAfterOpen = await snapshot();

  const chromePage = await connect("desktop-components/renderer/browser/");
  if (!chromePage) throw new Error("browser window did not open");
  await chromePage.send("Emulation.setDeviceMetricsOverride", { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  const creating = await chromePage.eval("(() => { const el = document.querySelector('#browser-pin-new'); return !!el && el.offsetParent !== null; })()");
  report.steps.windowShowsPin = await chromePage.eval("!!document.querySelector('#browser-pin')");
  report.steps.firstRunPins = creating;
  if (creating) {
    await chromePage.typeInto("#browser-pin-new", PIN);
    await chromePage.typeInto("#browser-pin-confirm", PIN);
    await chromePage.eval("(() => { const el = [...document.querySelectorAll('button')].find((n) => /设置 PIN|Set PIN/.test(n.innerText || '')); if (el) el.click(); })()");
    await sleep(3000);
  } else if (report.steps.windowShowsPin) {
    await chromePage.typeInto("#browser-pin", PIN);
    await chromePage.click("#browser-unlock");
    await sleep(2500);
  }
  report.steps.unlocked = await chromePage.eval("(() => { const el = document.querySelector('#browser-address'); return !!el && el.offsetParent !== null; })()");
  report.steps.settingsAfterUnlock = await settings();
  report.steps.snapshotAfterUnlock = await snapshot();
  const { steps } = report;
  const navigation = await chromePage.eval(`window.WorkbenchBrowser.v1.navigate(${JSON.stringify(steps.fixture.url)})`);
  steps.navigate = { ok: navigation?.ok, error_code: navigation?.error_code };

  const readTab = async () => {
    const state = await chromePage.eval("window.WorkbenchBrowser.v1.getState()");
    const { url, title, tab_count, locked, loading, active_tab_id } = state;
    steps.tab = { url, title, tab_count, locked, loading, active_tab_id };
  };
  const deadline = Date.now() + 10_000;
  await readTab();
  while (steps.navigate.ok === true && !fixtureTabLoaded(steps) && Date.now() < deadline) {
    await sleep(150);
    await readTab();
  }
  if (!fixtureTabLoaded(steps)) return;

  report.steps.agents = await chromePage.eval("(async () => JSON.stringify(await window.WorkbenchBrowser.v1.handoffAgents()))()");
  const offered = parseJson(report.steps.agents, { ok: false, agents: [] });
  const online = (Array.isArray(offered.agents) ? offered.agents : []).filter((item) => item && item.online === true);
  const agentName = REQUESTED_AGENT || (online[0] && online[0].name) || "acceptance-agent";
  report.steps.agent = {
    requested: REQUESTED_AGENT || null,
    used: agentName,
    offered: (Array.isArray(offered.agents) ? offered.agents : []).map((item) => item && item.name).filter(Boolean),
    online: online.map((item) => item.name),
  };

  await readTab();
  if (!fixtureTabLoaded(steps)) return;
  report.steps.handoffRequest = handoffPayload(agentName);
  report.steps.handoff = parseJson(
    await chromePage.eval(`(async () => JSON.stringify(await window.WorkbenchBrowser.v1.handoffStart(${JSON.stringify(handoffPayload(agentName))})))()`),
    { ok: false, error_code: "browser_handoff_no_response" }
  );
  await sleep(2000);
  const after = JSON.parse(await chromePage.eval("(async () => JSON.stringify(await window.WorkbenchBrowser.v1.getState()))()"));
  report.steps.agentControlActive = after.agent_control_active === true;
  report.steps.liveHandoffs = after.live_handoffs.length;
  // The settings page is what a person reads, so the takeover has to be visible
  // there and not only in the browser's own state.
  report.steps.settingsAfterHandoff = await settings();
  report.steps.snapshotAfterHandoff = await snapshot();
  report.steps.descriptorPublished = report.steps.snapshotAfterHandoff.descriptorPublished === true;

}

async function main() {
  const report = { startedAt: new Date().toISOString(), steps: {} };
  const id = randomUUID();
  const fixturePath = `/acceptance/${id}`;
  const title = `Workbench browser acceptance ${id}`;
  const fixture = http.createServer((request, response) => {
    if (request.url !== fixturePath) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end(`<!doctype html><title>${title}</title><h1>${title}</h1>`);
  });
  const pages = [];
  try {
    const listening = once(fixture, "listening");
    fixture.listen(FIXTURE_PORT, "127.0.0.1");
    await listening;
    report.steps.fixture = { url: `http://127.0.0.1:${fixture.address().port}${fixturePath}`, title };
    await collectAcceptance(report, async (match) => {
      const page = await attach(match);
      if (page) pages.push(page);
      return page;
    });
    report.verdict = acceptanceVerdict(report);
    report.finishedAt = new Date().toISOString();
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = EXIT_CODE[report.verdict.outcome];
  } finally {
    for (const page of pages) page.close();
    if (fixture.listening) {
      await new Promise((resolve) => {
        fixture.close(resolve);
        fixture.closeAllConnections();
      });
    }
  }
}

module.exports = { acceptanceVerdict, handoffPayload, EXIT_CODE, TAKEOVER_TEXT };

if (require.main === module) {
  main().catch((error) => {
    console.error("acceptance failed:", error.message);
    process.exitCode = EXIT_CODE.failed;
  });
}