"use strict";

const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell } = require("electron");
function envValue(...names) {
  for (const name of names) {
    const value = String(process.env[name] || "").trim();
    if (value) return value;
  }
  return "";
}
const WORKBENCH_PROFILE_DIR = String(
  envValue("HASHI_WORKBENCH_PROFILE_DIR")
).trim();
if (WORKBENCH_PROFILE_DIR) {
  fs.mkdirSync(WORKBENCH_PROFILE_DIR, { recursive: true });
  app.setPath("userData", path.resolve(WORKBENCH_PROFILE_DIR));
  app.setPath("sessionData", path.resolve(WORKBENCH_PROFILE_DIR));
}
if (app.isPackaged && !envValue("HASHI_WORKBENCH_STATE_DIR")) {
  process.env.HASHI_WORKBENCH_STATE_DIR = path.join(app.getPath("userData"), "state");
}
if (app.isPackaged) {
  const packagedRuntimeRoot = path.join(process.resourcesPath, "workbench-runtime");
  if (!envValue("HASHI_WORKBENCH_REPOSITORY_ROOT")) {
    process.env.HASHI_WORKBENCH_REPOSITORY_ROOT = packagedRuntimeRoot;
  }
  if (!envValue("HASHI_WORKBENCH_CONTENT_ROOT")) {
    process.env.HASHI_WORKBENCH_CONTENT_ROOT = packagedRuntimeRoot;
  }
  if (!process.env.HASHI_WORKBENCH_DATA_DIR) {
    process.env.HASHI_WORKBENCH_DATA_DIR = path.join(app.getPath("userData"), "data");
  }
  if (!envValue("HASHI_WORKBENCH_AGENTS_JSON", "BRIDGE_U_AGENTS_JSON")) {
    process.env.HASHI_WORKBENCH_AGENTS_JSON = path.join(
      app.getPath("userData"),
      "state",
      "agents.json"
    );
  }
}
const {
  ChatAttachmentError,
  createChatAttachmentRegistry,
} = require("./chat_attachments.cjs");
const {
  issueSelectionProof,
  loadOrCreateSelectionSecret,
  signSelectionNotice,
} = require("./selection_proof.cjs");
const { openChatResource } = require("./chat_resource_opener.cjs");
const { createSelectionRevocationClient } = require("./selection_revocations.cjs");
const { createSelectionRelease } = require("./selection_release.cjs");
const { installQuitRevocationFinalizer, showQuitRevocationRetry } = require("./quit_revocation_finalizer.cjs");
const { installFileShareHandlers } = require("./fileshare_paths.cjs");
const { saveWorkbenchTextFile } = require("./save_text_file.cjs");
const debugLogModule = fs.existsSync(path.join(__dirname, "debug_log.cjs"))
  ? path.join(__dirname, "debug_log.cjs")
  : path.join(__dirname, "..", "debug_log.cjs");
const { createWorkbenchDebugLogger } = require(debugLogModule);

const APP_NAME = "HASHI Workbench";
const DEFAULT_WORKBENCH_URL = "http://127.0.0.1:5173/";
const DEFAULT_WORKBENCH_API_URL = "http://127.0.0.1:3001/api/config";
const DEFAULT_PACKAGED_WORKBENCH_URL = "http://127.0.0.1:3001/";
const DEFAULT_PACKAGED_WORKBENCH_API_URL = "http://127.0.0.1:3001/api/config";
const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const RETRY_INTERVAL_MS = 750;
const ATTEMPTS_PER_CYCLE = 40;
const LOCAL_PROBE_TIMEOUT_MS = 7500;
const OPEN_CHAT_RESOURCE_CHANNEL = "workbench:open-chat-resource";
const SELECT_CHAT_PATHS_CHANNEL = "workbench:select-chat-paths";
const DROP_CHAT_PATHS_CHANNEL = "workbench:drop-chat-paths";
const RESOLVE_CHAT_PATHS_CHANNEL = "workbench:resolve-chat-paths";
const RELEASE_CHAT_PATHS_CHANNEL = "workbench:release-chat-paths";
const SAVE_TEXT_FILE_CHANNEL = "workbench:save-text-file";
const WORKBENCH_ICON_FILENAME = "hashi-workbench-icon.ico";
const WORKBENCH_DEVELOPER_APP_USER_MODEL_ID = "Hashi.Workbench.Developer";
const WORKBENCH_DEVELOPER_LAUNCHER = "Start-HashiWorkbench.ps1";
const WORKBENCH_MINIMUM_WIDTH = 560;
const ELECTRON_IDENTITY_PATH = String(
  envValue("HASHI_WORKBENCH_ELECTRON_IDENTITY")
).trim();

let mainWindow = null;
let desktopFeatures = null;
let presenceBridge = null;
let mediaLifecycle = null;
let splashWindow = null;
let connectionCycle = 0;
let launcherStateTimer = null;
let observedLaunchId = "";
let observedLauncherUpdate = "";
let resourceHandlerInstalled = false;
let ipcObservationInstalled = false;
let startupPresentation = {
  progress: 8,
  ceiling: 18,
  label: "Preparing your Workbench...",
  phase: "starting",
};
const debugLog = createWorkbenchDebugLogger("workbench-electron");
// The native picker is the only boundary that can open the operating system
// dialog, so it is also the boundary that authorises a fixed-copy capture. The
// proof is signed with a secret shared with the Workbench server through a
// 0600 file in the Workbench state directory.
let chatSelectionSecret = null;
let selectionRevocations = null;
let selectionRelease = null;
let selectionRevocationRetryTimer = null;

