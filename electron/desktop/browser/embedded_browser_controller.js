"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { BrowserPinStore } = require("./browser_pin_store");
const { EmbeddedBrowserBridgeServer } = require("./embedded_browser_bridge_server");
const {
  executeBrowserAction,
  normalizeBrowserUrl,
} = require("./embedded_browser_actions");
const {
  resolveHumanBrowserInput,
  resolveNewTabUrl,
} = require("./browser_navigation");
const { browserShortcut } = require("./browser_shortcuts");
const {
  MAX_TABS,
  createTabId,
  emptySession,
  normaliseSession,
  normaliseTitle,
  publicTabs,
  readTabSession,
  writeTabSession,
} = require("./browser_tab_session");
const {
  DEFAULT_RETENTION_DAYS,
  clearHistory,
  deleteHistoryByHost,
  deleteHistoryEntry,
  emptyHistory,
  isRecordableUrl,
  pushRecentlyClosed,
  readHistory,
  recordVisit,
  removeRecentlyClosed,
  searchHistory,
  writeHistory,
} = require("./browser_history");
const {
  BAR_FOLDER_ID,
  OTHER_FOLDER_ID,
  addBookmark,
  addFolder,
  emptyBookmarks,
  exportBookmarksHtml,
  findBookmarkByUrl,
  importBookmarksHtml,
  isBookmarkBarVisible,
  listBookmarks,
  moveBookmark,
  omniboxSuggestions,
  publicBar,
  readBookmarks,
  removeBookmark,
  setBarVisible,
  updateBookmark,
  writeBookmarks,
} = require("./browser_bookmarks");
const {
  clearCompletedDownloads,
  createDownloadId,
  emptyDownloads,
  listDownloads,
  publicDownload,
  readDownloads,
  removeDownload,
  upsertDownload,
  writeDownloads,
} = require("./browser_downloads");
const {
  clearAllPermissions,
  clearOriginPermissions,
  emptyPermissions,
  isPermissionAllowed,
  listPermissions,
  normaliseOrigin,
  readPermissions,
  recordDenial,
  setPermission,
  writePermissions,
} = require("./browser_site_permissions");
const {
  BrowserPasswordVault,
  buildAutofillScript,
  createApprovalId,
  generatePassword,
  isSensitiveOrigin,
  normaliseOrigin: normaliseVaultOrigin,
} = require("./browser_password_vault");
const {
  appendAudit,
  clearAudit,
  listAudit,
  readAudit,
  writeAudit,
} = require("./browser_audit_log");
const { BrowserExtensionManager } = require("./browser_extensions");
const {
  BrowserExtensionCompatibilityAdapter,
} = require("./browser_extension_compatibility");
const {
  addHost,
  emptyPolicy,
  isAgentNavigationAllowed,
  readPolicy,
  removeHost,
  setPolicyMode,
  writePolicy,
} = require("./browser_domain_policy");
const {
  emptyInformationSources,
  findInformationSource,
  informationSourceCacheIsFresh,
  listInformationSources,
  normaliseSourceUrl,
  normaliseSourceAlias,
  publicInformationSource,
  readInformationSources,
  removeInformationSource,
  sourceOrigin,
  updateInformationSourceCheck,
  upsertInformationSource,
  writeInformationSources,
} = require("./browser_information_sources");
const {
  createHandoff,
  HANDOFF_LEASE_IDLE_MS,
  handoffAllowsAction,
  handoffHighImpactIntent,
  handoffIsActive,
  publicHandoff,
} = require("./browser_live_handoff");

// Session partition names are historical storage identifiers, kept at their
// pre-retirement values so existing Cookie/login/PIN/vault/history/download
// data remains readable. "aptenra" here is storage identity, not a product
// dependency.
const BROWSER_PARTITION = "persist:aptenra-browser";
const BROWSER_PRIVATE_PARTITION = "aptenra-browser-private";
const DEFAULT_HOME_URL = "https://www.google.com/";
const DEFAULT_AUTO_LOCK_MINUTES = 15;
const HANDOFF_APPROVAL_TTL_MS = 5 * 60 * 1_000;
const PASSWORD_FILL_APPROVAL_TTL_MS = 5 * 60 * 1_000;
// Canonical compact/default/comfortable control heights. Keep in sync with
// renderer/browser/styles.css.
const BROWSER_CHROME_HEIGHT = 88;
const BOOKMARK_BAR_HEIGHT = 40;
const FIND_BAR_HEIGHT = 40;
const DOWNLOAD_SHELF_HEIGHT = 48;
const BROWSER_SIDE_PANEL_MIN_WIDTH = 300;
const BROWSER_SIDE_PANEL_MAX_WIDTH = 400;
const BROWSER_SIDE_PANEL_WIDTH_RATIO = 0.34;
const MIN_ZOOM_FACTOR = 0.5;
const MAX_ZOOM_FACTOR = 2;
const ZOOM_FACTOR_STEP = 0.1;
const PREFERENCE_WRITE_DEBOUNCE_MS = 500;
const SESSION_WRITE_DEBOUNCE_MS = 400;
const HISTORY_WRITE_DEBOUNCE_MS = 450;
const BOOKMARKS_WRITE_DEBOUNCE_MS = 450;
const DOWNLOADS_WRITE_DEBOUNCE_MS = 400;
const PERMISSIONS_WRITE_DEBOUNCE_MS = 400;
const SOURCES_WRITE_DEBOUNCE_MS = 400;
const SOURCE_CHECK_TIMEOUT_MS = 30_000;
const BROWSER_EXTENSION_ACTIONS = new Set([
  "extension_list",
  "extension_load",
  "extension_reload",
  "extension_disable",
  "extension_remove",
]);
const IPC_CHANNELS = Object.freeze([
  "workbench:browser:getState",
  "workbench:browser:open",
  "workbench:browser:setupPin",
  "workbench:browser:unlock",
  "workbench:browser:lock",
  "workbench:browser:navigate",
  "workbench:browser:back",
  "workbench:browser:forward",
  "workbench:browser:reload",
  "workbench:browser:setAgentControl",
  "workbench:browser:reset",
  "workbench:browser:newTab",
  "workbench:browser:moveTab",
  "workbench:browser:reopenClosedTab",
  "workbench:browser:closeTab",
  "workbench:browser:switchTab",
  "workbench:browser:setZoom",
  "workbench:browser:setPanel",
  "workbench:browser:setChromeOverlay",
  "workbench:browser:historyQuery",
  "workbench:browser:historyDelete",
  "workbench:browser:historyClear",
  "workbench:browser:historyRestoreClosed",
  "workbench:browser:bookmarkQuery",
  "workbench:browser:bookmarkAdd",
  "workbench:browser:bookmarkUpdate",
  "workbench:browser:bookmarkFolderAdd",
  "workbench:browser:bookmarkRemove",
  "workbench:browser:bookmarkSetBar",
  "workbench:browser:bookmarkToggleBar",
  "workbench:browser:bookmarkStar",
  "workbench:browser:bookmarkExport",
  "workbench:browser:bookmarkImport",
  "workbench:browser:omniboxSuggest",
  "workbench:browser:find",
  "workbench:browser:findStop",
  "workbench:browser:downloadsQuery",
  "workbench:browser:downloadCancel",
  "workbench:browser:downloadOpen",
  "workbench:browser:downloadShow",
  "workbench:browser:downloadClearCompleted",
  "workbench:browser:permissionsQuery",
  "workbench:browser:permissionSet",
  "workbench:browser:permissionClear",
  "workbench:browser:vaultList",
  "workbench:browser:vaultSave",
  "workbench:browser:vaultRemove",
  "workbench:browser:vaultFill",
  "workbench:browser:vaultGenerate",
  "workbench:browser:vaultExport",
  "workbench:browser:vaultApproveFill",
  "workbench:browser:vaultDenyFill",
  "workbench:browser:takeover",
  "workbench:browser:auditQuery",
  "workbench:browser:auditClear",
  "workbench:browser:domainPolicyGet",
  "workbench:browser:domainPolicySet",
  "workbench:browser:pageSummary",
  "workbench:browser:exportPdf",
  "workbench:browser:handoffAgents",
  "workbench:browser:handoffStart",
  "workbench:browser:handoffControl",
  "workbench:browser:handoffApproval",
  "workbench:browser:sourceQuery",
  "workbench:browser:sourceSave",
  "workbench:browser:sourceRemove",
  "workbench:browser:sourceCheck",
]);

function browserSidePanelWidth(contentWidth) {
  const width = Math.max(1, Number(contentWidth) || 1);
  return Math.max(
    BROWSER_SIDE_PANEL_MIN_WIDTH,
    Math.min(
      BROWSER_SIDE_PANEL_MAX_WIDTH,
      Math.round(width * BROWSER_SIDE_PANEL_WIDTH_RATIO)
    )
  );
}

function passwordFillOriginMatches(pageUrl, requestedOrigin) {
  const pageOrigin = normaliseVaultOrigin(pageUrl);
  const expectedOrigin = normaliseVaultOrigin(requestedOrigin);
  return Boolean(pageOrigin && expectedOrigin && pageOrigin === expectedOrigin);
}

let electronShell = null;
try {
  electronShell = require("electron").shell;
} catch (_error) {
  electronShell = null;
}

function readPreferences(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!parsed || parsed.schema_version !== 1) throw new Error("unsupported");
    return {
      last_url: normalizeBrowserUrl(parsed.last_url) || DEFAULT_HOME_URL,
      agent_control_enabled: parsed.agent_control_enabled === true,
      auto_lock_minutes: Math.max(
        1,
        Math.min(120, Number(parsed.auto_lock_minutes) || DEFAULT_AUTO_LOCK_MINUTES)
      ),
    };
  } catch (_error) {
    return {
      last_url: DEFAULT_HOME_URL,
      agent_control_enabled: false,
      auto_lock_minutes: DEFAULT_AUTO_LOCK_MINUTES,
    };
  }
}

function writePreferences(filePath, preferences) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = {
    schema_version: 1,
    last_url: normalizeBrowserUrl(preferences.last_url) || DEFAULT_HOME_URL,
    agent_control_enabled: preferences.agent_control_enabled === true,
    auto_lock_minutes: Math.max(
      1,
      Math.min(120, Number(preferences.auto_lock_minutes) || DEFAULT_AUTO_LOCK_MINUTES)
    ),
    updated_at: new Date().toISOString(),
  };
  fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tempPath, filePath);
  return payload;
}

function isAllowedBrowserNavigation(value) {
  try {
    return Boolean(normalizeBrowserUrl(value));
  } catch (_error) {
    return false;
  }
}

function hardenBrowserSession(browserSession, { canAllowPermission = () => false, onDenied = () => {} } = {}) {
  if (!browserSession || typeof browserSession !== "object") {
    throw new TypeError("A browser session is required");
  }
  if (typeof browserSession.setPermissionCheckHandler === "function") {
    browserSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
      try {
        return canAllowPermission(requestingOrigin, permission) === true;
      } catch (_error) {
        return false;
      }
    });
  }
  if (typeof browserSession.setPermissionRequestHandler === "function") {
    browserSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      let origin = "";
      try {
        origin =
          (details && details.requestingUrl && new URL(details.requestingUrl).origin) ||
          (webContents && !webContents.isDestroyed() && new URL(webContents.getURL()).origin) ||
          "";
      } catch (_error) {
        origin = "";
      }
      let allowed = false;
      try {
        allowed = canAllowPermission(origin, permission) === true;
      } catch (_error) {
        allowed = false;
      }
      if (!allowed) {
        try {
          onDenied(origin, permission);
        } catch (_error) {
          /* permission audit must not throw into Chromium */
        }
      }
      callback(allowed);
    });
  }
  if (typeof browserSession.setDevicePermissionHandler === "function") {
    browserSession.setDevicePermissionHandler(() => false);
  }
  if (typeof browserSession.setDisplayMediaRequestHandler === "function") {
    browserSession.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  }
  return browserSession;
}

function createEmbeddedBrowserController({
  BrowserWindow,
  WebContentsView,
  ipcMain,
  session,
  dialog,
  stateDirectory,
  bridgeDirectory = "",
  browserPage,
  browserPreload,
  browserExtensionCompatibilityPreload = path.join(
    __dirname,
    "browser_extension_compatibility_preload.js"
  ),
  iconPath,
  debugRuntime = false,
  getLocale = () => "en",
  text = (key) => key,
  applyWindowIdentity = () => {},
  observeWindow = () => {},
  isShellSender = () => false,
  onStateChange = () => {},
  listHandoffAgents = async () => ({ ok: true, agents: [] }),
  dispatchHandoff = async () => ({ ok: false, error_code: "browser_handoff_unavailable" }),
  trace = () => {},
  logger = console,
} = {}) {
  if (!BrowserWindow || !WebContentsView || !ipcMain || !session) {
    throw new TypeError("Embedded browser controller requires Electron window, view, IPC, and session APIs");
  }
  const root = path.join(path.resolve(String(stateDirectory)), "browser");
  const preferencesFile = path.join(root, "preferences.json");
  const tabSessionFile = path.join(root, "tabs-session.json");
  const historyFile = path.join(root, "history.json");
  const bookmarksFile = path.join(root, "bookmarks.json");
  const downloadsFile = path.join(root, "downloads.json");
  const permissionsFile = path.join(root, "site-permissions.json");
  const vaultFile = path.join(root, "credentials.vault.json");
  const auditFile = path.join(root, "action-audit.json");
  const domainPolicyFile = path.join(root, "domain-policy.json");
  const informationSourcesFile = path.join(root, "information-sources.json");
  const extensionsFile = path.join(root, "extensions.json");
  const downloadsDirectory = path.join(root, "downloads");
  const evidenceDirectory = path.join(root, "evidence");
  const pinStore = new BrowserPinStore({ filePath: path.join(root, "gate.json") });
  const passwordVault = new BrowserPasswordVault({ filePath: vaultFile });
  let actionAudit = readAudit(auditFile);
  let domainPolicy = readPolicy(domainPolicyFile);
  let informationSources = readInformationSources(informationSourcesFile);
  let preferences = readPreferences(preferencesFile);
  let tabSession = readTabSession(tabSessionFile, preferences.last_url || DEFAULT_HOME_URL);
  let browsingHistory = readHistory(historyFile, DEFAULT_RETENTION_DAYS);
  let bookmarkStore = readBookmarks(bookmarksFile);
  let downloadStore = readDownloads(downloadsFile);
  let sitePermissions = readPermissions(permissionsFile);
  let browserWindow = null;
  /** @type {Map<string, { tab_id: string, view: any, url: string, title: string, loading: boolean, private?: boolean }>} */
  const tabViews = new Map();
  /** @type {Map<string, any>} */
  const activeDownloadItems = new Map();
  /** @type {Map<string, any>} */
  const pendingPasswordFills = new Map();
  /** @type {Map<string, any>} */
  const liveHandoffs = new Map();
  /** @type {Map<string, any>} */
  const handoffApprovals = new Map();
  /** @type {Map<string, Promise<any>>} */
  const sourceChecks = new Map();
  /** @type {Map<number, { download: boolean, source_id: string }>} */
  const sourceWorkerPermissions = new Map();
  /** @type {Map<string, { view: any, contents_id: number, previous_status: string, previous_error_code: string, cancel: (reason: string) => void }>} */
  const sourceWorkers = new Map();
  const agentInputTabs = new Set();
  /** @type {Map<string, { tab_id: string, agent_name: string, action: string, since: string }>} */
  const agentOccupancy = new Map();
  let agentTakeoverHold = false;
  let auditWriteTimer = null;
  let activeTabId = tabSession.active_tab_id;
  let locked = true;
  /** @type {"" | "history" | "bookmarks" | "downloads" | "permissions" | "passwords" | "audit" | "policy" | "summary" | "handoff" | "sources"} */
  let openPanel = "";
  /** HTML chrome overlays (⋮ menu) sit under WebContentsView unless page is hidden. */
  let chromeOverlayOpen = false;
  let findOpen = false;
  let findQuery = "";
  let findResult = { activeMatchOrdinal: 0, matches: 0, finalUpdate: false };
  let autoLockTimer = null;
  let preferenceWriteTimer = null;
  let sessionWriteTimer = null;
  let historyWriteTimer = null;
  let bookmarksWriteTimer = null;
  let downloadsWriteTimer = null;
  let permissionsWriteTimer = null;
  let sourcesWriteTimer = null;
  let handoffExpiryTimer = null;
  let disposed = false;
  let resetBusy = false;

  function permissionDecision(origin, permission) {
    return isPermissionAllowed(sitePermissions, origin, permission);
  }

  function notePermissionDenied(origin, permission) {
    sitePermissions = recordDenial(sitePermissions, origin, permission);
    schedulePermissionsWrite();
    publish({ event: "permission_denied" });
  }

  const browserSession = hardenBrowserSession(
    session.fromPartition(BROWSER_PARTITION, { cache: true }),
    {
      canAllowPermission: permissionDecision,
      onDenied: notePermissionDenied,
    }
  );
  const privateBrowserSession = hardenBrowserSession(
    session.fromPartition(BROWSER_PRIVATE_PARTITION, { cache: false }),
    {
      canAllowPermission: () => false,
      onDenied: notePermissionDenied,
    }
  );
  const extensionManager = new BrowserExtensionManager({
    browserSession,
    filePath: extensionsFile,
    logger,
  });
  let extensionCompatibility = null;
  const extensionRestore = extensionManager.restore().then(
    (result) => {
      if (result.restored > 0) {
        trace("browser.extensions_restored", {
          restored: result.restored,
          loaded_count: result.loaded_count,
        });
      }
      return result;
    },
    (error) => {
      logger.warn("[workbench.browser] Extension restore failed", {
        error_code: String(
          error && (error.code || error.message) || "browser_extension_restore_failed"
        ).slice(0, 120),
      });
      return { ok: false, restored: 0 };
    }
  );
  const allowedLocalUrl = pathToFileURL(browserPage).href;
  fs.mkdirSync(downloadsDirectory, { recursive: true });
  fs.mkdirSync(evidenceDirectory, { recursive: true });

  function attachDownloadHandlers(browserSess) {
    if (!browserSess || typeof browserSess.on !== "function") return;
    browserSess.on("will-download", (event, item, webContents) => {
      if (!item || typeof item.getURL !== "function") return;
      const sourceWorker = webContents
        ? sourceWorkerPermissions.get(Number(webContents.id))
        : null;
      if (sourceWorker && sourceWorker.download !== true) {
        if (event && typeof event.preventDefault === "function") event.preventDefault();
        if (typeof item.cancel === "function") item.cancel();
        recordBrowserAudit({
          actor: "system",
          action: "information_source_download_blocked",
          outcome: "blocked",
          detail: { source_id: sourceWorker.source_id },
        });
        return;
      }
      const id = createDownloadId();
      const filename = String(item.getFilename && item.getFilename() || "download").slice(0, 260);
      const savePath = path.join(downloadsDirectory, `${Date.now()}_${filename}`);
      try {
        item.setSavePath(savePath);
      } catch (_error) {
        /* some Electron versions use different APIs */
      }
      let isPrivate = false;
      for (const record of tabViews.values()) {
        if (
          record.view &&
          !record.view.webContents.isDestroyed() &&
          webContents &&
          record.view.webContents.id === webContents.id
        ) {
          isPrivate = record.private === true;
          break;
        }
      }
      activeDownloadItems.set(id, item);
      downloadStore = upsertDownload(downloadStore, {
        id,
        url: String(item.getURL() || "").slice(0, 4096),
        filename,
        save_path: savePath,
        mime_type: String((item.getMimeType && item.getMimeType()) || "").slice(0, 120),
        total_bytes: Number(item.getTotalBytes && item.getTotalBytes()) || 0,
        received_bytes: 0,
        state: "progressing",
        started_at: new Date().toISOString(),
        private: isPrivate,
      });
      scheduleDownloadsWrite();
      publish({ event: "download_started", download_id: id });

      const onUpdated = (_event, state) => {
        downloadStore = upsertDownload(downloadStore, {
          id,
          received_bytes: Number(item.getReceivedBytes && item.getReceivedBytes()) || 0,
          total_bytes: Number(item.getTotalBytes && item.getTotalBytes()) || 0,
          state:
            state === "interrupted"
              ? "interrupted"
              : state === "cancelled"
                ? "cancelled"
                : item.isDone && item.isDone()
                  ? "completed"
                  : "progressing",
        });
        publish({ event: "download_updated", download_id: id });
      };
      item.on("updated", onUpdated);
      item.once("done", (_event, state) => {
        activeDownloadItems.delete(id);
        downloadStore = upsertDownload(downloadStore, {
          id,
          received_bytes: Number(item.getReceivedBytes && item.getReceivedBytes()) || 0,
          total_bytes: Number(item.getTotalBytes && item.getTotalBytes()) || 0,
          state: state === "completed" ? "completed" : state === "cancelled" ? "cancelled" : "interrupted",
          ended_at: new Date().toISOString(),
          save_path: String((item.getSavePath && item.getSavePath()) || savePath),
        });
        scheduleDownloadsWrite();
        publish({ event: "download_done", download_id: id });
      });
    });
  }
  attachDownloadHandlers(browserSession);
  attachDownloadHandlers(privateBrowserSession);

  function activeRecord() {
    return activeTabId ? tabViews.get(activeTabId) || null : null;
  }

  function activeContents() {
    const record = activeRecord();
    if (!record || !record.view || record.view.webContents.isDestroyed()) return null;
    return record.view.webContents;
  }

  function liveById() {
    const map = new Map();
    for (const [tabId, record] of tabViews.entries()) {
      const contents =
        record.view && !record.view.webContents.isDestroyed()
          ? record.view.webContents
          : null;
      map.set(tabId, {
        url: contents ? contents.getURL() || record.url : record.url,
        title: contents ? contents.getTitle() : record.title,
        loading: !!(contents && contents.isLoading()),
        can_go_back: !!(contents && contents.navigationHistory.canGoBack()),
        can_go_forward: !!(contents && contents.navigationHistory.canGoForward()),
        private: record.private === true,
      });
    }
    return map;
  }

  function resolveTabId(requested) {
    const wanted = String(requested || "").trim();
    if (wanted && tabViews.has(wanted)) return wanted;
    if (activeTabId && tabViews.has(activeTabId)) return activeTabId;
    const first = tabViews.keys().next();
    return first.done ? "" : first.value;
  }

  function contentsForTab(tabId) {
    const id = resolveTabId(tabId);
    if (!id) return null;
    const record = tabViews.get(id);
    if (!record || !record.view || record.view.webContents.isDestroyed()) return null;
    return record.view.webContents;
  }

  function activeHandoffs() {
    const now = Date.now();
    for (const lease of liveHandoffs.values()) {
      if (
        ["dispatching", "active"].includes(lease.status) &&
        !handoffIsActive(lease, now)
      ) {
        lease.status = "expired";
        lease.pause_reason = "lease_expired";
        lease.updated_at = new Date(now).toISOString();
        liveHandoffs.set(lease.id, lease);
        cancelHandoffApprovals(lease.id, "lease_expired");
        clearAgentOccupancy(lease.tab_id);
      }
    }
    return [...liveHandoffs.values()].filter(handoffIsActive);
  }

  function retainedHandoffs() {
    activeHandoffs();
    return [...liveHandoffs.values()].filter((item) =>
      ["dispatching", "active", "paused"].includes(String(item.status || ""))
    );
  }

  function scheduleHandoffExpiryCheck() {
    if (handoffExpiryTimer) clearTimeout(handoffExpiryTimer);
    handoffExpiryTimer = null;
    if (disposed) return;
    const expirations = [...liveHandoffs.values()]
      .filter((item) => ["dispatching", "active"].includes(item.status))
      .map((item) => Date.parse(String(item.expires_at || "")))
      .filter(Number.isFinite);
    if (!expirations.length) return;
    const delay = Math.max(1, Math.min(...expirations) - Date.now() + 25);
    handoffExpiryTimer = setTimeout(() => {
      handoffExpiryTimer = null;
      activeHandoffs();
      void updateBridge().finally(scheduleHandoffExpiryCheck);
    }, delay);
    if (typeof handoffExpiryTimer.unref === "function") handoffExpiryTimer.unref();
  }

  function activeHandoffForTab(tabId) {
    const id = String(tabId || "").trim();
    return activeHandoffs().find((item) => item.tab_id === id) || null;
  }

  function retainedHandoffForTab(tabId) {
    const id = String(tabId || "").trim();
    return retainedHandoffs().find((item) => item.tab_id === id) || null;
  }

  function activeHandoffForAgent(agentName) {
    const name = String(agentName || "").trim();
    const matches = activeHandoffs().filter((item) => item.agent_name === name);
    return matches.length === 1 ? matches[0] : null;
  }

  function resolveAgentActionTabId(requested, agentName) {
    const wanted = String(requested || "").trim();
    if (wanted && tabViews.has(wanted)) return wanted;
    const retained = retainedHandoffs().filter(
      (item) => item.agent_name === String(agentName || "").trim()
    );
    const assigned = retained.length === 1 ? retained[0] : null;
    if (assigned && tabViews.has(assigned.tab_id)) return assigned.tab_id;
    return resolveTabId(wanted);
  }

  function isInformationSourceAction(action) {
    return new Set([
      "source_list",
      "information_source_list",
      "source_check",
      "information_source_check",
      "source_cached",
      "information_source_cached",
    ]).has(String(action || "").trim().toLowerCase());
  }

  function isBrowserExtensionAction(action) {
    return BROWSER_EXTENSION_ACTIONS.has(
      String(action || "").trim().toLowerCase()
    );
  }

  function assertAgentControlAvailable(
    tabId = "",
    { agentName = "", action = "", args = {} } = {}
  ) {
    const sourceAction = isInformationSourceAction(action);
    if (locked || (agentTakeoverHold && !sourceAction)) {
      throw Object.assign(new Error("Embedded browser Agent control is locked"), {
        code: agentTakeoverHold ? "browser_agent_takeover" : "browser_agent_control_locked",
      });
    }
    const id = resolveAgentActionTabId(tabId, agentName);
    if (sourceAction) {
      if (!agentName || agentName === "unknown") {
        throw Object.assign(new Error("Agent identity is required for information sources"), {
          code: "browser_agent_identity_required",
        });
      }
      const sourceContents = contentsForTab(id);
      if (!sourceContents) {
        throw Object.assign(new Error("Embedded browser page is unavailable"), {
          code: "browser_page_unavailable",
        });
      }
      return sourceContents;
    }
    const assignedLeases = retainedHandoffs().filter(
      (item) => item.agent_name === agentName
    );
    if (
      assignedLeases.length &&
      !assignedLeases.some((item) => item.tab_id === id)
    ) {
      throw Object.assign(new Error("A live handoff is bound to one exact tab"), {
        code: "browser_handoff_tab_bound",
      });
    }
    const lease = retainedHandoffForTab(id);
    if (lease) {
      if (!agentName || agentName === "unknown" || lease.agent_name !== agentName) {
        throw Object.assign(new Error("This live tab is assigned to another Agent"), {
          code: "browser_handoff_agent_mismatch",
        });
      }
      const actionName = String(action || "").trim().toLowerCase()
        .replace(/^browser_/u, "");
      if (lease.status === "paused" && actionName !== "handoff_status") {
        throw Object.assign(new Error("This live tab handoff is paused"), {
          code: "browser_handoff_paused",
        });
      }
      const decision = handoffAllowsAction(lease, action, args);
      if (lease.status !== "paused" && !decision.allowed) {
        throw Object.assign(
          new Error(
            `Live handoff permission '${decision.granted}' does not allow '${decision.required}' actions`
          ),
          {
            code: decision.reason === "handoff_action_out_of_scope"
              ? "browser_handoff_action_out_of_scope"
              : "browser_handoff_permission_denied",
            required: decision.required,
            granted: decision.granted,
          }
        );
      }
    } else if (!debugRuntime || !preferences.agent_control_enabled) {
      throw Object.assign(new Error("Embedded browser Agent control is locked"), {
        code: "browser_agent_control_locked",
      });
    }
    const contents = contentsForTab(id);
    if (!contents) {
      throw Object.assign(new Error("Embedded browser page is unavailable"), {
        code: "browser_page_unavailable",
      });
    }
    return contents;
  }

  function stableApprovalValue(value, depth = 0) {
    if (depth > 8) return null;
    if (Array.isArray(value)) {
      return value.slice(0, 100).map((item) => stableApprovalValue(item, depth + 1));
    }
    if (value && typeof value === "object") {
      const output = {};
      Object.keys(value)
        .filter(
          (key) =>
            !["_audit", "embedded_descriptor", "descriptor", "agent_name"].includes(key)
        )
        .sort()
        .slice(0, 100)
        .forEach((key) => {
          output[key] = stableApprovalValue(value[key], depth + 1);
        });
      return output;
    }
    if (typeof value === "string") return value.slice(0, 8_192);
    if (typeof value === "number" || typeof value === "boolean" || value == null) {
      return value;
    }
    return String(value).slice(0, 500);
  }

  function handoffApprovalFingerprint(handoffId, action, args, context = {}) {
    return crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          handoff_id: String(handoffId || ""),
          action: String(action || "").trim().toLowerCase(),
          args: stableApprovalValue(args),
          page_url: String(context.page_url || "").slice(0, 8_192),
          impact_kind: String(context.impact_kind || "").slice(0, 80),
          impact_label: String(context.impact_label || "").slice(0, 160),
        })
      )
      .digest("hex");
  }

  function pruneHandoffApprovals() {
    const now = Date.now();
    for (const [id, approval] of handoffApprovals.entries()) {
      const expiresAt = Date.parse(String(approval.expires_at || ""));
      if (
        !Number.isFinite(expiresAt) ||
        expiresAt <= now ||
        ["consumed", "cancelled"].includes(approval.status)
      ) {
        handoffApprovals.delete(id);
      }
    }
  }

  function publicHandoffApproval(approval) {
    if (!approval || typeof approval !== "object" || !approval.id) return null;
    return {
      id: String(approval.id).slice(0, 80),
      handoff_id: String(approval.handoff_id || "").slice(0, 80),
      tab_id: String(approval.tab_id || "").slice(0, 40),
      agent_name: String(approval.agent_name || "").slice(0, 120),
      action: String(approval.action || "").slice(0, 80),
      kind: String(approval.kind || "").slice(0, 80),
      label: String(approval.label || "").slice(0, 160),
      status: String(approval.status || "pending").slice(0, 24),
      created_at: String(approval.created_at || "").slice(0, 40),
      expires_at: String(approval.expires_at || "").slice(0, 40),
    };
  }

  function latestHandoffApproval({ handoffId = "", tabId = "" } = {}) {
    pruneHandoffApprovals();
    return [...handoffApprovals.values()]
      .filter(
        (item) =>
          (!handoffId || item.handoff_id === handoffId) &&
          (!tabId || item.tab_id === tabId)
      )
      .sort(
        (left, right) =>
          String(right.created_at || "").localeCompare(String(left.created_at || ""))
      )[0] || null;
  }

  function cancelHandoffApprovals(
    handoffId,
    reason = "cancelled",
    { cancelPasswordFills = true } = {}
  ) {
    const now = new Date().toISOString();
    for (const approval of handoffApprovals.values()) {
      if (
        approval.handoff_id !== handoffId ||
        !["pending", "approved"].includes(approval.status)
      ) {
        continue;
      }
      approval.status = "cancelled";
      approval.reason = String(reason || "cancelled").slice(0, 80);
      approval.updated_at = now;
      handoffApprovals.set(approval.id, approval);
    }
    pruneHandoffApprovals();
    if (cancelPasswordFills) {
      cancelPendingPasswordFills({ handoffId, reason });
    }
  }

  async function handoffElementEvidence(contents, args = {}) {
    const selector = String(args.selector || args.target || "").slice(0, 1_000);
    try {
      return await contents.executeJavaScript(
        `(() => {
          let element = null;
          try {
            element = ${JSON.stringify(selector)}
              ? document.querySelector(${JSON.stringify(selector)})
              : document.activeElement;
          } catch (_error) {
            element = document.activeElement;
          }
          if (!element) return {};
          const form = element.closest ? element.closest("form") : null;
          return {
            tag: String(element.tagName || "").toLowerCase().slice(0, 40),
            type: String(element.type || element.tagName || "").toLowerCase().slice(0, 80),
            text: String(element.innerText || element.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 160),
            aria_label: String(element.getAttribute && element.getAttribute("aria-label") || "").slice(0, 160),
            name: String(element.name || "").slice(0, 120),
            id: String(element.id || "").slice(0, 120),
            href: String(element.href || "").slice(0, 1000),
            form_action: String(element.formAction || form && form.action || "").slice(0, 1000),
            in_form: Boolean(form),
            form_method: String(form && form.method || "").toLowerCase().slice(0, 20),
          };
        })()`,
        true
      );
    } catch (_error) {
      return {};
    }
  }

  async function handoffHighImpactDetails(contents, action, args = {}) {
    const name = String(action || "").trim().toLowerCase().replace(/^browser_/u, "");
    const requestedUrl = String(args && args.url || "").trim();
    if (requestedUrl) {
      try {
        const requested = normalizeBrowserUrl(requestedUrl);
        const current = normalizeBrowserUrl(contents.getURL());
        if (requested !== current) {
          const navigation = handoffHighImpactIntent("navigate", { url: requested });
          if (navigation.required) return navigation;
        }
      } catch (_error) {
        // Canonical URL validation still runs in the action executor.
      }
    }
    const immediate = handoffHighImpactIntent(action, args);
    if (immediate.required) return immediate;
    if (name === "session") {
      for (const raw of Array.isArray(args.steps) ? args.steps : []) {
        const step = raw && typeof raw === "object" ? raw : {};
        const detail = await handoffHighImpactDetails(contents, step.action, step);
        if (detail.required) return detail;
      }
      return immediate;
    }
    if (!["click", "key"].includes(name)) return immediate;
    const evidence = await handoffElementEvidence(contents, args);
    return handoffHighImpactIntent(name, args, evidence);
  }

  async function assertHandoffHighImpactApproved(contents, lease, action, args) {
    if (!lease || lease.confirm_high_impact === false) return;
    const impact = await handoffHighImpactDetails(contents, action, args);
    if (!impact.required) return;
    pruneHandoffApprovals();
    const fingerprint = handoffApprovalFingerprint(lease.id, action, args, {
      page_url: contents.getURL(),
      impact_kind: impact.kind,
      impact_label: impact.label,
    });
    const existing = [...handoffApprovals.values()].find(
      (item) =>
        item.handoff_id === lease.id &&
        item.fingerprint === fingerprint
    );
    if (existing && existing.status === "approved") {
      existing.status = "consumed";
      existing.updated_at = new Date().toISOString();
      handoffApprovals.set(existing.id, existing);
      recordBrowserAudit({
        actor: "human",
        action: "live_tab_handoff_confirmation_consumed",
        tab_id: lease.tab_id,
        origin: safeOrigin(contents.getURL()),
        outcome: "ok",
        detail: {
          handoff_id: lease.id,
          approval_id: existing.id,
          action: String(action || "").slice(0, 80),
        },
      });
      pruneHandoffApprovals();
      publish({ event: "handoff_confirmation_consumed", handoff_id: lease.id });
      return;
    }
    if (existing && existing.status === "denied") {
      handoffApprovals.delete(existing.id);
      throw Object.assign(new Error("The user denied this high-impact browser action"), {
        code: "browser_handoff_confirmation_denied",
      });
    }
    if (!existing) {
      cancelHandoffApprovals(lease.id, "replaced", {
        cancelPasswordFills: false,
      });
      const now = new Date();
      const approval = {
        id: `approval_${crypto.randomBytes(12).toString("hex")}`,
        handoff_id: lease.id,
        tab_id: lease.tab_id,
        agent_name: lease.agent_name,
        action: String(action || "").slice(0, 80),
        kind: String(impact.kind || "commit").slice(0, 80),
        label: String(impact.label || "Commit page action").slice(0, 160),
        fingerprint,
        status: "pending",
        created_at: now.toISOString(),
        updated_at: now.toISOString(),
        expires_at: new Date(now.getTime() + HANDOFF_APPROVAL_TTL_MS).toISOString(),
      };
      handoffApprovals.set(approval.id, approval);
      recordBrowserAudit({
        actor: "agent",
        agent_name: lease.agent_name,
        action: "live_tab_handoff_confirmation_request",
        tab_id: lease.tab_id,
        origin: safeOrigin(contents.getURL()),
        outcome: "pending",
        detail: {
          handoff_id: lease.id,
          approval_id: approval.id,
          action: approval.action,
          kind: approval.kind,
        },
      });
      publish({
        event: "handoff_confirmation_requested",
        handoff_approval: publicHandoffApproval(approval),
      });
    }
    throw Object.assign(new Error("Human confirmation is required for this browser action"), {
      code: "browser_handoff_confirmation_required",
    });
  }

  async function executeAgentExtensionAction(action, payload, agentName, audit) {
    const actionName = String(action || "").trim().toLowerCase();
    const extensionPath = String(payload.extension_path || payload.path || "").trim();
    const extensionId = String(payload.extension_id || payload.id || "").trim();
    const allowFileAccess = payload.allow_file_access === true;
    try {
      let result = null;
      if (actionName === "extension_list") {
        result = await extensionManager.list();
      } else if (actionName === "extension_load") {
        result = await extensionManager.load(extensionPath, { allowFileAccess });
      } else if (actionName === "extension_reload") {
        if (extensionId && extensionCompatibility) {
          await extensionCompatibility.detach(extensionId);
        }
        result = await extensionManager.reload(extensionId || extensionPath, {
          path: extensionPath,
          allowFileAccess: Object.prototype.hasOwnProperty.call(
            payload,
            "allow_file_access"
          )
            ? allowFileAccess
            : undefined,
        });
      } else if (actionName === "extension_disable") {
        result = await extensionManager.disable(extensionId || extensionPath);
      } else if (actionName === "extension_remove") {
        result = await extensionManager.remove(extensionId || extensionPath);
      }
      if (!result) {
        throw Object.assign(new Error("Unknown extension operation"), {
          code: "browser_extension_operation_invalid",
        });
      }
      if (
        result.extension &&
        result.extension.loaded === true &&
        !locked &&
        debugRuntime &&
        preferences.agent_control_enabled &&
        extensionCompatibility
      ) {
        await extensionCompatibility.attach(result.extension);
      } else if (
        result.extension &&
        result.extension.loaded !== true &&
        extensionCompatibility
      ) {
        await extensionCompatibility.detach(result.extension.id);
      }
      if (extensionCompatibility) {
        result = extensionCompatibility.decorateResult(result);
      }
      recordBrowserAudit({
        actor: "agent",
        agent_name: agentName,
        action: actionName,
        outcome: "ok",
        detail: {
          extension_id:
            String(result.extension && result.extension.id || extensionId).slice(0, 160),
          path:
            String(result.extension && result.extension.path || extensionPath).slice(0, 200),
        },
      });
      trace("browser.extension_action", {
        action: actionName,
        agent_name: agentName,
        call_id: String(audit.call_id || "").slice(0, 160),
        extension_id: String(result.extension && result.extension.id || "").slice(0, 160),
      });
      if (result.event) {
        publish({
          event: result.event,
          managed_extension: result.extension || null,
        });
      }
      return JSON.stringify(result);
    } catch (error) {
      const errorCode = String(
        error && (error.code || error.message) || "browser_extension_action_failed"
      ).slice(0, 120);
      const detail = String(error && error.message || errorCode).slice(0, 300);
      recordBrowserAudit({
        actor: "agent",
        agent_name: agentName,
        action: actionName,
        outcome: errorCode,
        detail: {
          extension_id: extensionId,
          path: extensionPath.slice(0, 200),
          error: detail,
        },
      });
      trace("browser.extension_action_failed", {
        action: actionName,
        agent_name: agentName,
        call_id: String(audit.call_id || "").slice(0, 160),
        error_code: errorCode,
      });
      publish({
        event: "extension_action_failed",
        error_code: errorCode,
      });
      return JSON.stringify({
        ok: false,
        error_code: errorCode,
        detail,
      });
    }
  }

  const bridgeServer = new EmbeddedBrowserBridgeServer({
    stateDirectory,
    bridgeDirectory,
    logger,
    execute: async (action, args) => {
      const payload = args && typeof args === "object" ? args : {};
      const audit = payload._audit && typeof payload._audit === "object" ? payload._audit : {};
      const agentName = String(audit.agent_name || "unknown").slice(0, 120);
      const actionName = String(action || "").slice(0, 80);
      if (isBrowserExtensionAction(actionName)) {
        touch("agent_extension_action");
        return executeAgentExtensionAction(actionName, payload, agentName, audit);
      }
      const sourceAction = isInformationSourceAction(actionName);
      const tabId = String(
        resolveAgentActionTabId(payload.tab_id, agentName) || ""
      ).slice(0, 40);
      payload.tab_id = tabId;
      const contents = assertAgentControlAvailable(tabId, {
        agentName,
        action: actionName,
        args: payload,
      });
      const handoffLease = sourceAction ? null : activeHandoffForTab(tabId);
      if (handoffLease && handoffLease.agent_name === agentName) {
        await assertHandoffHighImpactApproved(
          contents,
          handoffLease,
          actionName,
          payload
        );
      }
      touch("agent_action");
      if (!sourceAction) {
        markAgentOccupancy(tabId, agentName, actionName);
      }
      const origin = sourceAction ? "" : safeOrigin(contents.getURL());
      trace("browser.agent_action", {
        action: actionName,
        agent_name: agentName,
        call_id: String(audit.call_id || "").slice(0, 160),
        tab_id: tabId,
        url_origin: origin,
      });
      try {
        const result = await executeBrowserAction(contents, action, payload, {
          assertAllowed: () => assertAgentControlAvailable(tabId, {
            agentName,
            action: actionName,
            args: payload,
          }),
          assertNavigationAllowed: (url) => assertAgentNavigationAllowed(url),
          beginAgentInput: () => agentInputTabs.add(tabId),
          endAgentInput: () => agentInputTabs.delete(tabId),
          createTab: (url) => {
            // Empty tab creation is always the configured browser home, never a
            // duplicate of the user's most recently visited page.
            const target = resolveNewTabUrl(url, DEFAULT_HOME_URL);
            assertAgentNavigationAllowed(target);
            return createTab(url, { activate: false, source: "agent" });
          },
          closeTab: (id) => {
            const target = resolveTabId(id);
            if (activeHandoffForTab(target)) {
              throw Object.assign(new Error("A handed-off live tab cannot be closed by its Agent"), {
                code: "browser_handoff_tab_protected",
              });
            }
            return closeTab(target, { source: "agent" });
          },
          switchTab: (id) => {
            const target = resolveTabId(id);
            const lease = activeHandoffForAgent(agentName);
            if (lease && target !== lease.tab_id) {
              throw Object.assign(new Error("A live handoff is bound to one exact tab"), {
                code: "browser_handoff_tab_bound",
              });
            }
            return switchTab(target, { source: "agent" });
          },
          listTabs: () => {
            const tabs = publicState().tabs;
            const lease = retainedHandoffForTab(tabId);
            return lease && lease.agent_name === agentName
              ? tabs
                .filter((item) => item.tab_id === lease.tab_id)
                .map((item) => ({
                  ...item,
                  url: normaliseSourceUrl(item.url),
                }))
              : tabs;
          },
          resolveTabId: (id) => resolveTabId(id),
          createPrivateTab: (url) => {
            const target = resolveNewTabUrl(url, DEFAULT_HOME_URL);
            assertAgentNavigationAllowed(target);
            return createTab(url, { activate: false, source: "agent", private: true });
          },
          searchHistory: (queryArgs) => queryHistory(queryArgs),
          listBookmarks: (queryArgs) => listBookmarks(bookmarkStore, queryArgs || {}),
          addBookmark: (body) => agentAddBookmark(body || {}),
          removeBookmark: (body) => agentRemoveBookmark(body || {}),
          listDownloads: (queryArgs) => {
            const listed = listDownloads(downloadStore, queryArgs || {});
            return { ...listed, items: listed.items.map(publicDownload) };
          },
          findInPage: (queryArgs) =>
            findInPageForContents(contents, queryArgs || {}, { openChrome: false }),
          listPermissions: () => listPermissions(sitePermissions),
          requestPasswordFill: (body) => requestAgentPasswordFill({
            ...(body || {}),
            handoff_id: handoffLease && handoffLease.agent_name === agentName
              ? handoffLease.id
              : "",
          }),
          passwordHasOrigin: (value) => {
            if (!passwordVault.status().unlocked) return false;
            let candidate = value;
            if (handoffLease && handoffLease.agent_name === agentName) {
              const currentOrigin = normaliseVaultOrigin(contents.getURL());
              const requestedOrigin = normaliseVaultOrigin(value);
              if (requestedOrigin && requestedOrigin !== currentOrigin) return false;
              candidate = currentOrigin;
            }
            return passwordVault.hasForOrigin(candidate);
          },
          getOccupancy: () => publicOccupancy(),
          listAudit: (queryArgs) => listAudit(actionAudit, queryArgs || {}),
          getDomainPolicy: () => domainPolicy,
          listInformationSources: (queryArgs) =>
            listInformationSources(informationSources, {
              ...(queryArgs || {}),
              agent_name: agentName,
            }),
          resolveInformationSource: (queryArgs) =>
            resolveInformationSource(queryArgs || {}, { agentName }),
          getHandoffStatus: (queryArgs) =>
            agentHandoffStatus(queryArgs || {}, agentName),
          completeHandoff: (queryArgs) =>
            completeAgentHandoff(queryArgs || {}, agentName),
        });
        const lease = activeHandoffForTab(tabId);
        if (lease && lease.agent_name === agentName) {
          lease.last_action_at = new Date().toISOString();
          lease.updated_at = lease.last_action_at;
          lease.expires_at = new Date(
            Date.now() + HANDOFF_LEASE_IDLE_MS
          ).toISOString();
          liveHandoffs.set(lease.id, lease);
          scheduleHandoffExpiryCheck();
        }
        recordBrowserAudit({
          actor: "agent",
          agent_name: agentName,
          action: actionName,
          tab_id: tabId,
          origin,
          outcome: "ok",
        });
        return result;
      } catch (error) {
        recordBrowserAudit({
          actor: "agent",
          agent_name: agentName,
          action: actionName,
          tab_id: tabId,
          origin,
          outcome: String(error && error.code || "error").slice(0, 40),
          detail: String(error && error.message || error).slice(0, 200),
        });
        throw error;
      } finally {
        if (!sourceAction) agentInputTabs.delete(tabId);
      }
    },
  });
  extensionCompatibility = new BrowserExtensionCompatibilityAdapter({
    WebContentsView,
    ipcMain,
    browserSession,
    preloadPath: browserExtensionCompatibilityPreload,
    logger,
    execute: async ({ extensionId, action, args }) => {
      const suppliedAudit =
        args && args._audit && typeof args._audit === "object"
          ? args._audit
          : {};
      return bridgeServer.execute(action, {
        ...(args && typeof args === "object" ? args : {}),
        _audit: {
          ...suppliedAudit,
          agent_name: `extension:${String(extensionId || "").slice(0, 100)}`,
          call_id:
            String(suppliedAudit.call_id || "").slice(0, 160) ||
            `extension-compatibility-${Date.now()}`,
        },
      });
    },
    onEvent: (event) => {
      const eventName = String(event && event.event || "").slice(0, 100);
      trace(`browser.${eventName || "extension_compatibility"}`, {
        extension_id: String(event && event.extension_id || "").slice(0, 160),
        adapter: String(event && event.adapter || "").slice(0, 80),
        level: String(event && event.level || "").slice(0, 20),
        message: String(event && event.message || "").slice(0, 300),
      });
      if (eventName === "extension_compatibility_connected") {
        publish({ event: eventName });
      }
    },
  });

  function safeOrigin(url) {
    try {
      return new URL(String(url || "")).origin.slice(0, 300);
    } catch (_error) {
      return "";
    }
  }

  function sourceAllowedForAgent(source, agentName) {
    if (!source) return false;
    const allowed = Array.isArray(source.allowed_agents) ? source.allowed_agents : [];
    return !allowed.length || allowed.includes(String(agentName || "").trim());
  }

  async function sourceSnapshotFromContents(contents) {
    if (!contents || contents.isDestroyed()) {
      throw Object.assign(new Error("Browser source page is unavailable"), {
        code: "browser_page_unavailable",
      });
    }
    const extracted = await contents.executeJavaScript(
      `(() => {
        const visible = (element) => {
          if (!element) return false;
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        };
        const title = String(document.title || "").trim();
        const url = String(location.href || "");
        const headings = Array.from(document.querySelectorAll("h1,h2,h3"))
          .filter(visible)
          .map((element) => String(element.innerText || element.textContent || "").replace(/\\s+/g, " ").trim())
          .filter(Boolean)
          .slice(0, 40);
        const forms = Array.from(document.querySelectorAll("form")).slice(0, 20).map((form, index) => {
          const fields = Array.from(form.querySelectorAll("input,select,textarea"))
            .filter(visible)
            .slice(0, 60)
            .map((element) => {
              const type = String(element.type || element.tagName || "").toLowerCase();
              const sensitive = ["password", "hidden"].includes(type)
                || /(?:password|passcode|token|secret|card|cvv|cvc)/i.test(String(element.name || element.id || ""));
              const value = element instanceof HTMLSelectElement
                ? String(element.value || "")
                : element.type === "checkbox" || element.type === "radio"
                  ? (element.checked ? "checked" : "")
                  : String(element.value || "");
              return {
                tag: element.tagName.toLowerCase(),
                type,
                name: String(element.name || element.id || element.getAttribute("aria-label") || "").slice(0, 100),
                filled: Boolean(value),
                sensitive,
              };
            });
          return {
            index,
            action_origin: (() => {
              try { return new URL(form.action || location.href).origin; } catch (_error) { return ""; }
            })(),
            fields,
          };
        });
        const passwordVisible = Array.from(document.querySelectorAll('input[type="password"]')).some(visible);
        const accountSignal = Array.from(document.querySelectorAll("a,button,[role=button]"))
          .filter(visible)
          .slice(0, 500)
          .some((element) => /(?:log\\s*out|sign\\s*out|logout|signout|my\\s+account|profile|登出|退出登录|退出登入|帳戶|账户)/i.test(
            String(element.innerText || element.textContent || element.getAttribute("aria-label") || "")
          ));
        const loginSignal = Array.from(document.querySelectorAll("a,button,[role=button]"))
          .filter(visible)
          .slice(0, 500)
          .some((element) => /(?:log\\s*in|sign\\s*in|登入|登录|登錄|サインイン|ログイン|로그인|connexion|anmelden|войти|تسجيل\\s+الدخول)/i.test(
            String(element.innerText || element.textContent || element.getAttribute("aria-label") || "")
          ));
        const loginRoute = /(?:^|\\/)(?:login|log-in|signin|sign-in|auth|sso)(?:\\/|$)/i.test(
          String(location.pathname || "")
        );
        const text = document.body
          ? String(document.body.innerText || "").replace(/[\\t ]+/g, " ").replace(/\\n{3,}/g, "\\n\\n").trim()
          : "";
        return {
          title,
          url,
          headings,
          forms,
          text: text.slice(0, 24000),
          login_state: accountSignal
            ? "authenticated"
            : passwordVisible || loginSignal || loginRoute
              ? "login_required"
              : "unknown",
        };
      })()`,
      true
    );
    const payload = extracted && typeof extracted === "object" ? extracted : {};
    const safePageUrl = normaliseSourceUrl(payload.url || contents.getURL());
    const context = [
      payload.title ? `Page: ${String(payload.title).slice(0, 240)}` : "",
      safePageUrl ? `URL: ${safePageUrl}` : "",
      Array.isArray(payload.headings) && payload.headings.length
        ? `Outline:\n${payload.headings.map((item) => `- ${String(item).slice(0, 300)}`).join("\n")}`
        : "",
      Array.isArray(payload.forms) && payload.forms.length
        ? `Forms (values redacted; only completion state is exposed):\n${JSON.stringify(payload.forms)}`
        : "",
      payload.text ? `Visible page text:\n${String(payload.text)}` : "",
    ].filter(Boolean).join("\n\n").slice(0, 28_000);
    return {
      checked_at: new Date().toISOString(),
      url: safePageUrl,
      title: String(payload.title || contents.getTitle() || "").slice(0, 240),
      context,
      content_sha256: crypto.createHash("sha256").update(context).digest("hex"),
      text_characters: context.length,
      login_state: ["authenticated", "login_required"].includes(payload.login_state)
        ? payload.login_state
        : "unknown",
      changed: false,
    };
  }

  async function handoffSnapshotFromContents(contents) {
    if (!contents || contents.isDestroyed()) {
      throw Object.assign(new Error("Browser handoff page is unavailable"), {
        code: "browser_page_unavailable",
      });
    }
    const snapshot = await contents.executeJavaScript(
      `(() => {
        const visible = (element) => {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        };
        const fields = Array.from(document.querySelectorAll("input,select,textarea"))
          .filter(visible)
          .slice(0, 400);
        const filled = fields.filter((element) => {
          if (element.type === "checkbox" || element.type === "radio") return element.checked;
          return Boolean(String(element.value || "").trim());
        }).length;
        const passwordVisible = Array.from(document.querySelectorAll('input[type="password"]')).some(visible);
        const accountSignal = Array.from(document.querySelectorAll("a,button,[role=button]"))
          .filter(visible)
          .slice(0, 500)
          .some((element) => /(?:log\\s*out|sign\\s*out|logout|signout|my\\s+account|profile|登出|退出登录|退出登入|帳戶|账户)/i.test(
            String(element.innerText || element.textContent || element.getAttribute("aria-label") || "")
          ));
        const loginSignal = Array.from(document.querySelectorAll("a,button,[role=button]"))
          .filter(visible)
          .slice(0, 500)
          .some((element) => /(?:log\\s*in|sign\\s*in|登入|登录|登錄|サインイン|ログイン|로그인|connexion|anmelden|войти|تسجيل\\s+الدخول)/i.test(
            String(element.innerText || element.textContent || element.getAttribute("aria-label") || "")
          ));
        const loginRoute = /(?:^|\\/)(?:login|log-in|signin|sign-in|auth|sso)(?:\\/|$)/i.test(
          String(location.pathname || "")
        );
        return {
          title: String(document.title || "").slice(0, 240),
          url: String(location.href || "").slice(0, 8192),
          login_state: accountSignal
            ? "authenticated"
            : passwordVisible || loginSignal || loginRoute
              ? "login_required"
              : "unknown",
          form_count: document.forms.length,
          field_count: fields.length,
          filled_field_count: filled,
          scroll_x: Math.round(scrollX || 0),
          scroll_y: Math.round(scrollY || 0),
        };
      })()`,
      true
    );
    if (!snapshot || typeof snapshot !== "object") return {};
    return {
      ...snapshot,
      url: normaliseSourceUrl(snapshot.url || contents.getURL()),
    };
  }

  function sourceCheckStatus(errorCode) {
    if (errorCode === "browser_source_login_required") return "login_required";
    if (errorCode === "browser_source_scope_blocked") return "blocked";
    if (errorCode === "browser_source_page_changed") return "page_changed";
    return "error";
  }

  function cancelSourceChecks(reason = "browser_source_cancelled") {
    const errorCode = String(reason || "browser_source_cancelled").slice(0, 120);
    let restoredAny = false;
    for (const [sourceId, worker] of sourceWorkers.entries()) {
      const current = findInformationSource(informationSources, sourceId);
      if (current && current.status === "checking") {
        const restored = upsertInformationSource(informationSources, {
          ...current,
          status: worker.previous_status,
          error_code: worker.previous_error_code,
        });
        if (!restored.error_code) {
          informationSources = restored.store;
          restoredAny = true;
        }
      }
      worker.cancel(errorCode);
    }
    if (restoredAny) scheduleSourcesWrite();
    // Keep worker permission records until each async teardown reaches its
    // finally block so a late will-download event cannot lose its deny scope.
    sourceChecks.clear();
  }

  async function checkInformationSource(reference, { agentName = "" } = {}) {
    const source = findInformationSource(informationSources, reference);
    if (!source) {
      return { ok: false, error_code: "browser_source_missing" };
    }
    if (agentName && !sourceAllowedForAgent(source, agentName)) {
      return { ok: false, error_code: "browser_source_agent_forbidden" };
    }
    if (agentName && !source.permissions.refresh) {
      return { ok: false, error_code: "browser_source_refresh_not_allowed" };
    }
    if (locked) {
      return { ok: false, error_code: "browser_locked" };
    }
    if (sourceChecks.has(source.id)) return sourceChecks.get(source.id);

    const operation = (async () => {
      const checking = upsertInformationSource(informationSources, {
        ...source,
        status: "checking",
        error_code: "",
      });
      if (!checking.error_code) {
        informationSources = checking.store;
        scheduleSourcesWrite();
        publish({ event: "source_checking", source_id: source.id });
      }
      let worker = null;
      let sourceCheckTimer = null;
      let sourceCheckCancelled = "";
      let sourceScopeViolation = "";
      let sourceWorkerContentsId = 0;
      try {
        worker = new WebContentsView({
          webPreferences: {
            partition: BROWSER_PARTITION,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            webviewTag: false,
            allowRunningInsecureContent: false,
            backgroundThrottling: false,
          },
        });
        if (typeof worker.setBounds === "function") {
          worker.setBounds({ x: 0, y: 0, width: 1280, height: 900 });
        }
        const contents = worker.webContents;
        if (typeof contents.setAudioMuted === "function") contents.setAudioMuted(true);
        sourceWorkerContentsId = Number(contents.id);
        sourceWorkerPermissions.set(sourceWorkerContentsId, {
          download: source.permissions.download === true,
          source_id: source.id,
        });
        sourceWorkers.set(source.id, {
          view: worker,
          contents_id: sourceWorkerContentsId,
          previous_status: source.status,
          previous_error_code: source.error_code,
          cancel(reason) {
            sourceCheckCancelled = String(reason || "browser_source_cancelled").slice(0, 120);
            if (!contents.isDestroyed()) {
              try {
                contents.close();
              } catch (_error) {
                /* cancellation teardown is best effort */
              }
            }
          },
        });
        contents.setWindowOpenHandler(() => ({ action: "deny" }));
        const sourceNavigationAllowed = (candidate) => {
          const normalised = normaliseSourceUrl(candidate);
          if (!normalised || sourceOrigin(normalised) !== source.origin) return false;
          return (
            source.permissions.same_origin_navigation === true ||
            normalised === source.url
          );
        };
        const guardSourceNavigation = (event, candidate) => {
          if (sourceNavigationAllowed(candidate)) return;
          sourceScopeViolation = "browser_source_scope_blocked";
          if (event && typeof event.preventDefault === "function") event.preventDefault();
        };
        contents.on("will-navigate", guardSourceNavigation);
        contents.on("will-redirect", guardSourceNavigation);
        const target = String(source.url);
        await Promise.race([
          contents.loadURL(target),
          new Promise((_, reject) => {
            sourceCheckTimer = setTimeout(() => {
              reject(Object.assign(new Error("Browser source check timed out"), {
                code: "browser_source_timeout",
              }));
            }, SOURCE_CHECK_TIMEOUT_MS);
            if (typeof sourceCheckTimer.unref === "function") sourceCheckTimer.unref();
          }),
        ]);
        if (sourceCheckCancelled) {
          throw Object.assign(new Error("Browser source check cancelled"), {
            code: sourceCheckCancelled,
          });
        }
        if (sourceScopeViolation) {
          throw Object.assign(new Error("Browser source left its approved scope"), {
            code: sourceScopeViolation,
          });
        }
        const finalUrl = contents.getURL();
        if (sourceOrigin(finalUrl) !== source.origin) {
          throw Object.assign(new Error("Browser source left its approved origin"), {
            code: "browser_source_scope_blocked",
          });
        }
        if (
          source.permissions.same_origin_navigation !== true &&
          normaliseSourceUrl(finalUrl) !== source.url
        ) {
          throw Object.assign(new Error("Browser source left its approved page"), {
            code: "browser_source_scope_blocked",
          });
        }
        const snapshot = await sourceSnapshotFromContents(contents);
        if (snapshot.login_state === "login_required") {
          throw Object.assign(new Error("Browser information source requires sign-in"), {
            code: "browser_source_login_required",
          });
        }
        snapshot.changed = Boolean(
          source.snapshot &&
          source.snapshot.content_sha256 &&
          source.snapshot.content_sha256 !== snapshot.content_sha256
        );
        const updated = updateInformationSourceCheck(informationSources, source.id, {
          ok: true,
          snapshot,
        });
        informationSources = updated.store;
        scheduleSourcesWrite();
        recordBrowserAudit({
          actor: agentName ? "agent" : "human",
          agent_name: agentName,
          action: "information_source_check",
          origin: source.origin,
          outcome: snapshot.login_state === "login_required" ? "login_required" : "ok",
          detail: { source_id: source.id, changed: snapshot.changed },
        });
        publish({ event: "source_checked", source_id: source.id });
        return {
          ok: true,
          retrieval: "live",
          source: publicInformationSource(updated.source),
          snapshot,
        };
      } catch (error) {
        if (sourceCheckCancelled) {
          const current = findInformationSource(informationSources, source.id);
          let cancellationSource = current;
          const trackedWorker = sourceWorkers.get(source.id);
          if (
            current &&
            current.status === "checking" &&
            trackedWorker &&
            trackedWorker.view === worker
          ) {
            const restored = upsertInformationSource(informationSources, {
              ...current,
              status: source.status,
              error_code: source.error_code,
            });
            if (!restored.error_code) {
              informationSources = restored.store;
              cancellationSource = restored.source;
              scheduleSourcesWrite();
              publish({
                event: "source_check_cancelled",
                source_id: source.id,
                error_code: sourceCheckCancelled,
              });
            }
          }
          return {
            ok: false,
            error_code: sourceCheckCancelled,
            source: cancellationSource ? publicInformationSource(cancellationSource) : null,
          };
        }
        const errorCode = String(
          sourceScopeViolation ||
          error && error.code ||
          "browser_source_check_failed"
        ).slice(0, 120);
        const updated = updateInformationSourceCheck(informationSources, source.id, {
          ok: false,
          error_code: errorCode,
          status: sourceCheckStatus(errorCode),
        });
        informationSources = updated.store;
        scheduleSourcesWrite();
        recordBrowserAudit({
          actor: agentName ? "agent" : "human",
          agent_name: agentName,
          action: "information_source_check",
          origin: source.origin,
          outcome: errorCode,
          detail: { source_id: source.id },
        });
        publish({ event: "source_check_failed", source_id: source.id, error_code: errorCode });
        return { ok: false, error_code: errorCode, source: publicInformationSource(updated.source) };
      } finally {
        if (sourceCheckTimer) clearTimeout(sourceCheckTimer);
        if (sourceWorkerContentsId) sourceWorkerPermissions.delete(sourceWorkerContentsId);
        const trackedWorker = sourceWorkers.get(source.id);
        if (trackedWorker && trackedWorker.view === worker) sourceWorkers.delete(source.id);
        if (worker && worker.webContents && !worker.webContents.isDestroyed()) {
          try {
            worker.webContents.close();
          } catch (_error) {
            /* worker teardown is best effort */
          }
        }
      }
    })();
    sourceChecks.set(source.id, operation);
    try {
      return await operation;
    } finally {
      if (sourceChecks.get(source.id) === operation) sourceChecks.delete(source.id);
    }
  }

  async function resolveInformationSource(reference, { agentName = "" } = {}) {
    if (locked) return { ok: false, error_code: "browser_locked" };
    const source = findInformationSource(informationSources, reference);
    if (!source) return { ok: false, error_code: "browser_source_missing" };
    if (agentName && !sourceAllowedForAgent(source, agentName)) {
      return { ok: false, error_code: "browser_source_agent_forbidden" };
    }
    const mode = ["live", "fresh", "cached"].includes(reference && reference.mode)
      ? reference.mode
      : "fresh";
    if (mode === "cached" || (mode === "fresh" && informationSourceCacheIsFresh(source))) {
      if (!source.snapshot || !source.snapshot.context) {
        return { ok: false, error_code: "browser_source_cache_missing" };
      }
      recordBrowserAudit({
        actor: agentName ? "agent" : "human",
        agent_name: agentName,
        action: "information_source_cached_read",
        origin: source.origin,
        outcome: "ok",
        detail: { source_id: source.id, requested_mode: mode },
      });
      return {
        ok: true,
        retrieval: "cached",
        source: publicInformationSource(source),
        snapshot: { ...source.snapshot },
      };
    }
    return checkInformationSource(source.id, { agentName });
  }

  async function saveCurrentInformationSource(payload = {}) {
    if (locked) return { ok: false, error_code: "browser_locked" };
    const record = activeRecord();
    if (!record || record.private === true) {
      return { ok: false, error_code: "browser_source_private_tab" };
    }
    const contents = activeContents();
    if (!contents) return { ok: false, error_code: "browser_page_unavailable" };
    const url = contents.getURL();
    if (!isRecordableUrl(url)) {
      return { ok: false, error_code: "browser_source_url_invalid" };
    }
    const name = String(payload.name || contents.getTitle() || new URL(url).hostname)
      .trim()
      .slice(0, 120);
    const alias = normaliseSourceAlias(payload.alias || name || new URL(url).hostname);
    const snapshot = await sourceSnapshotFromContents(contents);
    if (snapshot.login_state === "login_required") {
      return { ok: false, error_code: "browser_source_login_required" };
    }
    const existing = payload.id
      ? findInformationSource(informationSources, payload.id)
      : null;
    snapshot.changed = Boolean(
      existing &&
      existing.snapshot &&
      existing.snapshot.content_sha256 &&
      existing.snapshot.content_sha256 !== snapshot.content_sha256
    );
    const result = upsertInformationSource(informationSources, {
      id: payload.id,
      name,
      alias,
      url,
      instructions: payload.instructions,
      freshness_minutes: payload.freshness_minutes,
      permissions: payload.permissions,
      allowed_agents: payload.allowed_agents,
      status: snapshot.login_state === "login_required" ? "login_required" : "ready",
      last_checked_at: snapshot.checked_at,
      last_success_at: snapshot.checked_at,
      snapshot,
    });
    if (result.error_code) return { ok: false, error_code: result.error_code };
    informationSources = result.store;
    scheduleSourcesWrite();
    void updateBridge();
    recordBrowserAudit({
      actor: "human",
      action: result.created ? "information_source_create" : "information_source_update",
      tab_id: activeTabId || "",
      origin: safeOrigin(url),
      outcome: "ok",
      detail: { source_id: result.source.id, alias: result.source.alias },
    });
    return publish({
      event: result.created ? "source_created" : "source_updated",
      source: publicInformationSource(result.source),
    });
  }

  function removeSavedInformationSource(reference) {
    if (locked) return { ok: false, error_code: "browser_locked" };
    const existing = findInformationSource(informationSources, reference);
    const worker = existing ? sourceWorkers.get(existing.id) : null;
    if (worker) {
      worker.cancel("browser_source_removed");
      sourceChecks.delete(existing.id);
    }
    const result = removeInformationSource(informationSources, reference);
    if (result.error_code) return { ok: false, error_code: result.error_code };
    informationSources = result.store;
    scheduleSourcesWrite();
    void updateBridge();
    recordBrowserAudit({
      actor: "human",
      action: "information_source_remove",
      outcome: "ok",
      detail: { source_id: result.removed.id },
    });
    return publish({ event: "source_removed", source_id: result.removed.id });
  }

  function publicHandoffs() {
    return [...liveHandoffs.values()]
      .map(publicHandoff)
      .filter(Boolean)
      .sort((left, right) => String(right.updated_at).localeCompare(String(left.updated_at)));
  }

  function pauseAllLiveHandoffs(reason) {
    const now = new Date().toISOString();
    for (const lease of activeHandoffs()) {
      lease.status = "paused";
      lease.pause_reason = String(reason || "browser_locked").slice(0, 80);
      lease.updated_at = now;
      liveHandoffs.set(lease.id, lease);
      cancelHandoffApprovals(lease.id, reason);
    }
    clearAgentOccupancy();
    scheduleHandoffExpiryCheck();
  }

  function stopLiveHandoffsForTab(tabId, reason = "tab_closed") {
    const id = String(tabId || "").trim();
    const now = new Date().toISOString();
    for (const lease of liveHandoffs.values()) {
      if (
        lease.tab_id !== id ||
        !["dispatching", "active", "paused"].includes(lease.status)
      ) {
        continue;
      }
      lease.status = "stopped";
      lease.pause_reason = String(reason).slice(0, 80);
      lease.updated_at = now;
      liveHandoffs.set(lease.id, lease);
      cancelHandoffApprovals(lease.id, reason);
    }
    cancelPendingPasswordFills({ tabId: id, reason });
    clearAgentOccupancy(id);
    scheduleHandoffExpiryCheck();
  }

  function pauseLiveHandoffForHumanInput(tabId, reason) {
    const id = String(tabId || "").trim();
    if (!id || agentInputTabs.has(id)) return false;
    const lease = activeHandoffForTab(id);
    if (!lease) return false;
    lease.status = "paused";
    lease.pause_reason = String(reason || "human_input").slice(0, 80);
    lease.updated_at = new Date().toISOString();
    liveHandoffs.set(lease.id, lease);
    cancelHandoffApprovals(lease.id, lease.pause_reason);
    clearAgentOccupancy(id);
    recordBrowserAudit({
      actor: "human",
      action: "live_tab_handoff_auto_pause",
      tab_id: id,
      origin: safeOrigin(contentsForTab(id)?.getURL()),
      outcome: "ok",
      detail: { handoff_id: lease.id, reason: lease.pause_reason },
    });
    void updateBridge();
    scheduleHandoffExpiryCheck();
    publish({ event: "handoff_paused", handoff: publicHandoff(lease) });
    return true;
  }

  async function handoffAgentOptions() {
    try {
      const response = await listHandoffAgents();
      const payload = response && response.ok === true && response.result
        ? response.result
        : response;
      const agents = Array.isArray(payload && payload.agents) ? payload.agents : [];
      return {
        ok: true,
        agents: agents
          .filter((item) => item && typeof item === "object")
          .map((item) => ({
            name: String(item.name || item.id || "").trim().slice(0, 120),
            label: String(item.label || item.display_name || item.name || item.id || "")
              .trim()
              .slice(0, 160),
            online: item.online !== false,
            primary: item.primary === true,
          }))
          .filter((item) => item.name),
      };
    } catch (error) {
      return {
        ok: false,
        error_code: String(error && error.code || "browser_handoff_agents_unavailable").slice(0, 120),
        agents: [],
      };
    }
  }

  async function startLiveHandoff(payload = {}) {
    if (locked) return { ok: false, error_code: "browser_locked" };
    const record = activeRecord();
    if (!record || record.private === true) {
      return { ok: false, error_code: "browser_handoff_private_tab" };
    }
    const contents = activeContents();
    if (!contents) return { ok: false, error_code: "browser_page_unavailable" };
    const available = await handoffAgentOptions();
    if (!available.ok) return available;
    const agentName = String(payload.agent_name || "").trim().slice(0, 120);
    const agent = available.agents.find((item) => item.name === agentName && item.online);
    if (!agent) return { ok: false, error_code: "browser_handoff_agent_unavailable" };
    const snapshot = await handoffSnapshotFromContents(contents);
    const created = createHandoff({
      tab_id: activeTabId,
      agent_name: agentName,
      task: payload.task,
      permission: payload.permission,
      confirm_high_impact: true,
      snapshot,
    });
    if (created.error_code) return { ok: false, error_code: created.error_code };
    for (const existing of retainedHandoffs()) {
      if (existing.tab_id !== activeTabId) continue;
      existing.status = "stopped";
      existing.pause_reason = "replaced";
      existing.updated_at = new Date().toISOString();
      liveHandoffs.set(existing.id, existing);
      cancelHandoffApprovals(existing.id, "replaced");
    }
    const lease = created.handoff;
    liveHandoffs.set(lease.id, lease);
    scheduleHandoffExpiryCheck();
    agentTakeoverHold = false;
    await updateBridge();
    const descriptor = bridgeServer.status().descriptor_file;
    let response;
    try {
      response = await dispatchHandoff({
        ...publicHandoff(lease),
        descriptor,
      });
    } catch (error) {
      response = {
        ok: false,
        error_code: String(error && error.code || "browser_handoff_dispatch_failed").slice(0, 120),
      };
    }
    const dispatched = response && response.ok === true && response.result
      ? response.result
      : response;
    if (!dispatched || dispatched.ok === false || dispatched.accepted !== true) {
      lease.status = "stopped";
      lease.pause_reason = String(
        dispatched && dispatched.error_code || response && response.error_code || "dispatch_failed"
      ).slice(0, 80);
      lease.updated_at = new Date().toISOString();
      liveHandoffs.set(lease.id, lease);
      cancelHandoffApprovals(lease.id, "dispatch_failed");
      scheduleHandoffExpiryCheck();
      await updateBridge();
      return publish({
        ok: false,
        error_code: lease.pause_reason,
        event: "handoff_failed",
        handoff: publicHandoff(lease),
      });
    }
    lease.status = "active";
    lease.request_id = String(dispatched.request_id || "").slice(0, 160);
    lease.updated_at = new Date().toISOString();
    liveHandoffs.set(lease.id, lease);
    scheduleHandoffExpiryCheck();
    recordBrowserAudit({
      actor: "human",
      action: "live_tab_handoff",
      tab_id: lease.tab_id,
      origin: safeOrigin(snapshot.url),
      outcome: "ok",
      detail: {
        handoff_id: lease.id,
        agent_name: lease.agent_name,
        permission: lease.permission,
      },
    });
    return publish({
      event: "handoff_started",
      handoff: publicHandoff(lease),
    });
  }

  async function controlLiveHandoff(payload = {}) {
    if (locked) return { ok: false, error_code: "browser_locked" };
    const id = String(payload.id || payload.handoff_id || "").trim();
    const lease = liveHandoffs.get(id)
      || activeHandoffForTab(String(payload.tab_id || activeTabId || ""));
    if (!lease) return { ok: false, error_code: "browser_handoff_missing" };
    const action = String(payload.action || "").trim().toLowerCase();
    if (!["pause", "resume", "stop", "takeover"].includes(action)) {
      return { ok: false, error_code: "browser_handoff_control_invalid" };
    }
    const allowedStates = action === "resume"
      ? new Set(["paused"])
      : action === "stop"
        ? new Set(["dispatching", "active", "paused"])
        : action === "takeover"
          ? new Set(["dispatching", "active", "paused"])
          : new Set(["dispatching", "active"]);
    if (!allowedStates.has(lease.status)) {
      return { ok: false, error_code: "browser_handoff_control_invalid_state" };
    }
    lease.status = action === "resume"
      ? "active"
      : action === "stop"
        ? "stopped"
        : "paused";
    lease.pause_reason = action === "takeover" ? "human_takeover" : action === "pause" ? "human_pause" : "";
    lease.updated_at = new Date().toISOString();
    if (action === "resume") {
      lease.expires_at = new Date(Date.now() + HANDOFF_LEASE_IDLE_MS).toISOString();
      agentTakeoverHold = false;
    }
    liveHandoffs.set(lease.id, lease);
    if (action !== "resume") cancelHandoffApprovals(lease.id, action);
    scheduleHandoffExpiryCheck();
    if (!handoffIsActive(lease)) clearAgentOccupancy(lease.tab_id);
    await updateBridge();
    recordBrowserAudit({
      actor: "human",
      action: `live_tab_handoff_${action}`,
      tab_id: lease.tab_id,
      origin: safeOrigin(contentsForTab(lease.tab_id)?.getURL()),
      outcome: "ok",
      detail: { handoff_id: lease.id, agent_name: lease.agent_name },
    });
    return publish({
      event: `handoff_${action}`,
      handoff: publicHandoff(lease),
    });
  }

  function resolveHandoffApproval(payload = {}) {
    if (locked) return { ok: false, error_code: "browser_locked" };
    pruneHandoffApprovals();
    const id = String(payload.id || payload.approval_id || "").trim();
    const decision = String(payload.decision || "").trim().toLowerCase();
    const approval = handoffApprovals.get(id);
    if (!approval || approval.status !== "pending") {
      return { ok: false, error_code: "browser_handoff_confirmation_missing" };
    }
    if (!["approve", "deny"].includes(decision)) {
      return { ok: false, error_code: "browser_handoff_confirmation_invalid" };
    }
    const lease = liveHandoffs.get(approval.handoff_id);
    if (
      !lease ||
      !handoffIsActive(lease) ||
      lease.tab_id !== approval.tab_id
    ) {
      handoffApprovals.delete(approval.id);
      return { ok: false, error_code: "browser_handoff_confirmation_missing" };
    }
    approval.status = decision === "approve" ? "approved" : "denied";
    approval.updated_at = new Date().toISOString();
    approval.expires_at = new Date(Date.now() + HANDOFF_APPROVAL_TTL_MS).toISOString();
    handoffApprovals.set(approval.id, approval);
    recordBrowserAudit({
      actor: "human",
      action: `live_tab_handoff_confirmation_${decision}`,
      tab_id: approval.tab_id,
      origin: safeOrigin(contentsForTab(approval.tab_id)?.getURL()),
      outcome: approval.status,
      detail: {
        handoff_id: approval.handoff_id,
        approval_id: approval.id,
        action: approval.action,
        kind: approval.kind,
      },
    });
    return publish({
      event: `handoff_confirmation_${approval.status}`,
      handoff_approval: publicHandoffApproval(approval),
    });
  }

  function agentHandoffStatus(payload, agentName) {
    const id = String(payload.handoff_id || "").trim();
    const lease = (id && liveHandoffs.get(id)) || activeHandoffForAgent(agentName);
    if (!lease || lease.agent_name !== agentName) {
      return { ok: false, error_code: "browser_handoff_missing" };
    }
    const approval = latestHandoffApproval({ handoffId: lease.id });
    return {
      ok: true,
      handoff: publicHandoff(lease),
      pending_confirmation: approval ? publicHandoffApproval(approval) : null,
    };
  }

  function completeAgentHandoff(payload, agentName) {
    const id = String(payload.handoff_id || "").trim();
    const lease = (id && liveHandoffs.get(id)) || activeHandoffForAgent(agentName);
    if (!lease || lease.agent_name !== agentName || !handoffIsActive(lease)) {
      return { ok: false, error_code: "browser_handoff_missing" };
    }
    lease.status = "completed";
    lease.updated_at = new Date().toISOString();
    lease.completion_summary = String(payload.summary || "").trim().slice(0, 2_000);
    liveHandoffs.set(lease.id, lease);
    cancelHandoffApprovals(lease.id, "completed");
    scheduleHandoffExpiryCheck();
    clearAgentOccupancy(lease.tab_id);
    recordBrowserAudit({
      actor: "agent",
      agent_name: agentName,
      action: "live_tab_handoff_complete",
      tab_id: lease.tab_id,
      origin: safeOrigin(contentsForTab(lease.tab_id)?.getURL()),
      outcome: "ok",
      detail: { handoff_id: lease.id },
    });
    void updateBridge();
    publish({ event: "handoff_completed", handoff: publicHandoff(lease) });
    return { ok: true, handoff: publicHandoff(lease) };
  }

  function publicOccupancy() {
    return [...agentOccupancy.values()].map((item) => ({
      tab_id: item.tab_id,
      agent_name: item.agent_name,
      action: item.action,
      since: item.since,
      active: item.tab_id === activeTabId,
    }));
  }

  function markAgentOccupancy(tabId, agentName, actionName) {
    const id = String(tabId || "").trim();
    if (!id) return;
    agentOccupancy.set(id, {
      tab_id: id,
      agent_name: String(agentName || "agent").slice(0, 120),
      action: String(actionName || "").slice(0, 80),
      since: new Date().toISOString(),
    });
    publish({ event: "agent_occupancy" });
  }

  function clearAgentOccupancy(tabId = "") {
    if (tabId) agentOccupancy.delete(String(tabId));
    else agentOccupancy.clear();
  }

  function scheduleAuditWrite() {
    if (auditWriteTimer) clearTimeout(auditWriteTimer);
    auditWriteTimer = setTimeout(() => {
      auditWriteTimer = null;
      try {
        actionAudit = writeAudit(auditFile, actionAudit);
      } catch (error) {
        logger.warn("[workbench.browser] Audit log could not be saved", {
          error_code: String(error && error.code || "audit_write_failed").slice(0, 80),
        });
      }
    }, 400);
    if (typeof auditWriteTimer.unref === "function") auditWriteTimer.unref();
  }

  function recordBrowserAudit(entry) {
    actionAudit = appendAudit(actionAudit, entry || {});
    scheduleAuditWrite();
  }

  function assertAgentNavigationAllowed(url) {
    const result = isAgentNavigationAllowed(domainPolicy, url);
    if (!result.allowed) {
      throw Object.assign(
        new Error(`Agent navigation blocked for host ${result.host || "unknown"} (${result.reason})`),
        { code: "browser_domain_policy_blocked", host: result.host, reason: result.reason }
      );
    }
    return result;
  }

  function humanTakeover() {
    if (locked) return publish({ ok: false, error_code: "browser_locked" });
    const handoff = retainedHandoffForTab(activeTabId);
    if (handoff) {
      return controlLiveHandoff({
        id: handoff.id,
        action: "takeover",
      });
    }
    clearAgentOccupancy();
    agentTakeoverHold = true;
    recordBrowserAudit({
      actor: "human",
      action: "takeover",
      tab_id: activeTabId || "",
      origin: safeOrigin(activeContents() ? activeContents().getURL() : ""),
      outcome: "ok",
    });
    touch("takeover");
    return publish({ event: "agent_takeover", agent_takeover_hold: true });
  }

  async function exportActivePdf() {
    if (locked) return { ok: false, error_code: "browser_locked" };
    const contents = activeContents();
    if (!contents || typeof contents.printToPDF !== "function") {
      return { ok: false, error_code: "browser_pdf_unavailable" };
    }
    const pdf = await contents.printToPDF({
      printBackground: true,
      pageSize: "A4",
    });
    const fileName = `page_${Date.now()}.pdf`;
    const savePath = path.join(evidenceDirectory, fileName);
    fs.writeFileSync(savePath, pdf, { mode: 0o600 });
    recordBrowserAudit({
      actor: "human",
      action: "export_pdf",
      tab_id: activeTabId || "",
      origin: safeOrigin(contents.getURL()),
      outcome: "ok",
      detail: { path: savePath },
    });
    return { ok: true, path: savePath, filename: fileName };
  }

  function browserStrings() {
    const keys = [
      "browser_window_title",
      "browser_pin_setup_title",
      "browser_pin_setup_note",
      "browser_pin_label",
      "browser_pin_confirm_label",
      "browser_pin_unlock_title",
      "browser_pin_unlock_note",
      "browser_pin_required",
      "local_pin_format_flexible",
      "browser_pin_incorrect",
      "browser_pin_cooldown",
      "browser_pin_mismatch",
      "browser_pin_already_configured",
      "browser_pin_not_configured",
      "browser_pin_request_failed",
      "browser_set_pin",
      "browser_unlock",
      "browser_lock",
      "browser_menu",
      "browser_reset",
      "browser_reset_confirm_title",
      "browser_reset_confirm_message",
      "browser_reset_confirm",
      "browser_cancel",
      "browser_address_label",
      "browser_address_placeholder",
      "browser_connection_secure",
      "browser_connection_not_secure",
      "browser_back",
      "browser_forward",
      "browser_reload",
      "browser_stop_loading",
      "browser_agent_control",
      "browser_agent_connected",
      "browser_agent_disconnected",
      "browser_loading",
      "browser_new_tab",
      "browser_reopen_closed_tab",
      "browser_close_tab",
      "browser_tabs_label",
      "browser_tab_untitled",
      "browser_history",
      "browser_history_title",
      "browser_history_search",
      "browser_history_empty",
      "browser_history_clear",
      "browser_history_clear_confirm",
      "browser_history_delete",
      "browser_history_open",
      "browser_history_recently_closed",
      "browser_history_restore",
      "browser_history_close_panel",
      "browser_history_no_results",
      "browser_bookmarks",
      "browser_bookmarks_title",
      "browser_bookmarks_search",
      "browser_bookmarks_empty",
      "browser_bookmarks_no_results",
      "browser_bookmarks_star",
      "browser_bookmarks_unstar",
      "browser_bookmarks_bar_toggle",
      "browser_bookmarks_show_bar",
      "browser_bookmarks_hide_bar",
      "browser_bookmarks_pin_to_bar",
      "browser_bookmarks_unpin_from_bar",
      "browser_bookmarks_bar_empty",
      "browser_bookmarks_bar_empty_action",
      "browser_bookmarks_open",
      "browser_bookmarks_edit",
      "browser_bookmarks_delete",
      "browser_bookmarks_delete_folder_confirm",
      "browser_bookmarks_new_folder",
      "browser_bookmarks_new_folder_title",
      "browser_bookmarks_edit_title",
      "browser_bookmarks_edit_folder",
      "browser_bookmarks_name",
      "browser_bookmarks_location",
      "browser_bookmarks_view_folder",
      "browser_bookmarks_other_folder",
      "browser_bookmarks_bar_folder",
      "browser_bookmarks_folder_empty",
      "browser_bookmarks_items",
      "browser_bookmarks_save",
      "browser_bookmarks_cancel",
      "browser_bookmarks_url",
      "browser_bookmarks_export",
      "browser_bookmarks_import",
      "browser_bookmarks_close_panel",
      "browser_bookmarks_bar_label",
      "browser_bookmarks_manage",
      "browser_find",
      "browser_find_placeholder",
      "browser_find_next",
      "browser_find_previous",
      "browser_find_close",
      "browser_find_matches",
      "browser_downloads",
      "browser_downloads_title",
      "browser_downloads_empty",
      "browser_downloads_open",
      "browser_downloads_show",
      "browser_downloads_cancel",
      "browser_downloads_clear",
      "browser_downloads_close_panel",
      "browser_permissions",
      "browser_permissions_title",
      "browser_permissions_empty",
      "browser_permissions_allow",
      "browser_permissions_deny",
      "browser_permissions_clear_origin",
      "browser_permissions_clear_all",
      "browser_permissions_close_panel",
      "browser_permissions_recent",
      "browser_new_private_tab",
      "browser_tab_private",
      "browser_passwords",
      "browser_passwords_title",
      "browser_passwords_empty",
      "browser_passwords_save",
      "browser_passwords_fill",
      "browser_passwords_delete",
      "browser_passwords_generate",
      "browser_passwords_export",
      "browser_passwords_export_confirm",
      "browser_passwords_username",
      "browser_passwords_password",
      "browser_passwords_close_panel",
      "browser_passwords_approve_fill",
      "browser_passwords_deny_fill",
      "browser_passwords_pending_fill",
      "browser_passwords_locked_note",
      "browser_agent_occupancy",
      "browser_agent_takeover",
      "browser_agent_takeover_done",
      "browser_handoff",
      "browser_handoff_controlling",
      "browser_handoff_paused_action",
      "browser_handoff_title",
      "browser_handoff_note",
      "browser_handoff_agent",
      "browser_handoff_task",
      "browser_handoff_task_placeholder",
      "browser_handoff_permission",
      "browser_handoff_permission_read",
      "browser_handoff_permission_fill",
      "browser_handoff_permission_operate",
      "browser_handoff_confirm_high_impact",
      "browser_handoff_start",
      "browser_handoff_pause",
      "browser_handoff_resume",
      "browser_handoff_stop",
      "browser_handoff_close_panel",
      "browser_handoff_active",
      "browser_handoff_preserved",
      "browser_handoff_agent_unavailable",
      "browser_handoff_started",
      "browser_handoff_completed",
      "browser_handoff_status_paused",
      "browser_handoff_status_starting",
      "browser_handoff_status_active",
      "browser_handoff_confirmation_title",
      "browser_handoff_confirmation_text",
      "browser_handoff_confirmation_approve",
      "browser_handoff_confirmation_deny",
      "browser_sources",
      "browser_sources_set",
      "browser_sources_set_done",
      "browser_sources_title",
      "browser_sources_note",
      "browser_sources_name",
      "browser_sources_alias",
      "browser_sources_alias_note",
      "browser_sources_instructions",
      "browser_sources_instructions_placeholder",
      "browser_sources_freshness",
      "browser_sources_allowed_agent",
      "browser_sources_all_agents",
      "browser_sources_allow_refresh",
      "browser_sources_allow_navigation",
      "browser_sources_save",
      "browser_sources_update",
      "browser_sources_check",
      "browser_sources_open",
      "browser_sources_delete",
      "browser_sources_delete_confirm",
      "browser_sources_checked",
      "browser_sources_empty",
      "browser_sources_close_panel",
      "browser_sources_private_blocked",
      "browser_sources_reference",
      "browser_sources_status_ready",
      "browser_sources_status_checking",
      "browser_sources_status_login_required",
      "browser_sources_status_never_checked",
      "browser_sources_status_blocked",
      "browser_sources_status_page_changed",
      "browser_sources_status_error",
      "browser_audit",
      "browser_audit_title",
      "browser_audit_empty",
      "browser_audit_clear",
      "browser_audit_close_panel",
      "browser_policy",
      "browser_policy_title",
      "browser_policy_mode_open",
      "browser_policy_mode_allowlist",
      "browser_policy_deny",
      "browser_policy_allow",
      "browser_policy_add",
      "browser_policy_remove",
      "browser_policy_close_panel",
      "browser_page_summary",
      "browser_page_summary_title",
      "browser_page_summary_empty",
      "browser_page_summary_headings",
      "browser_page_summary_excerpt",
      "browser_page_summary_details",
      "browser_page_summary_details_label",
      "browser_page_summary_copy",
      "browser_page_summary_close",
      "browser_page_summary_copied",
      "browser_more_tools",
      "browser_zoom",
      "browser_zoom_in",
      "browser_zoom_out",
      "browser_zoom_reset",
      "browser_export_pdf",
      "browser_export_pdf_done",
      "browser_action_failed",
      "browser_tab_limit_message",
    ];
    return Object.fromEntries(keys.map((key) => [key, text(key)]));
  }

  function chromeHeight() {
    return (
      BROWSER_CHROME_HEIGHT +
      (isBookmarkBarVisible(bookmarkStore) && !locked
        ? BOOKMARK_BAR_HEIGHT
        : 0) +
      (findOpen && !locked ? FIND_BAR_HEIGHT : 0)
    );
  }

  function shelfHeight() {
    if (locked) return 0;
    const active = listDownloads(downloadStore).active_count;
    const panelOpen = openPanel === "downloads";
    return active > 0 || panelOpen ? DOWNLOAD_SHELF_HEIGHT : 0;
  }

  function sidePanelWidth() {
    if (
      locked ||
      !openPanel ||
      !browserWindow ||
      browserWindow.isDestroyed()
    ) {
      return 0;
    }
    const [width] = browserWindow.getContentSize();
    return browserSidePanelWidth(width);
  }

  function snapshotSession() {
    const tabs = [];
    const known = new Set();
    for (const meta of tabSession.tabs) {
      const live = tabViews.get(meta.tab_id);
      if (live && live.private === true) continue;
      const contents =
        live && live.view && !live.view.webContents.isDestroyed()
          ? live.view.webContents
          : null;
      tabs.push({
        tab_id: meta.tab_id,
        url: contents ? contents.getURL() || meta.url : meta.url || preferences.last_url,
        title: contents ? contents.getTitle() || meta.title : meta.title || "",
        pinned: meta.pinned === true,
        last_active_at:
          meta.tab_id === activeTabId
            ? new Date().toISOString()
            : meta.last_active_at || new Date().toISOString(),
      });
      known.add(meta.tab_id);
    }
    for (const [tabId, live] of tabViews.entries()) {
      if (known.has(tabId) || live.private === true) continue;
      const contents =
        live.view && !live.view.webContents.isDestroyed() ? live.view.webContents : null;
      tabs.push({
        tab_id: tabId,
        url: contents ? contents.getURL() || live.url : live.url || preferences.last_url,
        title: contents ? contents.getTitle() : live.title || "",
        pinned: false,
        last_active_at: new Date().toISOString(),
      });
    }
    // If only private tabs exist, keep a durable home tab so session restore stays valid.
    if (!tabs.length) {
      return emptySession(preferences.last_url || DEFAULT_HOME_URL);
    }
    let active = activeTabId;
    if (!tabs.some((tab) => tab.tab_id === active)) {
      active = tabs[0].tab_id;
    }
    return normaliseSession(
      {
        schema_version: 1,
        active_tab_id: active || "",
        tabs,
      },
      preferences.last_url || DEFAULT_HOME_URL
    );
  }

  function publicState(extra = {}) {
    const pin = pinStore.snapshot();
    const contents = activeContents();
    const active = activeRecord();
    const sessionSnapshot = snapshotSession();
    let tabs = publicTabs(sessionSnapshot, liveById()).map((tab) => ({
      ...tab,
      active: tab.tab_id === activeTabId,
    }));
    // Ensure live private tabs appear even when session snapshot has none of them.
    for (const [tabId, live] of liveById().entries()) {
      if (tabs.some((tab) => tab.tab_id === tabId)) continue;
      tabs.push({
        tab_id: tabId,
        url: live.url || "",
        title: live.title || "",
        pinned: false,
        loading: !!live.loading,
        active: tabId === activeTabId,
        can_go_back: !!live.can_go_back,
        can_go_forward: !!live.can_go_forward,
        private: !!live.private,
      });
    }
    if (!locked && tabViews.size > 0) {
      const liveOrder = [...tabViews.keys()];
      tabs = tabs
        .filter((tab) => tabViews.has(tab.tab_id))
        .sort(
          (left, right) =>
            liveOrder.indexOf(left.tab_id) - liveOrder.indexOf(right.tab_id)
        );
    }
    return {
      ok: true,
      configured: pin.configured,
      failed_attempts: pin.failed_attempts,
      retry_after_ms: pin.retry_after_ms,
      locked,
      browser_open: !!(browserWindow && !browserWindow.isDestroyed()),
      url: contents
        ? contents.getURL() || (active && active.url) || preferences.last_url
        : preferences.last_url,
      title: contents ? contents.getTitle() || (active && active.title) || "" : "",
      loading: !!(contents && contents.isLoading()),
      can_go_back: !!(contents && contents.navigationHistory.canGoBack()),
      can_go_forward: !!(contents && contents.navigationHistory.canGoForward()),
      zoom_percent: Math.round(
        (contents && typeof contents.getZoomFactor === "function"
          ? contents.getZoomFactor()
          : 1) * 100
      ),
      active_tab_id: activeTabId || "",
      tabs,
      tab_count: tabs.length,
      max_tabs: MAX_TABS,
      can_reopen_closed_tab: queryHistory({ limit: 1 }).recently_closed.length > 0,
      panel: openPanel,
      bookmark_bar_visible: bookmarkStore.bar_visible === true,
      bookmark_bar: publicBar(bookmarkStore),
      page_bookmarked: (() => {
        const record = activeRecord();
        if (record && record.private) return false;
        const url = contents
          ? contents.getURL() || (record && record.url) || preferences.last_url
          : preferences.last_url;
        return Boolean(findBookmarkByUrl(bookmarkStore, url));
      })(),
      page_private: !!(activeRecord() && activeRecord().private),
      find_open: findOpen,
      find_query: findQuery,
      find_result: findResult,
      downloads: listDownloads(downloadStore, { limit: 20 }).items.map(publicDownload),
      downloads_active: listDownloads(downloadStore).active_count,
      vault: (() => {
        const status = passwordVault.status();
        const contents = activeContents();
        const origin = normaliseVaultOrigin(contents ? contents.getURL() : "");
        return {
          unlocked: status.unlocked === true,
          configured: status.configured === true,
          entry_count: status.entry_count,
          page_has_login: status.unlocked === true && origin ? passwordVault.hasForOrigin(origin) : false,
          page_origin: origin,
          pending_fills: [...pendingPasswordFills.values()]
            .filter((item) => item.status === "pending")
            .map((item) => ({
              id: item.id,
              origin: item.origin,
              tab_id: item.tab_id,
              agent_name: item.agent_name,
              created_at: item.created_at,
              sensitive: isSensitiveOrigin(item.origin),
            })),
          audit: status.audit || [],
        };
      })(),
      chrome_height: chromeHeight(),
      shelf_height: shelfHeight(),
      side_panel_width: sidePanelWidth(),
      agent_control_enabled: debugRuntime && preferences.agent_control_enabled,
      agent_control_active:
        !locked &&
        !agentTakeoverHold &&
        bridgeServer.status().running &&
        (
          (debugRuntime && preferences.agent_control_enabled) ||
          activeHandoffs().length > 0
        ),
      agent_takeover_hold: agentTakeoverHold === true,
      agent_occupancy: publicOccupancy(),
      live_handoffs: publicHandoffs(),
      active_handoff: (() => {
        const handoff = activeHandoffForTab(activeTabId);
        return handoff ? publicHandoff(handoff) : null;
      })(),
      handoff_approval: (() => {
        const approval = latestHandoffApproval({ tabId: activeTabId });
        return approval && approval.status === "pending"
          ? publicHandoffApproval(approval)
          : null;
      })(),
      information_sources: locked
        ? []
        : listInformationSources(informationSources, { limit: 100 }).items,
      managed_extensions: locked
        ? []
        : extensionManager.snapshot().items.map((item) =>
          extensionCompatibility
            ? extensionCompatibility.decorateExtension(item)
            : item
        ),
      page_information_source: (() => {
        if (locked) return null;
        const url = contents ? String(contents.getURL() || "") : "";
        const normalisedUrl = normaliseSourceUrl(url);
        const source = informationSources.sources.find(
          (item) => item.url === normalisedUrl
        );
        return source ? publicInformationSource(source) : null;
      })(),
      domain_policy: domainPolicy,
      audit_preview: listAudit(actionAudit, { limit: 8 }).entries,
      debug_runtime: debugRuntime,
      auto_lock_minutes: preferences.auto_lock_minutes,
      locale: getLocale(),
      strings: browserStrings(),
      ...extra,
    };
  }

  function publish(extra = {}) {
    const state = publicState(extra);
    if (
      browserWindow &&
      !browserWindow.isDestroyed() &&
      browserWindow.webContents &&
      !browserWindow.webContents.isDestroyed()
    ) {
      browserWindow.webContents.send("workbench:browser:state", state);
    }
    try {
      onStateChange(state);
    } catch (_error) {
      /* browser state reporting must not interrupt browser operation */
    }
    return state;
  }

  function scheduleSessionWrite() {
    clearSessionWriteTimer();
    sessionWriteTimer = setTimeout(() => {
      sessionWriteTimer = null;
      try {
        tabSession = writeTabSession(
          tabSessionFile,
          snapshotSession(),
          preferences.last_url || DEFAULT_HOME_URL
        );
      } catch (error) {
        logger.warn("[workbench.browser] Tab session could not be saved", {
          error_code: String(error && error.code || "tab_session_write_failed").slice(0, 80),
        });
      }
    }, SESSION_WRITE_DEBOUNCE_MS);
    if (typeof sessionWriteTimer.unref === "function") sessionWriteTimer.unref();
  }

  function clearSessionWriteTimer() {
    if (sessionWriteTimer) clearTimeout(sessionWriteTimer);
    sessionWriteTimer = null;
  }

  function clearHistoryWriteTimer() {
    if (historyWriteTimer) clearTimeout(historyWriteTimer);
    historyWriteTimer = null;
  }

  function scheduleHistoryWrite() {
    clearHistoryWriteTimer();
    historyWriteTimer = setTimeout(() => {
      historyWriteTimer = null;
      try {
        browsingHistory = writeHistory(historyFile, browsingHistory, DEFAULT_RETENTION_DAYS);
      } catch (error) {
        logger.warn("[workbench.browser] History could not be saved", {
          error_code: String(error && error.code || "history_write_failed").slice(0, 80),
        });
      }
    }, HISTORY_WRITE_DEBOUNCE_MS);
    if (typeof historyWriteTimer.unref === "function") historyWriteTimer.unref();
  }

  function flushHistory() {
    if (!historyWriteTimer && !browsingHistory) return;
    clearHistoryWriteTimer();
    try {
      browsingHistory = writeHistory(historyFile, browsingHistory, DEFAULT_RETENTION_DAYS);
    } catch (error) {
      logger.warn("[workbench.browser] History could not be flushed", {
        error_code: String(error && error.code || "history_write_failed").slice(0, 80),
      });
    }
  }

  function clearBookmarksWriteTimer() {
    if (bookmarksWriteTimer) clearTimeout(bookmarksWriteTimer);
    bookmarksWriteTimer = null;
  }

  function scheduleBookmarksWrite() {
    clearBookmarksWriteTimer();
    bookmarksWriteTimer = setTimeout(() => {
      bookmarksWriteTimer = null;
      try {
        bookmarkStore = writeBookmarks(bookmarksFile, bookmarkStore);
      } catch (error) {
        logger.warn("[workbench.browser] Bookmarks could not be saved", {
          error_code: String(error && error.code || "bookmarks_write_failed").slice(0, 80),
        });
      }
    }, BOOKMARKS_WRITE_DEBOUNCE_MS);
    if (typeof bookmarksWriteTimer.unref === "function") bookmarksWriteTimer.unref();
  }

  function flushBookmarks() {
    clearBookmarksWriteTimer();
    try {
      bookmarkStore = writeBookmarks(bookmarksFile, bookmarkStore);
    } catch (error) {
      logger.warn("[workbench.browser] Bookmarks could not be flushed", {
        error_code: String(error && error.code || "bookmarks_write_failed").slice(0, 80),
      });
    }
  }

  function agentAddBookmark(payload = {}) {
    const result = addBookmark(bookmarkStore, {
      url: payload.url,
      title: payload.title,
      parent_id: payload.parent_id || OTHER_FOLDER_ID,
    });
    if (result.error_code) {
      return { ok: false, error_code: result.error_code };
    }
    bookmarkStore = result.bookmarks;
    scheduleBookmarksWrite();
    updateViewBounds();
    publish();
    return {
      ok: true,
      existing: result.existing === true,
      bookmark: result.node,
      bar: publicBar(bookmarkStore),
    };
  }

  function agentRemoveBookmark(payload = {}) {
    let nodeId = String((payload && payload.id) || "").trim();
    if (!nodeId && payload && payload.url) {
      const found = findBookmarkByUrl(bookmarkStore, payload.url);
      nodeId = found ? found.id : "";
    }
    const result = removeBookmark(bookmarkStore, nodeId);
    if (result.error_code) {
      return { ok: false, error_code: result.error_code };
    }
    bookmarkStore = result.bookmarks;
    scheduleBookmarksWrite();
    updateViewBounds();
    publish();
    return { ok: true, removed: result.removed, bar: publicBar(bookmarkStore) };
  }

  function toggleStarCurrentPage() {
    if (locked) return publish({ ok: false, error_code: "browser_locked" });
    const active = activeRecord();
    if (active && active.private) {
      return publish({ ok: false, error_code: "bookmark_private_tab" });
    }
    const contents = activeContents();
    const url = contents ? contents.getURL() : preferences.last_url;
    const title = contents ? contents.getTitle() : "";
    if (!isRecordableUrl(url)) {
      return publish({ ok: false, error_code: "bookmark_url_invalid" });
    }
    const existing = findBookmarkByUrl(bookmarkStore, url);
    if (existing) {
      const removed = removeBookmark(bookmarkStore, existing.id);
      bookmarkStore = removed.bookmarks;
      scheduleBookmarksWrite();
      updateViewBounds();
      return publish({ event: "bookmark_removed", bookmark_id: existing.id });
    }
    const added = addBookmark(bookmarkStore, {
      url,
      title,
      parent_id: OTHER_FOLDER_ID,
    });
    if (added.error_code) {
      return publish({ ok: false, error_code: added.error_code });
    }
    bookmarkStore = added.bookmarks;
    scheduleBookmarksWrite();
    updateViewBounds();
    return publish({
      event: "bookmark_added",
      bookmark_id: added.node && added.node.id,
    });
  }

  function recordPageVisit(tabId, { transition = "link" } = {}) {
    const record = tabViews.get(tabId);
    if (!record || record.private === true) return;
    const contents =
      record.view && !record.view.webContents.isDestroyed() ? record.view.webContents : null;
    const url = contents ? contents.getURL() : record.url;
    if (!isRecordableUrl(url)) return;
    const title = contents ? contents.getTitle() : record.title;
    browsingHistory = recordVisit(
      browsingHistory,
      {
        url,
        title,
        transition,
      },
      DEFAULT_RETENTION_DAYS
    );
    scheduleHistoryWrite();
  }

  function queryHistory(args = {}) {
    return searchHistory(
      browsingHistory,
      {
        query: args && args.query,
        since: args && args.since,
        limit: args && args.limit,
      },
      DEFAULT_RETENTION_DAYS
    );
  }

  function setPanel(panelName) {
    if (locked) return publish({ ok: false, error_code: "browser_locked" });
    const next = String(panelName || "").trim().toLowerCase();
    if (
      [
        "history",
        "bookmarks",
        "downloads",
        "permissions",
        "passwords",
        "audit",
        "policy",
        "summary",
        "handoff",
        "sources",
      ].includes(next)
    ) {
      openPanel = next;
    } else {
      openPanel = "";
    }
    // Side panels remain open beside the active page; clear only the transient
    // chrome overlay when a management surface is selected.
    chromeOverlayOpen = false;
    updateViewBounds();
    touch("panel");
    return publish({ event: openPanel ? "panel_opened" : "panel_closed", panel: openPanel });
  }

  async function setChromeOverlay(open) {
    if (locked) {
      chromeOverlayOpen = false;
      updateViewBounds();
      return { ok: false, error_code: "browser_locked" };
    }
    const next = open === true;
    if (chromeOverlayOpen === next) return { ok: true, chrome_overlay: chromeOverlayOpen };
    let overlaySnapshot = "";
    if (next) {
      const contents = activeContents();
      if (
        contents &&
        !contents.isDestroyed() &&
        typeof contents.capturePage === "function"
      ) {
        try {
          const image = await contents.capturePage();
          const size = image.getSize();
          const preview =
            size.width > 1440 ? image.resize({ width: 1440 }) : image;
          const encoded = preview.toJPEG(72);
          if (encoded.length <= 6 * 1024 * 1024) {
            overlaySnapshot = `data:image/jpeg;base64,${encoded.toString("base64")}`;
          }
        } catch (_error) {
          // The themed scrim remains usable when a page cannot be captured.
        }
      }
    }
    chromeOverlayOpen = next;
    // Do not publish full state — renderer owns the HTML menu open/closed UI.
    updateViewBounds();
    return {
      ok: true,
      chrome_overlay: chromeOverlayOpen,
      overlay_snapshot: overlaySnapshot,
    };
  }

  async function fillCredentialIntoTab(tabId, entry) {
    const contents = contentsForTab(tabId);
    if (!contents || !entry) return { ok: false, error_code: "browser_page_unavailable" };
    if (!passwordFillOriginMatches(contents.getURL(), entry.origin)) {
      return { ok: false, error_code: "vault_origin_mismatch" };
    }
    const result = await contents.executeJavaScript(
      buildAutofillScript({ username: entry.username, password: entry.password }),
      true
    );
    return result && result.ok
      ? { ok: true, ...result }
      : { ok: false, error_code: "vault_fill_failed", detail: result && result.reason };
  }

  function requestAgentPasswordFill(payload = {}) {
    if (locked || !passwordVault.status().unlocked) return { ok: false, error_code: "vault_locked" };
    const tabId = resolveTabId(payload.tab_id);
    const record = tabViews.get(tabId);
    if (record && record.private) return { ok: false, error_code: "vault_private_tab" };
    const contents = contentsForTab(tabId);
    if (!contents) return { ok: false, error_code: "browser_page_unavailable" };
    const pageOrigin = normaliseVaultOrigin(contents.getURL());
    const requestedOrigin = normaliseVaultOrigin(payload.origin);
    if (requestedOrigin && requestedOrigin !== pageOrigin) {
      return { ok: false, error_code: "vault_origin_mismatch" };
    }
    const origin = pageOrigin;
    if (!origin) return { ok: false, error_code: "vault_origin_invalid" };
    const matches = passwordVault.findForOrigin(origin);
    if (!matches.length) return { ok: false, error_code: "vault_no_match" };
    const entry = payload.entry_id
      ? matches.find((item) => item.id === payload.entry_id) || matches[0]
      : matches[0];
    const id = createApprovalId();
    pendingPasswordFills.set(id, {
      id,
      origin,
      tab_id: tabId,
      entry_id: entry.id,
      agent_name: String(payload.agent_name || "agent").slice(0, 120),
      handoff_id: String(payload.handoff_id || "").slice(0, 80),
      created_at: new Date().toISOString(),
      status: "pending",
    });
    publish({ event: "vault_fill_requested", approval_id: id });
    return {
      ok: true,
      pending: true,
      approval_id: id,
      origin,
      sensitive: isSensitiveOrigin(origin),
      message: "Waiting for human one-shot approval (password never returned to Agent)",
    };
  }

  async function approvePasswordFill(approvalId) {
    const pending = pendingPasswordFills.get(String(approvalId || "").trim());
    if (!pending || pending.status !== "pending") return { ok: false, error_code: "vault_approval_missing" };
    if (!passwordVault.status().unlocked) return { ok: false, error_code: "vault_locked" };
    const createdAt = Date.parse(String(pending.created_at || ""));
    if (
      !Number.isFinite(createdAt) ||
      Date.now() - createdAt > PASSWORD_FILL_APPROVAL_TTL_MS
    ) {
      pending.status = "expired";
      pendingPasswordFills.set(pending.id, pending);
      return publish({
        ok: false,
        event: "vault_fill_resolved",
        approval_id: pending.id,
        status: pending.status,
        error_code: "vault_approval_expired",
      });
    }
    if (pending.handoff_id) {
      const lease = liveHandoffs.get(pending.handoff_id);
      if (
        !lease ||
        !handoffIsActive(lease) ||
        lease.tab_id !== pending.tab_id
      ) {
        pending.status = "cancelled";
        pendingPasswordFills.set(pending.id, pending);
        return publish({
          ok: false,
          event: "vault_fill_resolved",
          approval_id: pending.id,
          status: pending.status,
          error_code: "vault_approval_cancelled",
        });
      }
    }
    const contents = contentsForTab(pending.tab_id);
    const record = tabViews.get(pending.tab_id);
    if (
      !contents ||
      (record && record.private) ||
      !passwordFillOriginMatches(contents.getURL(), pending.origin)
    ) {
      pending.status = "failed";
      pendingPasswordFills.set(pending.id, pending);
      return publish({
        ok: false,
        event: "vault_fill_resolved",
        approval_id: pending.id,
        status: pending.status,
        error_code: "vault_origin_mismatch",
      });
    }
    const secret = passwordVault.getSecretById(pending.entry_id);
    if (!secret) {
      pending.status = "failed";
      return { ok: false, error_code: "vault_entry_missing" };
    }
    const filled = await fillCredentialIntoTab(pending.tab_id, secret);
    pending.status = filled.ok ? "approved" : "failed";
    pendingPasswordFills.set(pending.id, pending);
    return publish({ event: "vault_fill_resolved", approval_id: pending.id, status: pending.status, ok: filled.ok === true });
  }

  function denyPasswordFill(approvalId) {
    const pending = pendingPasswordFills.get(String(approvalId || "").trim());
    if (!pending) return { ok: false, error_code: "vault_approval_missing" };
    pending.status = "denied";
    pendingPasswordFills.set(pending.id, pending);
    return publish({ event: "vault_fill_resolved", approval_id: pending.id, status: "denied" });
  }

  function cancelPendingPasswordFills({
    handoffId = "",
    tabId = "",
    reason = "cancelled",
  } = {}) {
    const now = new Date().toISOString();
    for (const pending of pendingPasswordFills.values()) {
      if (
        pending.status !== "pending" ||
        (handoffId && pending.handoff_id !== handoffId) ||
        (tabId && pending.tab_id !== tabId)
      ) {
        continue;
      }
      pending.status = "cancelled";
      pending.reason = String(reason || "cancelled").slice(0, 80);
      pending.updated_at = now;
      pendingPasswordFills.set(pending.id, pending);
    }
  }

  function scheduleDownloadsWrite() {
    clearDownloadsWriteTimer();
    downloadsWriteTimer = setTimeout(() => {
      downloadsWriteTimer = null;
      try {
        downloadStore = writeDownloads(downloadsFile, downloadStore);
      } catch (error) {
        logger.warn("[workbench.browser] Downloads could not be saved", {
          error_code: String(error && error.code || "downloads_write_failed").slice(0, 80),
        });
      }
    }, DOWNLOADS_WRITE_DEBOUNCE_MS);
    if (typeof downloadsWriteTimer.unref === "function") downloadsWriteTimer.unref();
  }

  function clearDownloadsWriteTimer() {
    if (downloadsWriteTimer) clearTimeout(downloadsWriteTimer);
    downloadsWriteTimer = null;
  }

  function flushDownloads() {
    clearDownloadsWriteTimer();
    try {
      downloadStore = writeDownloads(downloadsFile, downloadStore);
    } catch (error) {
      logger.warn("[workbench.browser] Downloads could not be flushed", {
        error_code: String(error && error.code || "downloads_write_failed").slice(0, 80),
      });
    }
  }

  function schedulePermissionsWrite() {
    clearPermissionsWriteTimer();
    permissionsWriteTimer = setTimeout(() => {
      permissionsWriteTimer = null;
      try {
        sitePermissions = writePermissions(permissionsFile, sitePermissions);
      } catch (error) {
        logger.warn("[workbench.browser] Site permissions could not be saved", {
          error_code: String(error && error.code || "permissions_write_failed").slice(0, 80),
        });
      }
    }, PERMISSIONS_WRITE_DEBOUNCE_MS);
    if (typeof permissionsWriteTimer.unref === "function") permissionsWriteTimer.unref();
  }

  function clearPermissionsWriteTimer() {
    if (permissionsWriteTimer) clearTimeout(permissionsWriteTimer);
    permissionsWriteTimer = null;
  }

  function flushPermissions() {
    clearPermissionsWriteTimer();
    try {
      sitePermissions = writePermissions(permissionsFile, sitePermissions);
    } catch (error) {
      logger.warn("[workbench.browser] Site permissions could not be flushed", {
        error_code: String(error && error.code || "permissions_write_failed").slice(0, 80),
      });
    }
  }

  function clearSourcesWriteTimer() {
    if (sourcesWriteTimer) clearTimeout(sourcesWriteTimer);
    sourcesWriteTimer = null;
  }

  function scheduleSourcesWrite() {
    clearSourcesWriteTimer();
    sourcesWriteTimer = setTimeout(() => {
      sourcesWriteTimer = null;
      try {
        informationSources = writeInformationSources(
          informationSourcesFile,
          informationSources
        );
      } catch (error) {
        logger.warn("[workbench.browser] Information sources could not be saved", {
          error_code: String(error && error.code || "sources_write_failed").slice(0, 80),
        });
      }
    }, SOURCES_WRITE_DEBOUNCE_MS);
    if (typeof sourcesWriteTimer.unref === "function") sourcesWriteTimer.unref();
  }

  function flushInformationSources() {
    clearSourcesWriteTimer();
    try {
      informationSources = writeInformationSources(
        informationSourcesFile,
        informationSources
      );
    } catch (error) {
      logger.warn("[workbench.browser] Information sources could not be flushed", {
        error_code: String(error && error.code || "sources_write_failed").slice(0, 80),
      });
    }
  }

  function findInPageForContents(
    contents,
    { text: query = "", forward = true, findNext = false, openOnly = false } = {},
    { openChrome = true } = {}
  ) {
    if (locked) return { ok: false, error_code: "browser_locked" };
    if (!contents) return { ok: false, error_code: "browser_page_unavailable" };
    const needle = String(query != null ? query : findQuery || "").slice(0, 500);
    if (openChrome) findOpen = true;
    if (!needle || openOnly) {
      if (typeof contents.stopFindInPage === "function") {
        contents.stopFindInPage("clearSelection");
      }
      if (openChrome) {
        findQuery = needle;
        findResult = { activeMatchOrdinal: 0, matches: 0, finalUpdate: true };
        updateViewBounds();
        return { ok: true, query: needle, ...findResult };
      }
      return {
        ok: true,
        query: needle,
        activeMatchOrdinal: 0,
        matches: 0,
        finalUpdate: true,
      };
    }
    if (openChrome) findQuery = needle;
    contents.findInPage(needle, {
      forward: forward !== false,
      findNext: findNext === true,
      matchCase: false,
    });
    if (openChrome) {
      updateViewBounds();
      return { ok: true, query: needle, ...findResult };
    }
    return { ok: true, query: needle };
  }

  function findInActivePage(options = {}) {
    return findInPageForContents(activeContents(), options, { openChrome: true });
  }

  function stopFind() {
    const contents = activeContents();
    if (contents && typeof contents.stopFindInPage === "function") {
      contents.stopFindInPage("clearSelection");
    }
    findOpen = false;
    findQuery = "";
    findResult = { activeMatchOrdinal: 0, matches: 0, finalUpdate: true };
    updateViewBounds();
    return publish({ event: "find_closed" });
  }

  function flushTabSession() {
    if (!sessionWriteTimer && tabViews.size === 0) return;
    clearSessionWriteTimer();
    try {
      tabSession = writeTabSession(
        tabSessionFile,
        snapshotSession(),
        preferences.last_url || DEFAULT_HOME_URL
      );
    } catch (error) {
      logger.warn("[workbench.browser] Tab session could not be flushed", {
        error_code: String(error && error.code || "tab_session_write_failed").slice(0, 80),
      });
    }
  }

  function isViewAttached(view) {
    if (!browserWindow || browserWindow.isDestroyed() || !view) return false;
    const parent = browserWindow.contentView;
    if (!parent || !Array.isArray(parent.children)) return false;
    return parent.children.includes(view);
  }

  function attachView(view) {
    if (!browserWindow || browserWindow.isDestroyed() || !view) return;
    const parent = browserWindow.contentView;
    if (!parent || typeof parent.addChildView !== "function") return;
    if (isViewAttached(view)) return;
    try {
      parent.addChildView(view);
    } catch (_error) {
      /* view may already be attached or window tearing down */
    }
  }

  function detachView(view) {
    if (!browserWindow || browserWindow.isDestroyed() || !view) return;
    const parent = browserWindow.contentView;
    if (!parent || typeof parent.removeChildView !== "function") return;
    if (!isViewAttached(view)) return;
    try {
      parent.removeChildView(view);
    } catch (_error) {
      /* view may already be detached or window tearing down */
    }
  }

  /**
   * WebContentsView always composites above BrowserWindow HTML. setVisible(false)
   * alone is not reliable on Windows for dropdown/chrome overlays — also detach
   * the view from contentView while a transient overlay covers the page.
   */
  function setViewVisibility(view, visible, { muteWhenHidden = true } = {}) {
    if (!view) return;
    const show = visible === true;
    if (show) {
      attachView(view);
      if (typeof view.setVisible === "function") view.setVisible(true);
      if (view.webContents && !view.webContents.isDestroyed()) {
        view.webContents.setAudioMuted(false);
      }
      return;
    }
    if (typeof view.setVisible === "function") view.setVisible(false);
    if (
      muteWhenHidden &&
      view.webContents &&
      !view.webContents.isDestroyed()
    ) {
      view.webContents.setAudioMuted(true);
    }
    detachView(view);
  }

  function pageShouldShow() {
    return !locked && !chromeOverlayOpen;
  }

  function destroyTabView(tabId, { keepSession = false } = {}) {
    const record = tabViews.get(tabId);
    tabViews.delete(tabId);
    if (!record) return;
    if (
      browserWindow &&
      !browserWindow.isDestroyed() &&
      browserWindow.contentView &&
      typeof browserWindow.contentView.removeChildView === "function"
    ) {
      try {
        browserWindow.contentView.removeChildView(record.view);
      } catch (_error) {
        /* window may already be tearing down */
      }
    }
    if (record.view && !record.view.webContents.isDestroyed()) {
      try {
        record.view.webContents.close();
      } catch (_error) {
        /* ignore */
      }
    }
    if (!keepSession) {
      tabSession = normaliseSession(
        {
          ...snapshotSession(),
          tabs: snapshotSession().tabs.filter((tab) => tab.tab_id !== tabId),
          active_tab_id: activeTabId === tabId ? "" : activeTabId,
        },
        preferences.last_url || DEFAULT_HOME_URL
      );
    }
  }

  function destroyAllViews() {
    for (const tabId of [...tabViews.keys()]) {
      destroyTabView(tabId, { keepSession: true });
    }
    tabViews.clear();
  }

  function updateViewBounds() {
    if (!browserWindow || browserWindow.isDestroyed() || locked) {
      // Still force-hide native page views while locked / tearing down.
      if (browserWindow && !browserWindow.isDestroyed()) {
        for (const record of tabViews.values()) {
          if (record.view) setViewVisibility(record.view, false);
        }
      }
      return;
    }
    const [width, height] = browserWindow.getContentSize();
    const top = chromeHeight();
    const bottom = shelfHeight();
    const panelWidth = sidePanelWidth();
    const panelOnLeft = String(getLocale() || "")
      .toLowerCase()
      .startsWith("ar");
    const bounds = {
      x: panelOnLeft ? panelWidth : 0,
      y: top,
      width: Math.max(1, width - panelWidth),
      height: Math.max(1, height - top - bottom),
    };
    // A side panel gets its own horizontal region, so the active page stays
    // attached and usable. Only a transient overlay needs page detachment.
    const showPage = pageShouldShow();
    for (const [tabId, record] of tabViews.entries()) {
      if (!record.view) continue;
      const show = showPage && tabId === activeTabId;
      if (show) {
        // Bounds must be set while attached.
        attachView(record.view);
        record.view.setBounds(bounds);
      }
      setViewVisibility(record.view, show, {
        muteWhenHidden: !(chromeOverlayOpen && tabId === activeTabId),
      });
    }
  }

  function clearAutoLockTimer() {
    if (autoLockTimer) clearTimeout(autoLockTimer);
    autoLockTimer = null;
  }

  function clearPreferenceWriteTimer() {
    if (preferenceWriteTimer) clearTimeout(preferenceWriteTimer);
    preferenceWriteTimer = null;
  }

  function persistPreferencesNow(next) {
    clearPreferenceWriteTimer();
    preferences = writePreferences(preferencesFile, next);
    return preferences;
  }

  function rememberLastUrl(url) {
    const normalized = normalizeBrowserUrl(url);
    if (!normalized || preferences.last_url === normalized) return;
    preferences = {
      ...preferences,
      last_url: normalized,
    };
    clearPreferenceWriteTimer();
    preferenceWriteTimer = setTimeout(() => {
      preferenceWriteTimer = null;
      try {
        preferences = writePreferences(preferencesFile, preferences);
      } catch (error) {
        logger.warn("[workbench.browser] Browser URL preference could not be saved", {
          error_code: String(error && error.code || "preference_write_failed").slice(0, 80),
        });
      }
    }, PREFERENCE_WRITE_DEBOUNCE_MS);
    if (typeof preferenceWriteTimer.unref === "function") preferenceWriteTimer.unref();
  }

  function flushPreferences() {
    if (!preferenceWriteTimer) return;
    clearPreferenceWriteTimer();
    try {
      preferences = writePreferences(preferencesFile, preferences);
    } catch (error) {
      logger.warn("[workbench.browser] Browser preferences could not be flushed", {
        error_code: String(error && error.code || "preference_write_failed").slice(0, 80),
      });
    }
  }

  function touch(reason = "activity") {
    if (locked || disposed) return;
    clearAutoLockTimer();
    autoLockTimer = setTimeout(() => {
      void lock(`idle_${reason}`);
    }, preferences.auto_lock_minutes * 60_000);
    if (typeof autoLockTimer.unref === "function") autoLockTimer.unref();
  }

  function currentTabOrder() {
    return [...tabViews.keys()];
  }

  function moveTab(tabId, toIndex, { source = "user" } = {}) {
    if (locked) return publish({ ok: false, error_code: "browser_locked" });
    const id = String(tabId || "").trim();
    const record = tabViews.get(id);
    if (!record) return publish({ ok: false, error_code: "browser_tab_missing" });
    const order = currentTabOrder();
    const fromIndex = order.indexOf(id);
    if (fromIndex < 0) {
      return publish({ ok: false, error_code: "browser_tab_missing" });
    }
    const requested = Number(toIndex);
    const targetIndex = Number.isFinite(requested)
      ? Math.max(0, Math.min(order.length - 1, Math.trunc(requested)))
      : fromIndex;
    if (targetIndex === fromIndex) return publish({ event: "tab_move_unchanged", tab_id: id });

    order.splice(fromIndex, 1);
    order.splice(targetIndex, 0, id);

    const snapshot = snapshotSession();
    const metadata = new Map(snapshot.tabs.map((tab) => [tab.tab_id, tab]));
    const persistedTabs = order
      .filter((candidate) => {
        const live = tabViews.get(candidate);
        return metadata.has(candidate) && (!live || live.private !== true);
      })
      .map((candidate) => metadata.get(candidate));
    tabSession = normaliseSession(
      {
        schema_version: 1,
        active_tab_id: persistedTabs.some((tab) => tab.tab_id === activeTabId)
          ? activeTabId
          : tabSession.active_tab_id,
        tabs: persistedTabs,
      },
      DEFAULT_HOME_URL
    );

    const records = new Map(tabViews);
    tabViews.clear();
    for (const candidate of order) {
      if (records.has(candidate)) tabViews.set(candidate, records.get(candidate));
    }
    for (const [candidate, live] of records.entries()) {
      if (!tabViews.has(candidate)) tabViews.set(candidate, live);
    }

    scheduleSessionWrite();
    trace("browser.tab_moved", {
      tab_id: id,
      source: String(source).slice(0, 40),
      from_index: fromIndex,
      to_index: targetIndex,
    });
    return publish({
      event: "tab_moved",
      tab_id: id,
      from_index: fromIndex,
      to_index: targetIndex,
    });
  }

  function reopenLatestClosedTab({ source = "user" } = {}) {
    const latest = queryHistory({ limit: 1 }).recently_closed[0];
    if (!latest) {
      return publish({ ok: false, error_code: "browser_history_closed_missing" });
    }
    const restored = restoreClosedTab(latest.id);
    trace("browser.tab_reopened", {
      tab_id: String(restored && restored.tab_id || "").slice(0, 40),
      source: String(source).slice(0, 40),
    });
    return restored;
  }

  function setActiveZoom(action) {
    if (locked) return publish({ ok: false, error_code: "browser_locked" });
    const contents = activeContents();
    if (
      !contents ||
      typeof contents.getZoomFactor !== "function" ||
      typeof contents.setZoomFactor !== "function"
    ) {
      return publish({ ok: false, error_code: "browser_zoom_unavailable" });
    }
    const current = Number(contents.getZoomFactor()) || 1;
    let next = current;
    if (action === "in") next += ZOOM_FACTOR_STEP;
    else if (action === "out") next -= ZOOM_FACTOR_STEP;
    else next = 1;
    next = Math.max(MIN_ZOOM_FACTOR, Math.min(MAX_ZOOM_FACTOR, next));
    next = Math.round(next * 10) / 10;
    contents.setZoomFactor(next);
    touch("zoom");
    return publish({ event: "zoom_changed", zoom_percent: Math.round(next * 100) });
  }

  function focusChromeControl(control = "address") {
    if (!browserWindow || browserWindow.isDestroyed()) return;
    const chromeContents = browserWindow.webContents;
    if (!chromeContents || chromeContents.isDestroyed()) return;
    chromeContents.focus();
    chromeContents.send("workbench:browser:focusControl", {
      control: String(control || "address").slice(0, 32),
    });
  }

  function navigateHistory(direction) {
    const contents = activeContents();
    if (!contents) return publish({ ok: false, error_code: "browser_page_unavailable" });
    pauseLiveHandoffForHumanInput(activeTabId, "human_navigation");
    if (direction === "back" && contents.navigationHistory.canGoBack()) {
      contents.navigationHistory.goBack();
    } else if (direction === "forward" && contents.navigationHistory.canGoForward()) {
      contents.navigationHistory.goForward();
    }
    touch(direction);
    return publish();
  }

  function reloadActivePage({ ignoreCache = false } = {}) {
    const contents = activeContents();
    if (!contents) return publish({ ok: false, error_code: "browser_page_unavailable" });
    pauseLiveHandoffForHumanInput(activeTabId, "human_navigation");
    if (ignoreCache && typeof contents.reloadIgnoringCache === "function") {
      contents.reloadIgnoringCache();
    } else {
      contents.reload();
    }
    touch(ignoreCache ? "hard_reload" : "reload");
    return publish();
  }

  function cycleTab(offset) {
    const order = currentTabOrder();
    if (order.length < 2) return;
    const index = Math.max(0, order.indexOf(activeTabId));
    const next = order[(index + offset + order.length) % order.length];
    switchTab(next, { source: "shortcut" });
  }

  function handleBrowserShortcut(event, input) {
    if (locked || !input || input.type !== "keyDown") return false;
    const key = String(input.key || "");
    if (key === "Escape" && (openPanel || findOpen)) {
      if (event && typeof event.preventDefault === "function") event.preventDefault();
      if (findOpen) stopFind();
      else setPanel("");
      return true;
    }

    const shortcut = browserShortcut(input);
    if (!shortcut) return false;
    if (event && typeof event.preventDefault === "function") event.preventDefault();

    switch (shortcut.action) {
      case "back":
      case "forward":
        navigateHistory(shortcut.action);
        break;
      case "home":
        void navigate(DEFAULT_HOME_URL);
        break;
      case "reload":
        reloadActivePage();
        break;
      case "hard_reload":
        reloadActivePage({ ignoreCache: true });
        break;
      case "focus_address":
        focusChromeControl("address");
        break;
      case "new_tab": {
        const created = createTab("", { activate: true, source: "shortcut" });
        if (!created || created.ok !== false) focusChromeControl("address");
        break;
      }
      case "new_private_tab": {
        const created = createTab("", {
          activate: true,
          source: "shortcut",
          private: true,
        });
        if (!created || created.ok !== false) focusChromeControl("address");
        break;
      }
      case "reopen_closed_tab":
        reopenLatestClosedTab({ source: "shortcut" });
        break;
      case "close_tab":
        closeTab(activeTabId, { source: "shortcut" });
        break;
      case "find":
        findInActivePage({ openOnly: true });
        publish({ event: "find_opened" });
        focusChromeControl("find");
        break;
      case "history":
        setPanel(openPanel === "history" ? "" : "history");
        break;
      case "downloads":
        setPanel(openPanel === "downloads" ? "" : "downloads");
        break;
      case "bookmarks":
        setPanel(openPanel === "bookmarks" ? "" : "bookmarks");
        break;
      case "bookmark_page":
        toggleStarCurrentPage();
        break;
      case "toggle_bookmark_bar":
        bookmarkStore = setBarVisible(bookmarkStore, !bookmarkStore.bar_visible);
        scheduleBookmarksWrite();
        updateViewBounds();
        publish({ event: "bookmark_bar_toggled" });
        break;
      case "next_tab":
        cycleTab(1);
        break;
      case "previous_tab":
        cycleTab(-1);
        break;
      case "activate_tab": {
        const order = currentTabOrder();
        const target =
          shortcut.index === -1 ? order[order.length - 1] : order[shortcut.index];
        if (target) switchTab(target, { source: "shortcut" });
        break;
      }
      case "move_tab_left":
      case "move_tab_right": {
        const order = currentTabOrder();
        const index = order.indexOf(activeTabId);
        const offset = shortcut.action === "move_tab_left" ? -1 : 1;
        if (index >= 0 && index + offset >= 0 && index + offset < order.length) {
          moveTab(activeTabId, index + offset, { source: "shortcut" });
        }
        break;
      }
      case "zoom_in":
        setActiveZoom("in");
        break;
      case "zoom_out":
        setActiveZoom("out");
        break;
      case "zoom_reset":
        setActiveZoom("reset");
        break;
      default:
        return false;
    }
    return true;
  }

  async function updateBridge() {
    const shouldRun =
      !disposed &&
      !locked &&
      tabViews.size > 0 &&
      (
        (debugRuntime && preferences.agent_control_enabled && !agentTakeoverHold) ||
        retainedHandoffs().length > 0 ||
        informationSources.sources.length > 0
      );
    const bridgeStatus = bridgeServer.status();
    if (shouldRun && !bridgeStatus.running && !bridgeStatus.starting) {
      try {
        await bridgeServer.start();
      } catch (error) {
        logger.warn("[workbench.browser] Agent bridge failed to start", {
          error_code: String(error && error.code || "bridge_start_failed").slice(0, 80),
        });
      }
    } else if (!shouldRun && (bridgeStatus.running || bridgeStatus.starting)) {
      await bridgeServer.stop();
    }
    publish();
  }

  async function lock(reason = "user") {
    locked = true;
    openPanel = "";
    chromeOverlayOpen = false;
    findOpen = false;
    passwordVault.lock();
    pendingPasswordFills.clear();
    cancelSourceChecks("browser_locked");
    pauseAllLiveHandoffs("browser_locked");
    clearAgentOccupancy();
    agentTakeoverHold = false;
    clearAutoLockTimer();
    for (const record of tabViews.values()) {
      setViewVisibility(record.view, false);
    }
    flushTabSession();
    flushHistory();
    flushBookmarks();
    flushDownloads();
    flushPermissions();
    flushInformationSources();
    if (extensionCompatibility) {
      await extensionCompatibility.suspend();
    }
    await updateBridge();
    trace("browser.locked", { reason: String(reason).slice(0, 80) });
    return publish({ event: "locked" });
  }

  async function unlock(pin) {
    const result = pinStore.verify(pin);
    if (!result.ok) return publish({ ...result, event: "unlock_failed" });
    locked = false;
    const vaultUnlock = passwordVault.unlock(pin);
    if (!vaultUnlock.ok) {
      logger.warn("[workbench.browser] Password vault could not unlock with browser PIN", {
        error_code: String(vaultUnlock.error_code || "vault_unlock_failed").slice(0, 80),
      });
    }
    // Restore extensions before the first persisted page starts loading so
    // content scripts observe the same startup boundary as a normal browser.
    await extensionRestore;
    restoreTabsFromSession();
    updateViewBounds();
    touch("unlock");
    await updateBridge();
    if (
      extensionCompatibility &&
      debugRuntime &&
      preferences.agent_control_enabled
    ) {
      await extensionRestore;
      await extensionCompatibility.restore(extensionManager.snapshot().items);
    }
    trace("browser.unlocked", { agent_control_enabled: preferences.agent_control_enabled });
    return publish({ event: "unlocked" });
  }

  async function setupPin(pin) {
    if (pinStore.snapshot().configured) {
      return publish({ ok: false, error_code: "pin_already_configured" });
    }
    try {
      pinStore.set(pin);
    } catch (error) {
      return publish({ ok: false, error_code: String(error.code || "pin_format_invalid") });
    }
    return unlock(pin);
  }

  function attachPageEvents(tabId, contents) {
    const update = ({ recordHistory = false, transition = "link" } = {}) => {
      const record = tabViews.get(tabId);
      if (!record) return;
      const current = contents.getURL();
      if (current && /^https?:/iu.test(current)) {
        record.url = current;
        if (tabId === activeTabId && record.private !== true) rememberLastUrl(current);
      }
      record.title = normaliseTitle(contents.getTitle());
      record.loading = contents.isLoading();
      if (record.private !== true) scheduleSessionWrite();
      if (recordHistory && !contents.isLoading()) {
        recordPageVisit(tabId, { transition });
      }
      publish();
    };
    contents.on("did-start-loading", () => {
      const record = tabViews.get(tabId);
      if (record) record.loading = true;
      publish();
    });
    contents.on("did-stop-loading", () => update({ recordHistory: true, transition: "link" }));
    contents.on("did-navigate", () => update({ recordHistory: false }));
    contents.on("did-navigate-in-page", () => update({ recordHistory: true, transition: "link" }));
    contents.on("page-title-updated", () => update({ recordHistory: false }));
    contents.on("found-in-page", (_event, result) => {
      if (tabId !== activeTabId) return;
      findResult = {
        activeMatchOrdinal: Number(result && result.activeMatchOrdinal) || 0,
        matches: Number(result && result.matches) || 0,
        finalUpdate: !!(result && result.finalUpdate),
      };
      publish({ event: "find_result" });
    });
    contents.on("before-input-event", (event, input) => {
      touch("page_input");
      pauseLiveHandoffForHumanInput(tabId, "human_keyboard");
      if (!agentInputTabs.has(tabId)) handleBrowserShortcut(event, input);
    });
    contents.on("before-mouse-event", () => {
      touch("page_pointer");
      pauseLiveHandoffForHumanInput(tabId, "human_pointer");
    });
    contents.setWindowOpenHandler(({ url, disposition }) => {
      if (isAllowedBrowserNavigation(url)) {
        const target = normalizeBrowserUrl(url);
        const sourceTab = tabViews.get(tabId);
        createTab(target, {
          activate: disposition !== "background-tab",
          source: "window_open",
          private: !!(sourceTab && sourceTab.private),
        });
      } else {
        trace("browser.navigation_blocked", {
          reason: "unsupported_window_protocol",
        });
      }
      return { action: "deny" };
    });
    const preventUnsupportedNavigation = (event, url) => {
      if (!isAllowedBrowserNavigation(url)) {
        event.preventDefault();
        trace("browser.navigation_blocked", {
          reason: "unsupported_navigation_protocol",
        });
      }
    };
    contents.on("will-navigate", preventUnsupportedNavigation);
    contents.on("will-redirect", preventUnsupportedNavigation);
  }

  function createViewForTab(tabId, initialUrl, { private: isPrivate = false } = {}) {
    if (!browserWindow || browserWindow.isDestroyed()) {
      throw Object.assign(new Error("Embedded browser window is unavailable"), {
        code: "browser_window_unavailable",
      });
    }
    const view = new WebContentsView({
      webPreferences: {
        partition: isPrivate ? BROWSER_PRIVATE_PARTITION : BROWSER_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
        allowRunningInsecureContent: false,
      },
    });
    browserWindow.contentView.addChildView(view);
    const record = {
      tab_id: tabId,
      view,
      url: initialUrl || preferences.last_url || DEFAULT_HOME_URL,
      title: "",
      loading: true,
      private: isPrivate === true,
    };
    tabViews.set(tabId, record);
    attachPageEvents(tabId, view.webContents);
    setViewVisibility(view, false);
    const target = normalizeBrowserUrl(initialUrl || preferences.last_url || DEFAULT_HOME_URL);
    view.webContents.loadURL(target).catch((error) => {
      if (String(error && error.code || "") === "ERR_ABORTED") return;
      logger.warn("[workbench.browser] Tab page failed to load", {
        tab_id: tabId,
        error_code: String(error && error.code || "navigation_failed").slice(0, 80),
      });
      publish({ error_code: "navigation_failed" });
    });
    return record;
  }

  function restoreTabsFromSession() {
    if (!browserWindow || browserWindow.isDestroyed()) return;
    destroyAllViews();
    tabSession = readTabSession(tabSessionFile, preferences.last_url || DEFAULT_HOME_URL);
    if (!tabSession.tabs.length) {
      tabSession = emptySession(preferences.last_url || DEFAULT_HOME_URL);
    }
    activeTabId = tabSession.active_tab_id;
    for (const tab of tabSession.tabs.slice(0, MAX_TABS)) {
      createViewForTab(tab.tab_id, tab.url || preferences.last_url || DEFAULT_HOME_URL);
      const record = tabViews.get(tab.tab_id);
      if (record) record.title = tab.title || "";
    }
    if (!tabViews.has(activeTabId)) {
      activeTabId = tabSession.tabs[0].tab_id;
    }
    updateViewBounds();
  }

  function createTab(url, { activate = true, source = "user", private: isPrivate = false } = {}) {
    if (locked) {
      return { ok: false, error_code: "browser_locked" };
    }
    if (tabViews.size >= MAX_TABS) {
      return publish({ ok: false, error_code: "browser_tab_limit" });
    }
    if (!browserWindow || browserWindow.isDestroyed()) {
      return { ok: false, error_code: "browser_window_unavailable" };
    }
    const tabId = createTabId();
    let target = DEFAULT_HOME_URL;
    try {
      target = resolveNewTabUrl(url, DEFAULT_HOME_URL);
    } catch (error) {
      return publish({
        ok: false,
        error_code: String(error && error.code || "browser_url_invalid").slice(0, 80),
      });
    }
    createViewForTab(tabId, target, { private: isPrivate === true });
    if (activate) {
      chromeOverlayOpen = false;
      activeTabId = tabId;
    }
    updateViewBounds();
    if (!isPrivate) scheduleSessionWrite();
    touch("new_tab");
    trace("browser.tab_created", {
      tab_id: tabId,
      source: String(source).slice(0, 40),
      private: isPrivate === true,
    });
    return publish({
      event: "tab_created",
      tab_id: tabId,
      created_url: target,
      private: isPrivate === true,
    });
  }

  function switchTab(tabId, { source = "user" } = {}) {
    if (locked) return publish({ ok: false, error_code: "browser_locked" });
    const id = String(tabId || "").trim();
    if (!id || !tabViews.has(id)) {
      return publish({ ok: false, error_code: "browser_tab_missing" });
    }
    chromeOverlayOpen = false;
    activeTabId = id;
    const contents = activeContents();
    const active = activeRecord();
    if (contents && active && active.private !== true) {
      const url = contents.getURL();
      if (url && /^https?:/iu.test(url)) rememberLastUrl(url);
    }
    if (findOpen) {
      findOpen = false;
      findQuery = "";
      if (contents && typeof contents.stopFindInPage === "function") {
        contents.stopFindInPage("clearSelection");
      }
    }
    updateViewBounds();
    scheduleSessionWrite();
    touch("switch_tab");
    trace("browser.tab_switched", {
      tab_id: id,
      source: String(source).slice(0, 40),
    });
    return publish({ event: "tab_switched", tab_id: id });
  }

  function closeTab(tabId, { source = "user" } = {}) {
    if (locked) return publish({ ok: false, error_code: "browser_locked" });
    const id = String(tabId || activeTabId || "").trim();
    if (!id || !tabViews.has(id)) {
      return publish({ ok: false, error_code: "browser_tab_missing" });
    }
    if (tabViews.size <= 1) {
      // Keep one tab; navigate home instead of leaving an empty shell.
      const only = tabViews.get(id);
      stopLiveHandoffsForTab(id, "tab_navigated_home");
      if (only && !only.view.webContents.isDestroyed()) {
        const url = only.view.webContents.getURL();
        const title = only.view.webContents.getTitle();
        if (isRecordableUrl(url) && only.private !== true) {
          browsingHistory = pushRecentlyClosed(
            browsingHistory,
            { url, title, tab_id: id },
            DEFAULT_RETENTION_DAYS
          );
          scheduleHistoryWrite();
        }
        void only.view.webContents.loadURL(DEFAULT_HOME_URL);
      }
      rememberLastUrl(DEFAULT_HOME_URL);
      scheduleSessionWrite();
      void updateBridge();
      return publish({ event: "tab_reset_home", tab_id: id });
    }
    const closing = tabViews.get(id);
    if (closing && closing.private !== true) {
      const contents =
        closing.view && !closing.view.webContents.isDestroyed()
          ? closing.view.webContents
          : null;
      const url = contents ? contents.getURL() : closing.url;
      const title = contents ? contents.getTitle() : closing.title;
      if (isRecordableUrl(url)) {
        browsingHistory = pushRecentlyClosed(
          browsingHistory,
          { url, title, tab_id: id },
          DEFAULT_RETENTION_DAYS
        );
        scheduleHistoryWrite();
      }
    }
    const closingActive = id === activeTabId;
    stopLiveHandoffsForTab(id, "tab_closed");
    const order = currentTabOrder();
    const index = order.indexOf(id);
    destroyTabView(id);
    if (closingActive) {
      const next =
        order[index + 1] ||
        order[index - 1] ||
        [...tabViews.keys()][0] ||
        "";
      activeTabId = next;
    }
    updateViewBounds();
    scheduleSessionWrite();
    touch("close_tab");
    trace("browser.tab_closed", {
      tab_id: id,
      source: String(source).slice(0, 40),
    });
    void updateBridge();
    return publish({ event: "tab_closed", tab_id: id });
  }

  function restoreClosedTab(closedId) {
    if (locked) return publish({ ok: false, error_code: "browser_locked" });
    if (tabViews.size >= MAX_TABS) {
      return publish({ ok: false, error_code: "browser_tab_limit" });
    }
    const { history, item } = removeRecentlyClosed(
      browsingHistory,
      closedId,
      DEFAULT_RETENTION_DAYS
    );
    if (!item) return publish({ ok: false, error_code: "browser_history_closed_missing" });
    browsingHistory = history;
    scheduleHistoryWrite();
    chromeOverlayOpen = false;
    const created = createTab(item.url, { activate: true, source: "history_restore" });
    if (!created || created.ok === false) {
      browsingHistory = {
        ...browsingHistory,
        recently_closed: [item, ...browsingHistory.recently_closed],
      };
      scheduleHistoryWrite();
      return created || publish({
        ok: false,
        error_code: "browser_tab_restore_failed",
      });
    }
    recordPageVisit(created.tab_id || activeTabId, { transition: "restored" });
    return publish({
      event: "history_restored",
      tab_id: created.tab_id,
      restored_url: item.url,
    });
  }

  function deleteHistory(payload = {}) {
    if (locked) return { ok: false, error_code: "browser_locked" };
    if (payload && payload.all === true) {
      browsingHistory = clearHistory(browsingHistory, { keepRecentlyClosed: true });
      scheduleHistoryWrite();
      return { ok: true, event: "history_cleared", ...queryHistory(payload) };
    }
    if (payload && payload.host) {
      browsingHistory = deleteHistoryByHost(
        browsingHistory,
        payload.host,
        DEFAULT_RETENTION_DAYS
      );
      scheduleHistoryWrite();
      return { ok: true, event: "history_host_deleted", ...queryHistory(payload) };
    }
    if (payload && payload.id) {
      browsingHistory = deleteHistoryEntry(
        browsingHistory,
        payload.id,
        DEFAULT_RETENTION_DAYS
      );
      scheduleHistoryWrite();
      return { ok: true, event: "history_entry_deleted", ...queryHistory(payload) };
    }
    return { ok: false, error_code: "browser_history_delete_invalid" };
  }

  function isBrowserSender(event) {
    return !!(
      browserWindow &&
      !browserWindow.isDestroyed() &&
      event &&
      event.sender &&
      event.sender.id === browserWindow.webContents.id
    );
  }

  function allowedSender(event, browserOnly = false) {
    return isBrowserSender(event) || (!browserOnly && isShellSender(event));
  }

  function createWindow() {
    if (browserWindow && !browserWindow.isDestroyed()) return browserWindow;
    locked = true;
    const win = new BrowserWindow({
      width: 1180,
      height: 820,
      minWidth: 720,
      minHeight: 560,
      show: false,
      autoHideMenuBar: true,
      title: text("browser_window_title"),
      icon: iconPath,
      webPreferences: {
        preload: browserPreload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
      },
    });
    browserWindow = win;
    observeWindow(win);
    win.setMenuBarVisibility(false);
    applyWindowIdentity(win, {
      appId: "Workbench.Personal.Browser",
      displayName: text("browser_window_title"),
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event, url) => {
      if (String(url || "") !== allowedLocalUrl) event.preventDefault();
    });
    win.webContents.on("will-redirect", (event, url) => {
      if (String(url || "") !== allowedLocalUrl) event.preventDefault();
    });
    win.webContents.on("before-input-event", (event, input) => {
      touch("chrome_input");
      handleBrowserShortcut(event, input);
    });
    win.webContents.on("before-mouse-event", () => touch("chrome_pointer"));
    win.webContents.on("did-finish-load", () => publish({ event: "ready" }));
    win.on("resize", () => {
      updateViewBounds();
      publish({ event: "resized" });
    });
    win.on("closed", () => {
      locked = true;
      clearAutoLockTimer();
      flushPreferences();
      flushTabSession();
      flushHistory();
      flushBookmarks();
      flushDownloads();
      flushPermissions();
      cancelSourceChecks("browser_closed");
      flushInformationSources();
      pauseAllLiveHandoffs("browser_closed");
      openPanel = "";
      chromeOverlayOpen = false;
      findOpen = false;
      if (extensionCompatibility) {
        void extensionCompatibility.suspend();
      }
      void updateBridge();
      destroyAllViews();
      if (browserWindow === win) browserWindow = null;
      publish({ event: "closed" });
    });
    win.loadFile(browserPage).catch((error) => {
      logger.error("[workbench.browser] Browser chrome failed to load", {
        error_code: String(error && error.code || "browser_chrome_failed").slice(0, 80),
      });
    });
    return win;
  }

  function open() {
    const win = createWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    publish({ event: "opened" });
    return publicState();
  }

  async function navigate(url) {
    if (locked) return publish({ ok: false, error_code: "browser_locked" });
    try {
      const target = resolveHumanBrowserInput(url, { homeUrl: DEFAULT_HOME_URL });
      chromeOverlayOpen = false;
      updateViewBounds();
      const contents = activeContents();
      if (!contents) {
        createTab(target, { activate: true, source: "navigate" });
        return publish({ event: "navigated" });
      }
      pauseLiveHandoffForHumanInput(activeTabId, "human_navigation");
      await contents.loadURL(target);
      touch("navigate");
      scheduleSessionWrite();
      return publish({ event: "navigated" });
    } catch (error) {
      return publish({
        ok: false,
        error_code: String(error && error.code || "navigation_failed"),
      });
    }
  }

  async function setAgentControl(enabled) {
    if (!debugRuntime) {
      return publish({ ok: false, error_code: "developer_mode_required" });
    }
    try {
      persistPreferencesNow({
        ...preferences,
        agent_control_enabled: enabled === true,
      });
    } catch (_error) {
      return publish({ ok: false, error_code: "preference_write_failed" });
    }
    if (enabled === true) {
      agentTakeoverHold = false;
    } else {
      clearAgentOccupancy();
      if (extensionCompatibility) {
        await extensionCompatibility.suspend();
      }
    }
    await updateBridge();
    if (enabled === true && !locked && extensionCompatibility) {
      await extensionRestore;
      await extensionCompatibility.restore(extensionManager.snapshot().items);
    }
    trace("browser.agent_control_changed", {
      enabled: preferences.agent_control_enabled,
      takeover_hold: agentTakeoverHold,
    });
    return publish({ event: "agent_control_changed" });
  }

  async function reset(event) {
    if (resetBusy) return publish({ ok: false, error_code: "browser_reset_busy" });
    if (!allowedSender(event)) return { ok: false, error_code: "unauthorised" };
    const options = {
      type: "warning",
      title: text("browser_reset_confirm_title"),
      message: text("browser_reset_confirm_message"),
      buttons: [text("browser_reset_confirm"), text("browser_cancel")],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    const response =
      browserWindow && !browserWindow.isDestroyed()
        ? await dialog.showMessageBox(browserWindow, options)
        : await dialog.showMessageBox(options);
    if (response.response !== 0) return publish({ event: "reset_cancelled" });
    resetBusy = true;
    try {
      await lock("reset");
      destroyAllViews();
      await extensionManager.clear();
      await browserSession.clearStorageData();
      await browserSession.clearCache();
      pinStore.reset();
      persistPreferencesNow({
        last_url: DEFAULT_HOME_URL,
        agent_control_enabled: false,
        auto_lock_minutes: DEFAULT_AUTO_LOCK_MINUTES,
      });
      tabSession = emptySession(DEFAULT_HOME_URL);
      activeTabId = tabSession.active_tab_id;
      writeTabSession(tabSessionFile, tabSession, DEFAULT_HOME_URL);
      browsingHistory = emptyHistory();
      clearHistoryWriteTimer();
      writeHistory(historyFile, browsingHistory, DEFAULT_RETENTION_DAYS);
      bookmarkStore = emptyBookmarks();
      clearBookmarksWriteTimer();
      writeBookmarks(bookmarksFile, bookmarkStore);
      downloadStore = emptyDownloads();
      clearDownloadsWriteTimer();
      writeDownloads(downloadsFile, downloadStore);
      sitePermissions = emptyPermissions();
      clearPermissionsWriteTimer();
      writePermissions(permissionsFile, sitePermissions);
      passwordVault.resetFile();
      pendingPasswordFills.clear();
      clearAgentOccupancy();
      agentTakeoverHold = false;
      actionAudit = clearAudit();
      writeAudit(auditFile, actionAudit);
      domainPolicy = emptyPolicy();
      writePolicy(domainPolicyFile, domainPolicy);
      informationSources = emptyInformationSources();
      clearSourcesWriteTimer();
      writeInformationSources(informationSourcesFile, informationSources);
      liveHandoffs.clear();
      handoffApprovals.clear();
      scheduleHandoffExpiryCheck();
      cancelSourceChecks("browser_reset");
      try {
        await privateBrowserSession.clearStorageData();
        await privateBrowserSession.clearCache();
      } catch (_error) {
        /* private partition may be empty */
      }
      openPanel = "";
      chromeOverlayOpen = false;
      findOpen = false;
      trace("browser.reset", { cleared_profile: true });
      return publish({ event: "reset_completed" });
    } finally {
      resetBusy = false;
    }
  }

  function register(channel, handler) {
    ipcMain.handle(channel, handler);
  }

  register("workbench:browser:getState", (event) =>
    allowedSender(event) ? publicState() : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:open", (event) =>
    isShellSender(event) ? open() : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:setupPin", (event, payload) =>
    allowedSender(event, true)
      ? setupPin(payload && payload.pin)
      : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:unlock", (event, payload) =>
    allowedSender(event, true)
      ? unlock(payload && payload.pin)
      : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:lock", (event) =>
    allowedSender(event, true)
      ? lock("user")
      : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:navigate", (event, payload) =>
    allowedSender(event, true)
      ? navigate(payload && payload.url)
      : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:back", (event) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    return navigateHistory("back");
  });
  register("workbench:browser:forward", (event) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    return navigateHistory("forward");
  });
  register("workbench:browser:reload", (event) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    const contents = activeContents();
    if (contents && contents.isLoading()) {
      contents.stop();
      touch("stop_loading");
      return publish({ event: "loading_stopped" });
    }
    return reloadActivePage();
  });
  register("workbench:browser:newTab", (event, payload) =>
    allowedSender(event, true)
      ? createTab(payload && payload.url, {
          activate: true,
          source: "chrome",
          private: !!(payload && payload.private === true),
        })
      : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:moveTab", (event, payload) =>
    allowedSender(event, true)
      ? moveTab(payload && payload.tab_id, payload && payload.to_index, {
          source: "chrome",
        })
      : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:reopenClosedTab", (event) =>
    allowedSender(event, true)
      ? reopenLatestClosedTab({ source: "chrome" })
      : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:closeTab", (event, payload) =>
    allowedSender(event, true)
      ? closeTab(payload && payload.tab_id, { source: "chrome" })
      : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:switchTab", (event, payload) =>
    allowedSender(event, true)
      ? switchTab(payload && payload.tab_id, { source: "chrome" })
      : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:setZoom", (event, payload) =>
    allowedSender(event, true)
      ? setActiveZoom(String(payload && payload.action || "reset"))
      : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:setPanel", (event, payload) =>
    allowedSender(event, true)
      ? setPanel(payload && payload.panel)
      : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:setChromeOverlay", (event, payload) =>
    allowedSender(event, true)
      ? setChromeOverlay(payload && payload.open === true)
      : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:historyQuery", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    touch("history_query");
    return { ok: true, ...queryHistory(payload || {}) };
  });
  register("workbench:browser:historyDelete", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    touch("history_delete");
    return deleteHistory(payload || {});
  });
  register("workbench:browser:historyClear", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    touch("history_clear");
    return deleteHistory({ ...(payload || {}), all: true });
  });
  register("workbench:browser:historyRestoreClosed", (event, payload) =>
    allowedSender(event, true)
      ? restoreClosedTab(payload && payload.id)
      : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:bookmarkQuery", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    touch("bookmark_query");
    return { ok: true, ...listBookmarks(bookmarkStore, payload || {}) };
  });
  register("workbench:browser:bookmarkAdd", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    touch("bookmark_add");
    const result = addBookmark(bookmarkStore, {
      url: payload && payload.url,
      title: payload && payload.title,
      parent_id: (payload && payload.parent_id) || OTHER_FOLDER_ID,
    });
    if (result.error_code) return { ok: false, error_code: result.error_code };
    bookmarkStore = result.bookmarks;
    scheduleBookmarksWrite();
    updateViewBounds();
    return {
      ok: true,
      existing: result.existing === true,
      bookmark: result.node,
      ...listBookmarks(bookmarkStore, payload || {}),
    };
  });
  register("workbench:browser:bookmarkUpdate", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    touch("bookmark_update");
    const result = updateBookmark(
      bookmarkStore,
      payload && payload.id,
      {
        title: payload && payload.title,
        parent_id: payload && payload.parent_id,
      }
    );
    if (result.error_code) return { ok: false, error_code: result.error_code };
    bookmarkStore = result.bookmarks;
    scheduleBookmarksWrite();
    updateViewBounds();
    return {
      ok: true,
      moved: result.moved === true,
      bookmark: result.node,
      ...listBookmarks(bookmarkStore, {
        query: payload && payload.query,
        parent_id: payload && payload.view_parent_id,
        limit: payload && payload.limit,
      }),
    };
  });
  register("workbench:browser:bookmarkFolderAdd", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    touch("bookmark_folder_add");
    const result = addFolder(bookmarkStore, {
      title: payload && payload.title,
      parent_id: (payload && payload.parent_id) || OTHER_FOLDER_ID,
    });
    bookmarkStore = result.bookmarks;
    scheduleBookmarksWrite();
    updateViewBounds();
    return {
      ok: true,
      folder: result.node,
      ...listBookmarks(bookmarkStore, {
        query: payload && payload.query,
        parent_id: payload && payload.view_parent_id,
        limit: payload && payload.limit,
      }),
    };
  });
  register("workbench:browser:bookmarkRemove", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    touch("bookmark_remove");
    let nodeId = String((payload && payload.id) || "").trim();
    if (!nodeId && payload && payload.url) {
      const found = findBookmarkByUrl(bookmarkStore, payload.url);
      nodeId = found ? found.id : "";
    }
    const result = removeBookmark(bookmarkStore, nodeId);
    if (result.error_code) return { ok: false, error_code: result.error_code };
    bookmarkStore = result.bookmarks;
    scheduleBookmarksWrite();
    updateViewBounds();
    return { ok: true, removed: result.removed, ...listBookmarks(bookmarkStore, payload || {}) };
  });
  register("workbench:browser:bookmarkSetBar", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    touch("bookmark_set_bar");
    const destination =
      payload && payload.pinned === true ? BAR_FOLDER_ID : OTHER_FOLDER_ID;
    const result = moveBookmark(
      bookmarkStore,
      payload && payload.id,
      destination
    );
    if (result.error_code) return { ok: false, error_code: result.error_code };
    bookmarkStore = result.bookmarks;
    scheduleBookmarksWrite();
    updateViewBounds();
    return {
      ok: true,
      pinned: destination === BAR_FOLDER_ID,
      moved: result.moved === true,
      bookmark: result.node,
      ...listBookmarks(bookmarkStore, payload || {}),
    };
  });
  register("workbench:browser:bookmarkToggleBar", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    const next =
      payload && Object.prototype.hasOwnProperty.call(payload, "visible")
        ? payload.visible === true
        : !bookmarkStore.bar_visible;
    bookmarkStore = setBarVisible(bookmarkStore, next);
    scheduleBookmarksWrite();
    updateViewBounds();
    touch("bookmark_bar");
    return publish({ event: "bookmark_bar_toggled" });
  });
  register("workbench:browser:bookmarkStar", (event) =>
    allowedSender(event, true)
      ? toggleStarCurrentPage()
      : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:bookmarkExport", (event) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    touch("bookmark_export");
    return { ok: true, html: exportBookmarksHtml(bookmarkStore) };
  });
  register("workbench:browser:bookmarkImport", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    const result = importBookmarksHtml(bookmarkStore, payload && payload.html, {
      parent_id: (payload && payload.parent_id) || OTHER_FOLDER_ID,
    });
    if (result.error_code) return { ok: false, error_code: result.error_code };
    bookmarkStore = result.bookmarks;
    scheduleBookmarksWrite();
    updateViewBounds();
    touch("bookmark_import");
    return {
      ok: true,
      imported: result.imported,
      ...listBookmarks(bookmarkStore, {}),
    };
  });
  register("workbench:browser:omniboxSuggest", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    const history = searchHistory(
      browsingHistory,
      { query: payload && payload.query, limit: 12 },
      DEFAULT_RETENTION_DAYS
    );
    return {
      ok: true,
      suggestions: omniboxSuggestions(
        bookmarkStore,
        history.entries,
        payload && payload.query,
        payload && payload.limit
      ),
    };
  });
  register("workbench:browser:find", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    touch("find");
    const result = findInActivePage({
      text: payload && payload.text,
      forward: payload && payload.forward !== false,
      findNext: payload && payload.findNext === true,
    });
    return publish({ event: "find", ...result });
  });
  register("workbench:browser:findStop", (event) =>
    allowedSender(event, true) ? stopFind() : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:downloadsQuery", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    const listed = listDownloads(downloadStore, payload || {});
    return {
      ok: true,
      ...listed,
      items: listed.items.map(publicDownload),
    };
  });
  register("workbench:browser:downloadCancel", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    const id = String((payload && payload.id) || "").trim();
    const item = activeDownloadItems.get(id);
    if (item && typeof item.cancel === "function") item.cancel();
    downloadStore = upsertDownload(downloadStore, {
      id,
      state: "cancelled",
      ended_at: new Date().toISOString(),
    });
    scheduleDownloadsWrite();
    return publish({ event: "download_cancelled", download_id: id });
  });
  register("workbench:browser:downloadOpen", async (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    const id = String((payload && payload.id) || "").trim();
    const entry = listDownloads(downloadStore, { limit: 100 }).items.find((item) => item.id === id);
    if (!entry || !entry.save_path) return { ok: false, error_code: "download_missing" };
    if (electronShell && typeof electronShell.openPath === "function") {
      const openError = await electronShell.openPath(entry.save_path);
      if (openError) return { ok: false, error_code: "download_open_failed", detail: openError };
    }
    return { ok: true, path: entry.save_path };
  });
  register("workbench:browser:downloadShow", async (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    const id = String((payload && payload.id) || "").trim();
    const entry = listDownloads(downloadStore, { limit: 100 }).items.find((item) => item.id === id);
    if (!entry || !entry.save_path) return { ok: false, error_code: "download_missing" };
    if (electronShell && typeof electronShell.showItemInFolder === "function") {
      electronShell.showItemInFolder(entry.save_path);
    }
    return { ok: true, path: entry.save_path };
  });
  register("workbench:browser:downloadClearCompleted", (event) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    downloadStore = clearCompletedDownloads(downloadStore);
    scheduleDownloadsWrite();
    return publish({ event: "downloads_cleared" });
  });
  register("workbench:browser:permissionsQuery", (event) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    return { ok: true, ...listPermissions(sitePermissions) };
  });
  register("workbench:browser:permissionSet", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    const origin = normaliseOrigin(payload && payload.origin);
    const permission = String((payload && payload.permission) || "").trim();
    const decision = String((payload && payload.decision) || "").trim();
    if (!origin || !permission || !["allow", "deny"].includes(decision)) {
      return { ok: false, error_code: "permission_payload_invalid" };
    }
    sitePermissions = setPermission(sitePermissions, origin, permission, decision);
    schedulePermissionsWrite();
    touch("permission_set");
    return { ok: true, ...listPermissions(sitePermissions) };
  });
  register("workbench:browser:permissionClear", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    if (payload && payload.all === true) {
      sitePermissions = clearAllPermissions(sitePermissions);
    } else {
      sitePermissions = clearOriginPermissions(sitePermissions, payload && payload.origin);
    }
    schedulePermissionsWrite();
    return { ok: true, ...listPermissions(sitePermissions) };
  });
  register("workbench:browser:vaultList", (event) => {
    if (!allowedSender(event, true) || locked) return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    if (!passwordVault.status().unlocked) return { ok: false, error_code: "vault_locked", entries: [] };
    return { ok: true, entries: passwordVault.listPublic() };
  });
  register("workbench:browser:vaultSave", (event, payload) => {
    if (!allowedSender(event, true) || locked) return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    if (!passwordVault.status().unlocked) return { ok: false, error_code: "vault_locked" };
    const active = activeRecord();
    if (active && active.private) return { ok: false, error_code: "vault_private_tab" };
    const result = passwordVault.save({
      origin: (payload && payload.origin) || normaliseVaultOrigin(activeContents() && activeContents().getURL()),
      username: payload && payload.username,
      password: payload && payload.password,
      label: payload && payload.label,
      id: payload && payload.id,
    }, "human");
    touch("vault_save");
    return result.ok ? publish({ event: "vault_saved", entry: result.entry }) : result;
  });
  register("workbench:browser:vaultRemove", (event, payload) => {
    if (!allowedSender(event, true) || locked) return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    if (!passwordVault.status().unlocked) return { ok: false, error_code: "vault_locked" };
    const result = passwordVault.remove(payload && payload.id, "human");
    return result.ok ? publish({ event: "vault_removed", entry: result.removed }) : result;
  });
  register("workbench:browser:vaultFill", async (event, payload) => {
    if (!allowedSender(event, true) || locked) return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    if (!passwordVault.status().unlocked) return { ok: false, error_code: "vault_locked" };
    const active = activeRecord();
    if (active && active.private) return { ok: false, error_code: "vault_private_tab" };
    const entryId = String((payload && payload.id) || "").trim();
    let secret = entryId ? passwordVault.getSecretById(entryId) : null;
    if (!secret) {
      const origin = normaliseVaultOrigin(payload && payload.origin) || normaliseVaultOrigin(activeContents() && activeContents().getURL());
      secret = (passwordVault.findForOrigin(origin) || [])[0] || null;
    }
    if (!secret) return { ok: false, error_code: "vault_no_match" };
    const filled = await fillCredentialIntoTab(activeTabId, secret);
    return filled.ok ? publish({ event: "vault_filled", entry_id: secret.id }) : filled;
  });
  register("workbench:browser:vaultGenerate", (event, payload) => {
    if (!allowedSender(event, true) || locked) return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    return { ok: true, password: generatePassword(payload && payload.length) };
  });
  register("workbench:browser:vaultExport", async (event) => {
    if (!allowedSender(event, true) || locked) return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    if (!passwordVault.status().unlocked) return { ok: false, error_code: "vault_locked" };
    const options = {
      type: "warning",
      title: text("browser_passwords_export"),
      message: text("browser_passwords_export_confirm", "Export saved passwords as a JSON file? Keep this file private."),
      buttons: [text("browser_passwords_export"), text("browser_cancel")],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    const response = browserWindow && !browserWindow.isDestroyed()
      ? await dialog.showMessageBox(browserWindow, options)
      : await dialog.showMessageBox(options);
    if (response.response !== 0) return { ok: false, event: "export_cancelled" };
    return { ok: true, export: passwordVault.exportSecrets() };
  });
  register("workbench:browser:vaultApproveFill", (event, payload) =>
    allowedSender(event, true) ? approvePasswordFill(payload && payload.id) : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:vaultDenyFill", (event, payload) =>
    allowedSender(event, true) ? denyPasswordFill(payload && payload.id) : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:handoffAgents", (event) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    return handoffAgentOptions();
  });
  register("workbench:browser:handoffStart", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    return startLiveHandoff(payload || {});
  });
  register("workbench:browser:handoffControl", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    return controlLiveHandoff(payload || {});
  });
  register("workbench:browser:handoffApproval", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    return resolveHandoffApproval(payload || {});
  });
  register("workbench:browser:sourceQuery", (event, payload) => {
    if (!allowedSender(event) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    return {
      ok: true,
      ...listInformationSources(informationSources, payload || {}),
    };
  });
  register("workbench:browser:sourceSave", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    return saveCurrentInformationSource(payload || {});
  });
  register("workbench:browser:sourceRemove", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    return removeSavedInformationSource(
      (payload && (payload.id || payload.source_id || payload.alias)) || ""
    );
  });
  register("workbench:browser:sourceCheck", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    return resolveInformationSource({
      source_id: payload && (payload.id || payload.source_id),
      alias: payload && payload.alias,
      mode: "live",
    });
  });
  register("workbench:browser:takeover", (event) =>
    allowedSender(event, true) ? humanTakeover() : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:auditQuery", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    return { ok: true, ...listAudit(actionAudit, payload || {}) };
  });
  register("workbench:browser:auditClear", (event) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    actionAudit = clearAudit();
    writeAudit(auditFile, actionAudit);
    recordBrowserAudit({ actor: "human", action: "audit_clear", outcome: "ok" });
    return publish({ event: "audit_cleared" });
  });
  register("workbench:browser:domainPolicyGet", (event) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    return { ok: true, policy: domainPolicy };
  });
  register("workbench:browser:domainPolicySet", (event, payload) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    const body = payload && typeof payload === "object" ? payload : {};
    if (body.mode) domainPolicy = setPolicyMode(domainPolicy, body.mode);
    if (body.add_deny) domainPolicy = addHost(domainPolicy, "deny", body.add_deny);
    if (body.add_allow) domainPolicy = addHost(domainPolicy, "allow", body.add_allow);
    if (body.remove_deny) domainPolicy = removeHost(domainPolicy, "deny", body.remove_deny);
    if (body.remove_allow) domainPolicy = removeHost(domainPolicy, "allow", body.remove_allow);
    if (body.policy && typeof body.policy === "object") {
      domainPolicy = {
        ...domainPolicy,
        mode: body.policy.mode === "allowlist" ? "allowlist" : domainPolicy.mode,
        allow: Array.isArray(body.policy.allow) ? body.policy.allow : domainPolicy.allow,
        deny: Array.isArray(body.policy.deny) ? body.policy.deny : domainPolicy.deny,
      };
      domainPolicy = setPolicyMode(domainPolicy, domainPolicy.mode);
    }
    writePolicy(domainPolicyFile, domainPolicy);
    recordBrowserAudit({
      actor: "human",
      action: "domain_policy_set",
      outcome: "ok",
      detail: { mode: domainPolicy.mode },
    });
    return publish({ event: "domain_policy_updated", policy: domainPolicy });
  });
  register("workbench:browser:pageSummary", async (event) => {
    if (!allowedSender(event, true) || locked) {
      return { ok: false, error_code: locked ? "browser_locked" : "unauthorised" };
    }
    const contents = activeContents();
    if (!contents) return { ok: false, error_code: "browser_page_unavailable" };
    const output = await executeBrowserAction(contents, "page_summary", {}, {
      assertAllowed: () => {
        if (locked) throw Object.assign(new Error("locked"), { code: "browser_locked" });
      },
    });
    recordBrowserAudit({
      actor: "human",
      action: "page_summary",
      tab_id: activeTabId || "",
      origin: safeOrigin(contents.getURL()),
      outcome: "ok",
    });
    return { ok: true, summary: output };
  });
  register("workbench:browser:exportPdf", async (event) =>
    allowedSender(event, true) ? exportActivePdf() : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:setAgentControl", (event, payload) =>
    allowedSender(event)
      ? setAgentControl(payload && payload.enabled === true)
      : { ok: false, error_code: "unauthorised" }
  );
  register("workbench:browser:reset", reset);

  async function dispose() {
    disposed = true;
    passwordVault.lock();
    pendingPasswordFills.clear();
    pauseAllLiveHandoffs("browser_disposed");
    liveHandoffs.clear();
    handoffApprovals.clear();
    cancelSourceChecks("browser_disposed");
    clearAgentOccupancy();
    agentTakeoverHold = false;
    clearAutoLockTimer();
    flushPreferences();
    flushTabSession();
    flushHistory();
    flushBookmarks();
    flushDownloads();
    flushPermissions();
    flushInformationSources();
    await extensionRestore;
    if (extensionCompatibility) {
      await extensionCompatibility.dispose();
    }
    await bridgeServer.stop();
    for (const channel of IPC_CHANNELS) ipcMain.removeHandler(channel);
    destroyAllViews();
    if (browserWindow && !browserWindow.isDestroyed()) browserWindow.destroy();
    browserWindow = null;
  }

  return Object.freeze({
    open,
    lock,
    publish,
    refreshLocale: () => {
      if (browserWindow && !browserWindow.isDestroyed()) {
        browserWindow.setTitle(text("browser_window_title"));
      }
      return publish({ event: "locale_changed" });
    },
    snapshot: publicState,
    listInformationSources: (payload = {}) =>
      locked
        ? { ok: false, error_code: "browser_locked", items: [], total: 0 }
        : {
          ok: true,
          ...listInformationSources(informationSources, payload || {}),
        },
    resolveInformationSource: (reference = {}, options = {}) =>
      resolveInformationSource(reference || {}, options || {}),
    dispose,
    bridgeServer,
  });
}

module.exports = {
  BOOKMARK_BAR_HEIGHT,
  BROWSER_CHROME_HEIGHT,
  BROWSER_PARTITION,
  BROWSER_PRIVATE_PARTITION,
  BROWSER_SIDE_PANEL_MAX_WIDTH,
  BROWSER_SIDE_PANEL_MIN_WIDTH,
  DEFAULT_AUTO_LOCK_MINUTES,
  DEFAULT_HOME_URL,
  DOWNLOAD_SHELF_HEIGHT,
  FIND_BAR_HEIGHT,
  IPC_CHANNELS,
  MAX_TABS,
  PREFERENCE_WRITE_DEBOUNCE_MS,
  browserSidePanelWidth,
  createEmbeddedBrowserController,
  hardenBrowserSession,
  isAllowedBrowserNavigation,
  passwordFillOriginMatches,
  readPreferences,
  writePreferences,
};