function workbenchStateDir() {
  return envValue("HASHI_WORKBENCH_STATE_DIR") || path.join(app.getPath("userData"), "state");
}

function chatPathSelectionSecret() {
  if (!chatSelectionSecret) {
    chatSelectionSecret = loadOrCreateSelectionSecret(workbenchStateDir()).secret;
  }
  return chatSelectionSecret;
}
const chatAttachmentRegistry = createChatAttachmentRegistry({
  nativeImage,
  issueProof: (record) => issueSelectionProof(chatPathSelectionSecret(), record),
});

function runtimeIdentity() {
  return {
    schema_version: 1,
    component: "workbench_electron",
    pid: process.pid,
    repo_root: envValue("HASHI_WORKBENCH_REPOSITORY_ROOT"),
    source_commit: envValue("HASHI_WORKBENCH_SOURCE_COMMIT"),
    source_branch: envValue("HASHI_WORKBENCH_SOURCE_BRANCH"),
    run_id: envValue("HASHI_WORKBENCH_RUN_ID"),
    started_at: new Date().toISOString(),
  };
}

function publishRuntimeIdentity() {
  if (!ELECTRON_IDENTITY_PATH) return;
  const directory = path.dirname(ELECTRON_IDENTITY_PATH);
  const temporary = `${ELECTRON_IDENTITY_PATH}.${process.pid}.tmp`;
  fs.mkdirSync(directory, { recursive: true });
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(runtimeIdentity())}\n`, "utf8");
    fs.renameSync(temporary, ELECTRON_IDENTITY_PATH);
  } finally {
    try { fs.rmSync(temporary, { force: true }); }
    catch (_error) { /* The identity was promoted or cleanup happens next start. */ }
  }
}

function clearRuntimeIdentity() {
  if (!ELECTRON_IDENTITY_PATH) return;
  try {
    const identity = JSON.parse(fs.readFileSync(ELECTRON_IDENTITY_PATH, "utf8"));
    if (Number(identity.pid) === process.pid) fs.rmSync(ELECTRON_IDENTITY_PATH, { force: true });
  } catch (_error) {
    // Missing, stale, or partially written identity is handled by the launcher.
  }
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function log(level, event, details = {}) {
  const severity = level === "ERROR" ? "error" : level === "WARNING" ? "warning" : "info";
  debugLog.record(event, details, { severity, content: details });
  const writer = level === "ERROR" ? console.error : level === "WARNING" ? console.warn : console.info;
  writer(`[hashi-workbench] ${event}`, debugLog.safe(details));
}

function installIpcObservation() {
  if (ipcObservationInstalled) return;
  ipcObservationInstalled = true;
  const originalHandle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) => originalHandle(channel, async (event, ...args) => {
    const started = process.hrtime.bigint();
    const senderId = Number(event?.sender?.id || 0);
    log("INFO", "ipc.invocation.started", {
      channel: String(channel || "").slice(0, 160),
      sender_id: senderId,
      argument_count: args.length,
    });
    try {
      const result = await listener(event, ...args);
      const errorCode = result && typeof result === "object" ? result.error_code : null;
      log(errorCode ? "WARNING" : "INFO", "ipc.invocation.completed", {
        channel: String(channel || "").slice(0, 160),
        sender_id: senderId,
        ok: !(result && typeof result === "object" && result.ok === false),
        error_code: errorCode || null,
        duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
      });
      return result;
    } catch (error) {
      log("ERROR", "ipc.invocation.failed", {
        channel: String(channel || "").slice(0, 160),
        sender_id: senderId,
        exception_type: error?.constructor?.name || "Error",
        error_code: String(error?.code || "ipc_handler_failed").slice(0, 120),
        duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
      });
      throw error;
    }
  });
}

function resolveLocalUrl(rawValue, fallback, label) {
  const candidate = String(rawValue || fallback).trim();
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" || !ALLOWED_HOSTS.has(parsed.hostname)) {
      throw new Error("only a local HTTP URL is allowed");
    }
    parsed.pathname = parsed.pathname || "/";
    return parsed;
  } catch (error) {
    log("ERROR", `configuration.invalid_${label}_url`, {
      reason: String(error.message || error).slice(0, 180),
    });
    return new URL(fallback);
  }
}

function resolveWorkbenchUrl(rawValue = envValue("HASHI_WORKBENCH_URL")) {
  return resolveLocalUrl(
    rawValue,
    app.isPackaged ? DEFAULT_PACKAGED_WORKBENCH_URL : DEFAULT_WORKBENCH_URL,
    "workbench"
  );
}

function resolveWorkbenchApiUrl(rawValue = envValue("HASHI_WORKBENCH_API_URL")) {
  const target = resolveLocalUrl(
    rawValue,
    app.isPackaged ? DEFAULT_PACKAGED_WORKBENCH_API_URL : DEFAULT_WORKBENCH_API_URL,
    "workbench_api"
  );
  if (target.pathname === "/api/config") target.searchParams.set("local_only", "1");
  return target;
}

// A released native selection must stop authorising a fixed-copy capture even
// if the browser kept the old selection record. The notice is signed with the
// same local secret the server verifies, so the browser cannot revoke or
// un-revoke anything itself. A release only counts once the Workbench service
// has confirmed (and durably recorded) the revocation; until then the IDs stay
// queued on disk and are retried, including after a restart.
function chatPathRevocationClient() {
  if (!selectionRevocations) {
    selectionRevocations = createSelectionRevocationClient({
      filePath: path.join(workbenchStateDir(), "path-selection-revocations-pending.json"),
      post: async (ids, { timeoutMs = 4000 } = {}) => {
        const target = new URL("/api/chat/drafts/path-selection-revocations", resolveWorkbenchApiUrl());
        const signature = signSelectionNotice(chatPathSelectionSecret(), "revoke_selections", ids);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.max(250, Number(timeoutMs) || 4000));
        try {
          const response = await fetch(target.href, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
            body: JSON.stringify({ attachment_ids: ids, signature }),
            signal: controller.signal,
          });
          return { ok: response.ok, status: response.status };
        } finally {
          clearTimeout(timer);
        }
      },
      log: (level, event, details) => log(level, event, details),
    });
  }
  return selectionRevocations;
}

function scheduleSelectionRevocationRetry() {
  if (selectionRevocationRetryTimer) return;
  selectionRevocationRetryTimer = setTimeout(() => {
    selectionRevocationRetryTimer = null;
    void flushPendingSelectionRevocations();
  }, 15_000);
  if (typeof selectionRevocationRetryTimer?.unref === "function") selectionRevocationRetryTimer.unref();
}

function chatPathSelectionRelease() {
  if (!selectionRelease) {
    selectionRelease = createSelectionRelease({
      registry: chatAttachmentRegistry,
      revocations: chatPathRevocationClient(),
      log: (level, event, details) => log(level, event, details),
      onUnconfirmed: () => scheduleSelectionRevocationRetry(),
    });
  }
  return selectionRelease;
}

// Returns true only when every queued revocation is confirmed by the service.
async function flushPendingSelectionRevocations({ timeoutMs = 4000 } = {}) {
  let client;
  try {
    client = chatPathRevocationClient();
  } catch (error) {
    log("WARNING", "chat_path.revocation_queue_unavailable", { exception_type: error?.constructor?.name || "Error" });
    return false;
  }
  if (!client.pendingCount) return true;
  const result = await client.flush({ timeoutMs });
  if (!result.confirmed) scheduleSelectionRevocationRetry();
  return result.confirmed === true;
}

function persistRetainedSelectionRevocations() {
  const result = selectionRevocations?.persistRetained() ?? { persisted: 0, retained: 0 };
  if (result.retained > 0) log("WARNING", "chat_path.revocation_exit_deferred", { retained: result.retained });
  if (result.persisted > 0) log("INFO", "chat_path.revocation_persisted_at_exit", { count: result.persisted });
  return result;
}

async function revokeReleasedSelections(attachmentIds) {
  const ids = [...new Set((Array.isArray(attachmentIds) ? attachmentIds : [])
    .map((value) => String(value || "").trim())
    .filter(Boolean))].sort();
  if (!ids.length) return true;
  try {
    chatPathRevocationClient().enqueue(ids);
  } catch (error) {
    log("WARNING", "chat_path.revocation_enqueue_failed", { exception_type: error?.constructor?.name || "Error", count: ids.length });
    // The queue is not writable right now; keep retrying rather than dropping
    // the revocations this call was meant to deliver.
    scheduleSelectionRevocationRetry();
    return false;
  }
  return flushPendingSelectionRevocations();
}

function resolveBridgeHealthUrl(rawValue = process.env.BRIDGE_U_API) {
  if (!String(rawValue || "").trim()) return null;
  const bridge = resolveLocalUrl(rawValue, "http://127.0.0.1:18800/", "bridge");
  return new URL("/api/health", bridge);
}

function activeWorkbenchAppUserModelId() {
  const configured = String(
    envValue("HASHI_WORKBENCH_APP_USER_MODEL_ID")
  ).trim();
  if (configured && /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u.test(configured)) return configured;
  return WORKBENCH_DEVELOPER_APP_USER_MODEL_ID;
}

function activeWorkbenchToastActivatorClsid() {
  const configured = String(
    envValue("HASHI_WORKBENCH_TOAST_ACTIVATOR_CLSID")
  ).trim();
  if (!configured) return "";
  if (!/^\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[1-5][0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}\}$/u.test(configured)) {
    throw new Error("invalid HASHI_WORKBENCH_TOAST_ACTIVATOR_CLSID release identity");
  }
  return configured;
}

async function startPackagedWorkbenchServer() {
  if (!app.isPackaged) return;
  const serverBundle = path.join(__dirname, "server-bundle.mjs");
  const uiDirectory = path.join(__dirname, "ui");
  const kasumiDirectory = path.join(__dirname, "kasumi-app");
  for (const required of [serverBundle, path.join(uiDirectory, "index.html"), path.join(kasumiDirectory, "index.html")]) {
    if (!fs.existsSync(required)) throw new Error(`packaged Workbench asset missing: ${required}`);
  }
  const uiTarget = resolveWorkbenchUrl();
  const apiTarget = resolveWorkbenchApiUrl();
  if (uiTarget.origin !== apiTarget.origin) throw new Error("packaged Workbench UI and API must share one local origin");
  if (process.env.HASHI_WORKBENCH_USE_EXISTING_SERVICE === "1") {
    log("INFO", "packaged_server.existing_service", { origin: uiTarget.origin });
    return;
  }
  process.env.PORT = uiTarget.port;
  process.env.HASHI_WORKBENCH_UI_DIR = uiDirectory;
  process.env.HASHI_WORKBENCH_KASUMI_APP_DIR = kasumiDirectory;
  const started = process.hrtime.bigint();
  log("INFO", "packaged_server.import_started", { bundle: "server-bundle.mjs" });
  await import(pathToFileURL(serverBundle).href);
  log("INFO", "packaged_server.import_completed", {
    duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
  });
}

function iconPath() {
  const runtimeResource = path.join(process.resourcesPath, WORKBENCH_ICON_FILENAME);
  const packaged = path.join(__dirname, "icon.ico");
  if (fs.existsSync(runtimeResource)) return runtimeResource;
  if (fs.existsSync(packaged)) return packaged;
  return undefined;
}

function isDeveloperSourceRuntime() {
  return !app.isPackaged || envValue("HASHI_WORKBENCH_RUNTIME_CLASS") === "developer_source";
}

function quoteWindowsCommandArgument(value) {
  return `"${String(value || "").replaceAll('"', '\\"')}"`;
}

function developerRelaunchCommand() {
  const windowsRoot = String(process.env.SystemRoot || process.env.WINDIR || "C:\\Windows").trim();
  const powershell = path.join(windowsRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const launcher = path.join(__dirname, WORKBENCH_DEVELOPER_LAUNCHER);
  if (launcher && fs.existsSync(powershell) && fs.existsSync(launcher)) {
    return [
      quoteWindowsCommandArgument(powershell), "-NoProfile", "-WindowStyle Hidden", "-ExecutionPolicy Bypass",
      "-File", quoteWindowsCommandArgument(launcher),
    ].join(" ");
  }
  return [quoteWindowsCommandArgument(process.execPath), quoteWindowsCommandArgument(path.resolve(__dirname, ".."))].join(" ");
}

function applyDeveloperTaskbarIdentity(window) {
  if (process.platform !== "win32" || !isDeveloperSourceRuntime() || !window || window.isDestroyed()) return;
  const icon = iconPath();
  const relaunchCommand = developerRelaunchCommand();
  try { if (icon && typeof window.setIcon === "function") window.setIcon(icon); } catch (_error) { /* non-fatal */ }
  try {
    if (icon && typeof window.setAppDetails === "function") {
      window.setAppDetails({
        appId: WORKBENCH_DEVELOPER_APP_USER_MODEL_ID,
        appIconPath: icon,
        appIconIndex: 0,
        relaunchDisplayName: APP_NAME,
        relaunchCommand,
      });
      log("INFO", "taskbar.identity_applied", {
        app_user_model_id: WORKBENCH_DEVELOPER_APP_USER_MODEL_ID,
        icon_path: icon,
        relaunch_via_stable_launcher: relaunchCommand.includes(WORKBENCH_DEVELOPER_LAUNCHER),
      });
    }
  } catch (error) {
    log("WARNING", "taskbar.identity_failed", {
      app_user_model_id: WORKBENCH_DEVELOPER_APP_USER_MODEL_ID,
      reason: String(error && (error.message || error)).slice(0, 180),
    });
  }
}

async function fetchLocal(target, { json = false } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), LOCAL_PROBE_TIMEOUT_MS);
  const started = process.hrtime.bigint();
  try {
    const response = await fetch(target.href, { method: "GET", cache: "no-store", signal: controller.signal });
    const duration = Number(process.hrtime.bigint() - started) / 1e6;
    if (!response.ok) {
      log("WARNING", "local_probe.completed", { path: target.pathname, status: response.status, ok: false, duration_ms: duration });
      return { ok: false, data: null };
    }
    const data = json ? await response.json() : null;
    log("INFO", "local_probe.completed", { path: target.pathname, status: response.status, ok: true, duration_ms: duration });
    return { ok: true, data };
  } catch (error) {
    log("WARNING", "local_probe.failed", {
      path: target.pathname,
      exception_type: error?.constructor?.name || "Error",
      duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
    });
    return { ok: false, data: null };
  } finally { clearTimeout(timeout); }
}

async function endpointReady(target) { return (await fetchLocal(target)).ok; }
function isInternalUrl(value, target) {
  try { return new URL(value).origin === target.origin; } catch (_error) { return false; }
}
function openExternalSafely(value) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return;
    shell.openExternal(parsed.href).catch((error) => {
      log("WARNING", "navigation.external_open_failed", { reason: String(error.message || error).slice(0, 180) });
    });
  } catch (_error) { /* Invalid navigation requests are denied. */ }
}

function installResourceHandler() {
  if (resourceHandlerInstalled) return;
  resourceHandlerInstalled = true;
  installFileShareHandlers({ ipcMain, dialog, electronShell:shell, getWindow:()=>mainWindow });
  ipcMain.handle(OPEN_CHAT_RESOURCE_CHANNEL, async (event, payload) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      return { ok: false, error_code: "resource_sender_untrusted" };
    }
    const result = await openChatResource(payload, { electronShell: shell });
    if (!result.ok) log("WARNING", "chat_resource.open_failed", { error_code: result.error_code, exception_type: result.exception_type || "Error" });
    else log("INFO", "chat_resource.opened", { kind: result.kind });
    return result;
  });
  ipcMain.handle(SELECT_CHAT_PATHS_CHANNEL, async (event, options) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return { ok: false, error_code: "attachment_sender_untrusted" };
    const kind = options?.kind ?? "file";
    if (kind !== "file" && kind !== "folder" && kind !== "snapshot") return { ok: false, error_code: "attachment_kind_invalid" };
    log("INFO", "chat_path.selection_started", { mode: "native_path_direction", kind });
    const pickFolder = kind === "folder";
    const label = (value, fallback) => typeof value === "string" && value.trim() ? value.trim().slice(0, 120) : fallback;
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: label(options?.title, pickFolder ? "Add a folder" : "Add files"),
      buttonLabel: label(options?.buttonLabel, "Attach"),
      properties: pickFolder ? ["openDirectory", "dontAddToRecent"] : ["openFile", "multiSelections", "dontAddToRecent"],
    });
    if (picked.canceled || !Array.isArray(picked.filePaths) || !picked.filePaths.length) return { ok: false, error_code: "user_cancelled" };
    return registerChatPaths(picked.filePaths, event.sender.id, "picker", {
      referenceMode: kind === "snapshot" ? "snapshot" : "live",
      usageScope: typeof options?.usageScope === "string" ? options.usageScope : "",
    });
  });
  ipcMain.handle(DROP_CHAT_PATHS_CHANNEL, (event, paths) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return { ok: false, error_code: "attachment_sender_untrusted" };
    if (!Array.isArray(paths) || !paths.length || paths.some((value) => typeof value !== "string" || !value.trim() || !path.isAbsolute(value))) {
      return { ok: false, error_code: "attachment_path_invalid" };
    }
    return registerChatPaths(paths, event.sender.id, "drop", { referenceMode: "live" });
  });
  function registerChatPaths(paths, ownerId, source, selectionOptions = {}) {
    try {
      const attachments = chatAttachmentRegistry.register(paths, ownerId, selectionOptions);
      log("INFO", "chat_path.selection_completed", {
        source,
        attachment_count: attachments.length,
        folder_count: attachments.filter((item) => item.is_dir).length,
      });
      return { ok: true, attachments, limits: chatAttachmentRegistry.limits };
    } catch (error) {
      const errorCode = error instanceof ChatAttachmentError ? error.code : "attachment_selection_failed";
      log("WARNING", "chat_path.selection_failed", { error_code: errorCode, exception_type: error?.constructor?.name || "Error" });
      return {
        ok: false,
        error_code: errorCode,
        error: error instanceof ChatAttachmentError ? error.message : "The selected path could not be attached.",
      };
    }
  }
  ipcMain.handle(RESOLVE_CHAT_PATHS_CHANNEL, (event, attachmentIds) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return { ok: false, error_code: "attachment_sender_untrusted" };
    try {
      const attachments = chatAttachmentRegistry.resolve(attachmentIds, event.sender.id);
      log("INFO", "chat_path.grants_resolved", {
        attachment_count: attachments.length,
        folder_count: attachments.filter((item) => item.is_dir).length,
      });
      return { ok: true, attachments };
    } catch (error) {
      const errorCode = error instanceof ChatAttachmentError ? error.code : "attachment_validation_failed";
      log("WARNING", "chat_path.grants_failed", { error_code: errorCode, exception_type: error?.constructor?.name || "Error" });
      return { ok: false, error_code: errorCode };
    }
  });
  ipcMain.handle(RELEASE_CHAT_PATHS_CHANNEL, async (event, attachmentIds) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return { ok: false, error_code: "attachment_sender_untrusted" };
    // The pending revocation is written durably before the local grant is
    // dropped; `revoked` only counts IDs the service actually confirmed.
    return chatPathSelectionRelease().release(attachmentIds, event.sender.id);
  });
  ipcMain.handle(SAVE_TEXT_FILE_CHANNEL, async (event, payload) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return { ok: false, error_code: "save_sender_untrusted" };
    try {
      const result = await saveWorkbenchTextFile(payload, { parentWindow: mainWindow, electronDialog: dialog });
      log(result.ok ? "INFO" : "WARNING", "export.save_dialog_completed", {
        result: result.ok ? (result.canceled ? "canceled" : "saved") : result.error_code,
        kind: result.kind || "unknown",
        bytes: Number(result.bytes) || 0,
      });
      return result;
    } catch (error) {
      log("WARNING", "export.save_dialog_failed", { exception_type: error?.constructor?.name || "Error" });
      return { ok: false, error_code: "save_write_failed" };
    }
  });
}

function normalizeStartupProgress(progress, ceiling) {
  const checkpoint = Math.max(8, Math.min(100, Number(progress) || 8));
  return { progress: checkpoint, ceiling: Math.max(checkpoint, Math.min(100, Number(ceiling) || checkpoint)) };
}

function updateSplash(progress, ceiling, label, phase = "starting") {
  const normalized = normalizeStartupProgress(progress, ceiling);
  startupPresentation = {
    progress: Math.max(startupPresentation.progress, normalized.progress),
    ceiling: Math.max(startupPresentation.ceiling, normalized.ceiling),
    label: String(label || startupPresentation.label).slice(0, 120),
    phase: phase === "error" ? "error" : "starting",
  };
  if (!splashWindow || splashWindow.isDestroyed()) return;
  const payload = JSON.stringify(startupPresentation);
  splashWindow.webContents.executeJavaScript(
    `window.HashiWorkbenchStartup?.setStage(${payload})`, true
  ).catch((error) => log("WARNING", "startup.stage_render_failed", { exception_type: error?.constructor?.name || "Error" }));
}

function launcherStatePath() {
  const candidate = envValue("HASHI_WORKBENCH_STARTUP_STATE");
  if (!candidate || !path.isAbsolute(candidate)) return null;
  return path.resolve(candidate);
}

function readLauncherState() {
  const candidate = launcherStatePath();
  if (!candidate) return null;
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile() || stat.size < 2 || stat.size > 32768) return null;
    const value = JSON.parse(fs.readFileSync(candidate, "utf8"));
    if (Number(value.schema_version) !== 1 || !value.launch_id) return null;
    const updated = Date.parse(String(value.updated_at || ""));
    if (!Number.isFinite(updated) || Date.now() - updated > 15 * 60 * 1000) return null;
    return value;
  } catch (_error) { return null; }
}

function applyLauncherState(state) {
  if (!state || typeof state !== "object") return;
  const launchId = String(state.launch_id || "").slice(0, 80);
  const updatedAt = String(state.updated_at || "").slice(0, 80);
  if (!launchId || (launchId === observedLaunchId && updatedAt === observedLauncherUpdate)) return;
  if (observedLaunchId && launchId !== observedLaunchId && splashWindow && !splashWindow.isDestroyed()) {
    startupPresentation = { progress: 8, ceiling: 18, label: "Preparing your Workbench...", phase: "starting" };
  }
  observedLaunchId = launchId;
  observedLauncherUpdate = updatedAt;
  const isError = String(state.status || "") === "error";
  updateSplash(state.progress, state.ceiling, state.message || "Preparing your Workbench...", isError ? "error" : "starting");
  log(isError ? "ERROR" : "INFO", "startup.launcher_stage", {
    launch_id: launchId,
    stage: String(state.stage || "unknown").slice(0, 80),
    progress: Number(state.progress || 0),
    status: String(state.status || "starting").slice(0, 24),
  });
}

function startLauncherStateMonitor() {
  applyLauncherState(readLauncherState());
  stopLauncherStateMonitor();
  launcherStateTimer = setInterval(() => applyLauncherState(readLauncherState()), 180);
  if (typeof launcherStateTimer.unref === "function") launcherStateTimer.unref();
}

function stopLauncherStateMonitor() {
  if (launcherStateTimer) clearInterval(launcherStateTimer);
  launcherStateTimer = null;
}

function createSplashWindow() {
  const page = path.join(__dirname, "startup.html");
  const allowedUrl = pathToFileURL(page).href;
  const window = new BrowserWindow({
    width: 440, height: 170, show: false, title: APP_NAME, icon: iconPath(), frame: false,
    transparent: true, backgroundColor: "#00000000", alwaysOnTop: true, skipTaskbar: true,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
    focusable: false, hasShadow: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools: false },
  });
  splashWindow = window;
  window.setAlwaysOnTop(true, "floating");
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => { if (String(url || "") !== allowedUrl) event.preventDefault(); });
  window.webContents.on("did-finish-load", () => {
    log("INFO", "startup.presentation_loaded");
    updateSplash(startupPresentation.progress, startupPresentation.ceiling, startupPresentation.label, startupPresentation.phase);
  });
  window.once("ready-to-show", () => { if (!window.isDestroyed()) window.showInactive(); });
  window.on("closed", () => {
    if (splashWindow === window) splashWindow = null;
    stopLauncherStateMonitor();
  });
  window.loadFile(page, { query: { starting: startupPresentation.label } }).catch((error) => {
    log("ERROR", "startup.presentation_failed", { reason: String(error.message || error).slice(0, 240) });
  });
  return window;
}

async function finishStartupSurface() {
  updateSplash(100, 100, "Workbench is ready.");
  await delay(180);
  if (!splashWindow || splashWindow.isDestroyed()) {
    stopLauncherStateMonitor();
    return;
  }
  splashWindow.webContents.executeJavaScript(
    "window.HashiWorkbenchStartup?.leave()", true
  ).catch((error) => log("WARNING", "startup.leave_animation_failed", { exception_type: error?.constructor?.name || "Error" }));
  await delay(350);
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.destroy();
  stopLauncherStateMonitor();
}

function configureMainWindow(window, target) {
  const attachmentOwnerId = window.webContents.id;
  let loadStartedAt = null;
  try {
    const icon = iconPath();
    if (icon && typeof window.setIcon === "function") window.setIcon(icon);
  } catch (_error) { /* non-fatal */ }

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (!isInternalUrl(url, target)) openExternalSafely(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (isInternalUrl(url, target)) return;
    event.preventDefault();
    openExternalSafely(url);
    log("WARNING", "navigation.blocked", { protocol: (() => {
      try { return new URL(url).protocol; } catch (_error) { return "invalid"; }
    })() });
  });
  window.webContents.on("did-start-loading", () => {
    loadStartedAt = process.hrtime.bigint();
    log("INFO", "renderer.loading_started", { web_contents_id: window.webContents.id });
  });
  window.webContents.on("dom-ready", () => {
    log("INFO", "renderer.dom_ready", {
      web_contents_id: window.webContents.id,
      duration_ms: loadStartedAt ? Number(process.hrtime.bigint() - loadStartedAt) / 1e6 : null,
    });
  });
  window.webContents.on("did-finish-load", () => {
    log("INFO", "renderer.loading_finished", {
      web_contents_id: window.webContents.id,
      duration_ms: loadStartedAt ? Number(process.hrtime.bigint() - loadStartedAt) / 1e6 : null,
    });
  });
  window.webContents.on("did-stop-loading", () => {
    log("INFO", "renderer.loading_stopped", {
      web_contents_id: window.webContents.id,
      duration_ms: loadStartedAt ? Number(process.hrtime.bigint() - loadStartedAt) / 1e6 : null,
    });
    loadStartedAt = null;
  });
  window.webContents.on("did-fail-load", (_event, code, description, validatedUrl, isMainFrame) => {
    if (!isMainFrame) return;
    log("ERROR", "renderer.load_failed", {
      code,
      description: String(description || "").slice(0, 180),
      internal: isInternalUrl(validatedUrl, target),
      duration_ms: loadStartedAt ? Number(process.hrtime.bigint() - loadStartedAt) / 1e6 : null,
    });
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    log("ERROR", "renderer.process_gone", { reason: details.reason, exitCode: details.exitCode });
  });
  window.on("unresponsive", () => log("ERROR", "window.unresponsive", { web_contents_id: window.webContents.id }));
  window.on("responsive", () => log("INFO", "window.responsive", { web_contents_id: window.webContents.id }));
  window.on("focus", () => log("INFO", "window.focused", { web_contents_id: window.webContents.id }));
  window.on("blur", () => log("INFO", "window.blurred", { web_contents_id: window.webContents.id }));
  window.on("minimize", () => log("INFO", "window.minimized", { web_contents_id: window.webContents.id }));
  window.on("restore", () => log("INFO", "window.restored", { web_contents_id: window.webContents.id }));
  window.on("closed", () => {
    // Queue the durable revocation before the grants disappear with the window.
    // When the queue cannot be written the grants still go (a reused renderer id
    // must not inherit them), but the revoked IDs are kept for retry and the
    // state stays unconfirmed until the service answers.
    const { released, retained, durable } = chatPathSelectionRelease().releaseOwner(attachmentOwnerId);
    if (!durable) {
      log("WARNING", "chat_path.revocation_retained_in_memory", { retained });
      scheduleSelectionRevocationRetry();
    }
    if (released.length) void revokeReleasedSelections(released);
    mainWindow = null;
    log("INFO", "window.closed", { web_contents_id: attachmentOwnerId });
  });
}

function createMainWindow(target) {
  const window = new BrowserWindow({
    width: 1480, height: 920, minWidth: WORKBENCH_MINIMUM_WIDTH, minHeight: 680,
    show: false, title: APP_NAME, autoHideMenuBar: true, backgroundColor: "#0d1017", icon: iconPath(),
    webPreferences: {
      contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      preload: path.join(__dirname, "preload.cjs"),
      additionalArguments: [
        `--hashi-workbench-system-languages=${encodeURIComponent(JSON.stringify(app.getPreferredSystemLanguages()))}`,
      ],
      devTools: envValue("HASHI_WORKBENCH_DEVTOOLS") === "1",
    },
  });
  mainWindow = window;
  applyDeveloperTaskbarIdentity(window);
  configureMainWindow(window, target);
  return window;
}

async function connectToWorkbench(window, target) {
  connectionCycle += 1;
  const cycle = connectionCycle;
  const apiTarget = resolveWorkbenchApiUrl();
  const bridgeTarget = resolveBridgeHealthUrl();
  const expectedBridge = process.env.HASHI_WORKBENCH_USE_EXISTING_SERVICE === "1"
    ? ""
    : String(process.env.BRIDGE_U_API || "").replace(/\/$/, "");
  log("INFO", "connection.wait_started", { origin: target.origin, cycle });
  updateSplash(26, 40, "Starting local AI services...");

  // Bridge health is presentational and must not block startup. Probe it once
  // per cycle so retry attempts do not stack overlapping health checks.
  let bridgeReady = !bridgeTarget;
  if (bridgeTarget) {
    endpointReady(bridgeTarget)
      .then((ready) => { bridgeReady = ready; })
      .catch(() => { bridgeReady = false; });
  }

  for (let attempt = 1; attempt <= ATTEMPTS_PER_CYCLE; attempt += 1) {
    if (!window || window.isDestroyed()) return;
    const attemptStarted = process.hrtime.bigint();
    const [api, uiReady] = await Promise.all([
      fetchLocal(apiTarget, { json: true }),
      endpointReady(target),
    ]);
    const configuredBridge = String(api.data && api.data.bridgeUApi || "").replace(/\/$/, "");
    const apiBound = api.ok && (!expectedBridge || configuredBridge === expectedBridge);
    const surfaceReady = apiBound && uiReady;
    log(surfaceReady ? "INFO" : "WARNING", "connection.attempt_completed", {
      cycle,
      attempt,
      api_ready: apiBound,
      bridge_ready: bridgeReady,
      ui_ready: uiReady,
      duration_ms: Number(process.hrtime.bigint() - attemptStarted) / 1e6,
    });

    if (apiBound) updateSplash(52, 66, "Local services are ready...");
    if (apiBound && bridgeReady) updateSplash(68, 80, "Connecting your AI workspace...");
    if (surfaceReady) {
      updateSplash(84, 95, bridgeReady ? "Restoring your Workbench..." : "Opening Workbench with local services...");
      log("INFO", "connection.ready", { origin: target.origin, attempt, cycle, bridge_ready: bridgeReady });
      try {
        const loadStarted = process.hrtime.bigint();
        await window.loadURL(target.href);
        log("INFO", "window.loaded", {
          origin: target.origin,
          duration_ms: Number(process.hrtime.bigint() - loadStarted) / 1e6,
        });
        if (!window.isDestroyed()) { window.show(); window.focus(); }
        await finishStartupSurface();
        return;
      } catch (error) {
        log("ERROR", "window.load_failed", { reason: String(error.message || error).slice(0, 240) });
        updateSplash(84, 92, "Workbench is taking longer than expected...");
        await delay(RETRY_INTERVAL_MS);
        continue;
      }
    }
    if (attempt === 10) updateSplash(38, 54, "Starting local AI services...");
    if (attempt === 24) updateSplash(46, 62, "Still preparing your Workbench...");
    await delay(RETRY_INTERVAL_MS);
  }

  log("WARNING", "connection.slow", { origin: target.origin, cycle });
  updateSplash(86, 93, "Workbench is taking longer than expected...");
  setTimeout(() => connectToWorkbench(window, target), 2500);
}

async function createApplicationWindows() {
  const target = resolveWorkbenchUrl();
  createSplashWindow();
  startLauncherStateMonitor();
  const window = createMainWindow(target);
  await connectToWorkbench(window, target);
  return window;
}

function showExistingSurface() {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible() && desktopFeatures) {
    desktopFeatures.showExisting(); return "workbench";
  }
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return "workbench";
  }
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.showInactive();
    return "startup";
  }
  return "none";
}

if (process.platform === "win32") {
  app.setAppUserModelId(activeWorkbenchAppUserModelId());
  const toastActivatorClsid = activeWorkbenchToastActivatorClsid();
  if (toastActivatorClsid) app.setToastActivatorCLSID(toastActivatorClsid);
}

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const surface = showExistingSurface();
    log("INFO", "window.focused_from_second_instance", { surface });
  });

  app.whenReady().then(async () => {
    app.setName(APP_NAME);
    Menu.setApplicationMenu(null);
    installIpcObservation();
    installResourceHandler();
    publishRuntimeIdentity();
    log("INFO", "application.ready", {
      packaged: app.isPackaged,
      electron: process.versions.electron,
      ...runtimeIdentity(),
    });
    await startPackagedWorkbenchServer();
    // Retry releases that were never confirmed, including ones left over from
    // a previous run: the server keeps the revocation fact, the queue keeps the
    // obligation to deliver it.
    void flushPendingSelectionRevocations();
    try {
      desktopFeatures = require("./desktop/host.cjs").installDesktopFeatures({
        electron: require("electron"), getMainWindow: () => mainWindow,
        appOrigin: resolveWorkbenchUrl().origin, apiOrigin: resolveWorkbenchApiUrl().origin,
        iconPath: iconPath(), logger: console,
      });
    } catch (error) {
      log("ERROR", "desktop_features.unavailable", { reason: String(error.message || error).slice(0, 240) });
    }
    try {
      mediaLifecycle = require('./media_lifecycle.cjs').installMediaLifecycle({
        ipcMain, powerMonitor: require('electron').powerMonitor, app, getWindow: () => mainWindow,
        origin: resolveWorkbenchUrl().origin, getMedia: () => presenceBridge?.media?.(),
      });
    } catch (error) {
      log("ERROR", "media_lifecycle.unavailable", { reason: String(error.message || error).slice(0, 240) });
    }
    try {
      presenceBridge = require('./presence_bridge.cjs').installPresenceBridge({
        ipcMain, getWindow: () => mainWindow, origin: resolveWorkbenchUrl().origin,
        showWindow: () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.restore(); mainWindow.show(); mainWindow.focus(); } },
        onState: () => mediaLifecycle?.mediaChanged(),
      });
    } catch (error) {
      log("ERROR", "presence_bridge.unavailable", { reason: String(error.message || error).slice(0, 240) });
    }
    await createApplicationWindows();
  }).catch((error) => {
    log("ERROR", "application.start_failed", { reason: String(error.stack || error).slice(0, 1200) });
    debugLog.flushSync();
    app.quit();
  });

  let quitCleanupDone = false;
  app.on("activate", () => {
    if (quitCleanupDone) return;
    log("INFO", "application.activate", { window_count: BrowserWindow.getAllWindows().length });
    if (BrowserWindow.getAllWindows().length === 0) createApplicationWindows();
    else showExistingSurface();
  });
  app.on("window-all-closed", () => {
    const resident = desktopFeatures?.isResident?.() === true;
    log("INFO", "application.window_all_closed", { resident });
    if (!resident) app.quit();
  });
  app.on("before-quit", (event) => {
    if (quitCleanupDone || mediaLifecycle?.beforeQuit(event) === false) return;
    quitCleanupDone = true;
    mediaLifecycle?.dispose();
    presenceBridge?.dispose();
    desktopFeatures?.beforeQuit();
    log("INFO", "application.before_quit", { logger: debugLog.health?.() || null });
    stopLauncherStateMonitor();
    clearRuntimeIdentity();
    debugLog.flushSync();
  });
  installQuitRevocationFinalizer({
    app,
    persistRetained: persistRetainedSelectionRevocations,
    flush: flushPendingSelectionRevocations,
    waitForRetry: () => showQuitRevocationRetry(dialog, desktopFeatures?.getLanguage?.() ?? app.getLocale()),
    log,
  });
  app.on("child-process-gone", (_event, details) => {
    log("ERROR", "application.child_process_gone", {
      type: details.type,
      reason: details.reason,
      exitCode: details.exitCode,
    });
  });
}
