"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const COMPATIBILITY_FILE = "workbench_compat.json";
const LEGACY_COMPATIBILITY_FILE = "aptenra_compat.json";
const COMPATIBILITY_SCHEMA_VERSION = 1;
const COMPATIBILITY_CHANNEL = "workbench_extension_compat_v1";
const IPC_READY = "workbench:extension-compatibility:ready";
const IPC_WORKER_MESSAGE = "workbench:extension-compatibility:workerMessage";
const IPC_EXECUTE_ACTION = "workbench:extension-compatibility:executeAction";
const IPC_HOST_MESSAGE = "workbench:extension-compatibility:hostMessage";
const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;
const CONNECT_TIMEOUT_MS = 8_000;
const REQUEST_TIMEOUT_MS = 20_000;

function compatibilityError(code, message) {
  return Object.assign(new Error(message), { code });
}

function safeJsonSize(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  } catch (_error) {
    return MAX_MESSAGE_BYTES + 1;
  }
}

function assertBoundedMessage(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw compatibilityError(
      "browser_extension_compatibility_message_invalid",
      "Extension compatibility messages must be objects"
    );
  }
  if (safeJsonSize(value) > MAX_MESSAGE_BYTES) {
    throw compatibilityError(
      "browser_extension_compatibility_message_too_large",
      "Extension compatibility message is too large"
    );
  }
  return value;
}

function readExtensionCompatibility(extensionPath, fsModule = fs) {
  const root = fsModule.realpathSync(path.resolve(String(extensionPath || "")));
  const primaryPath = path.join(root, COMPATIBILITY_FILE);
  const legacyPath = path.join(root, LEGACY_COMPATIBILITY_FILE);
  let descriptorPath = null;
  let descriptorName = COMPATIBILITY_FILE;
  if (fsModule.existsSync(primaryPath)) {
    descriptorPath = primaryPath;
  } else if (fsModule.existsSync(legacyPath)) {
    // Read-only compatibility for extensions installed before the Aptenra
    // retirement that still carry the legacy descriptor name.
    descriptorPath = legacyPath;
    descriptorName = LEGACY_COMPATIBILITY_FILE;
  } else {
    return null;
  }

  let raw = null;
  try {
    raw = JSON.parse(fsModule.readFileSync(descriptorPath, "utf8"));
  } catch (_error) {
    throw compatibilityError(
      "browser_extension_compatibility_invalid",
      `${descriptorName} is not valid JSON`
    );
  }
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Number(raw.schema_version) !== COMPATIBILITY_SCHEMA_VERSION ||
    String(raw.adapter || "") !== "browser_bridge_v1"
  ) {
    throw compatibilityError(
      "browser_extension_compatibility_invalid",
      `${descriptorName} requires schema_version 1 and adapter browser_bridge_v1`
    );
  }

  const bridgePage = String(raw.bridge_page || "").trim().replace(/\\/gu, "/");
  if (
    !bridgePage ||
    bridgePage.startsWith("/") ||
    bridgePage.split("/").some((part) => part === "..")
  ) {
    throw compatibilityError(
      "browser_extension_compatibility_invalid",
      "Extension compatibility bridge_page must be a relative extension file"
    );
  }
  const resolvedPage = fsModule.realpathSync(path.resolve(root, bridgePage));
  const relativePage = path.relative(root, resolvedPage);
  if (
    !relativePage ||
    relativePage.startsWith("..") ||
    path.isAbsolute(relativePage) ||
    !fsModule.statSync(resolvedPage).isFile()
  ) {
    throw compatibilityError(
      "browser_extension_compatibility_invalid",
      "Extension compatibility bridge_page escapes the extension directory"
    );
  }

  const capabilities = Array.isArray(raw.capabilities)
    ? [...new Set(
      raw.capabilities
        .map((item) => String(item || "").trim().slice(0, 80))
        .filter(Boolean)
    )].slice(0, 20)
    : [];
  return {
    schema_version: COMPATIBILITY_SCHEMA_VERSION,
    adapter: "browser_bridge_v1",
    bridge_page: relativePage.split(path.sep).join("/"),
    capabilities,
    probe_action: String(raw.probe_action || "active_tab").trim().slice(0, 80),
  };
}

function publicCompatibility(record, fallback = {}) {
  if (!record) return null;
  return {
    mode: "workbench_bridge",
    adapter: "browser_bridge_v1",
    ready: record.connected === true,
    capabilities: [...(record.config && record.config.capabilities || [])],
    connected_at: String(record.connectedAt || ""),
    last_error: String(record.lastError || ""),
    probe: record.probe
      ? {
        ok: record.probe.ok === true,
        action: String(record.probe.action || ""),
        error_code: String(record.probe.error_code || ""),
      }
      : null,
    ...fallback,
  };
}

class BrowserExtensionCompatibilityAdapter {
  constructor({
    WebContentsView,
    ipcMain,
    browserSession,
    preloadPath,
    execute,
    onEvent = () => {},
    logger = console,
    fsModule = fs,
  } = {}) {
    if (!WebContentsView || !ipcMain || !browserSession || !preloadPath) {
      throw new TypeError(
        "Extension compatibility requires WebContentsView, IPC, session, and preload APIs"
      );
    }
    if (typeof execute !== "function") {
      throw new TypeError("Extension compatibility requires an action executor");
    }
    this.WebContentsView = WebContentsView;
    this.ipcMain = ipcMain;
    this.browserSession = browserSession;
    this.preloadPath = path.resolve(String(preloadPath));
    this.execute = execute;
    this.onEvent = onEvent;
    this.logger = logger;
    this.fs = fsModule;
    this.records = new Map();
    this.senderIds = new Map();
    this.disposed = false;
    this._registerIpc();
  }

  _registerIpc() {
    this.ipcMain.handle(IPC_READY, (event, payload) =>
      this._handlePageReady(event, payload)
    );
    this.ipcMain.handle(IPC_WORKER_MESSAGE, (event, payload) =>
      this._handleWorkerMessage(event, payload)
    );
    this.ipcMain.handle(IPC_EXECUTE_ACTION, (event, payload) =>
      this._handleExecuteAction(event, payload)
    );
  }

  _recordForSender(event) {
    const senderId = Number(event && event.sender && event.sender.id || 0);
    const extensionId = this.senderIds.get(senderId);
    const record = extensionId ? this.records.get(extensionId) : null;
    if (
      !record ||
      !event ||
      !event.sender ||
      !record.view ||
      !record.view.webContents ||
      record.view.webContents.isDestroyed() ||
      event.sender.id !== record.view.webContents.id
    ) {
      throw compatibilityError(
        "browser_extension_compatibility_unauthorised",
        "Extension compatibility sender is not authorised"
      );
    }
    return record;
  }

  _handlePageReady(event, payload) {
    const record = this._recordForSender(event);
    const extensionId = String(payload && payload.extension_id || "").trim();
    if (extensionId !== record.id) {
      throw compatibilityError(
        "browser_extension_compatibility_unauthorised",
        "Extension compatibility identity does not match the loaded extension"
      );
    }
    record.pageReady = true;
    return { ok: true, channel: COMPATIBILITY_CHANNEL };
  }

  _sendHostMessage(record, payload) {
    assertBoundedMessage(payload);
    if (
      !record ||
      !record.view ||
      !record.view.webContents ||
      record.view.webContents.isDestroyed()
    ) {
      throw compatibilityError(
        "browser_extension_compatibility_unavailable",
        "Extension compatibility bridge page is unavailable"
      );
    }
    record.view.webContents.send(IPC_HOST_MESSAGE, payload);
  }

  _handleWorkerMessage(event, payload) {
    const record = this._recordForSender(event);
    const message = assertBoundedMessage(payload);
    const type = String(message.type || "").trim().slice(0, 80);
    if (type === "hello") {
      record.connected = true;
      record.connectedAt = new Date().toISOString();
      record.lastError = "";
      record.extensionMeta = {
        extension_version: String(message.extension_version || "").slice(0, 80),
        user_agent: String(message.user_agent || "").slice(0, 300),
        reason: String(message.reason || "").slice(0, 80),
        transport: String(message.transport || "workbench_bridge").slice(0, 80),
      };
      if (record.resolveConnected) {
        record.resolveConnected(true);
        record.resolveConnected = null;
      }
      this._sendHostMessage(record, {
        type: "hello_ack",
        host_name: "com.hashi.browser_bridge",
        host_version: "workbench-1",
        transport: "workbench_extension_ipc_v1",
      });
      this.onEvent({
        event: "extension_compatibility_connected",
        extension_id: record.id,
        adapter: record.config.adapter,
      });
      return { ok: true };
    }
    if (type === "response") {
      const requestId = String(message.request_id || "").slice(0, 160);
      const pending = record.pending.get(requestId);
      if (!pending) return { ok: false, error_code: "request_unknown" };
      record.pending.delete(requestId);
      clearTimeout(pending.timer);
      pending.resolve(message);
      return { ok: true };
    }
    if (type === "log") {
      this.onEvent({
        event: "extension_compatibility_log",
        extension_id: record.id,
        level: String(message.level || "info").slice(0, 20),
        message: String(message.message || "").slice(0, 300),
      });
      return { ok: true };
    }
    if (type === "heartbeat" || type === "pong") return { ok: true };
    return { ok: false, error_code: "message_type_unknown" };
  }

  async _handleExecuteAction(event, payload) {
    const record = this._recordForSender(event);
    if (!record.connected) {
      return {
        ok: false,
        error_code: "browser_extension_compatibility_not_connected",
      };
    }
    const request = assertBoundedMessage(payload);
    const action = String(request.action || "").trim().slice(0, 80);
    if (!action) {
      return { ok: false, error_code: "browser_action_required" };
    }
    try {
      const result = await this.execute({
        extensionId: record.id,
        action,
        args: request.args && typeof request.args === "object" ? request.args : {},
      });
      if (result && typeof result === "object" && !Array.isArray(result)) {
        return {
          ok: result.ok !== false,
          output: result.output == null ? "" : String(result.output),
          meta: result.meta || null,
          error: result.error ? String(result.error).slice(0, 300) : "",
        };
      }
      return { ok: true, output: result == null ? "" : String(result), meta: null };
    } catch (error) {
      return {
        ok: false,
        error_code: String(
          error && (error.code || error.message) ||
          "browser_extension_compatibility_action_failed"
        ).slice(0, 120),
        error: String(error && error.message || error).slice(0, 300),
      };
    }
  }

  _inspect(extension) {
    try {
      const config = readExtensionCompatibility(extension && extension.path, this.fs);
      return { config, error: null };
    } catch (error) {
      return { config: null, error };
    }
  }

  async attach(extension, { probe = true } = {}) {
    const id = String(extension && extension.id || "").trim();
    if (!id || !extension || extension.loaded !== true) {
      return null;
    }
    await this.detach(id);
    const inspected = this._inspect(extension);
    if (!inspected.config) {
      if (!inspected.error) return null;
      const record = {
        id,
        path: String(extension.path || ""),
        config: { adapter: "browser_bridge_v1", capabilities: [] },
        connected: false,
        connectedAt: "",
        lastError: String(
          inspected.error.code || inspected.error.message ||
          "browser_extension_compatibility_invalid"
        ).slice(0, 300),
        probe: null,
        view: null,
        pending: new Map(),
      };
      this.records.set(id, record);
      return publicCompatibility(record);
    }

    const record = {
      id,
      path: String(extension.path || ""),
      config: inspected.config,
      connected: false,
      connectedAt: "",
      lastError: "",
      extensionMeta: null,
      pageReady: false,
      probe: null,
      view: null,
      pending: new Map(),
      resolveConnected: null,
    };
    const connected = new Promise((resolve) => {
      record.resolveConnected = resolve;
    });
    this.records.set(id, record);

    const view = new this.WebContentsView({
      webPreferences: {
        session: this.browserSession,
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    const contents = view.webContents;
    record.view = view;
    this.senderIds.set(contents.id, id);
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    const allowedOrigin = `chrome-extension://${id}`;
    contents.on(
      "did-fail-load",
      (_event, errorCode, errorDescription, validatedUrl) => {
        record.lastError = String(
          errorDescription || `extension_page_load_${errorCode}`
        ).slice(0, 300);
        this.logger.warn?.("[workbench.browser] Extension compatibility page failed", {
          extension_id: id.slice(0, 160),
          error_code: String(errorCode || "").slice(0, 40),
          url: String(validatedUrl || "").slice(0, 300),
        });
      }
    );
    contents.on("preload-error", (_event, preloadPath, error) => {
      record.lastError = String(
        error && error.message || "extension_compatibility_preload_failed"
      ).slice(0, 300);
      this.logger.warn?.("[workbench.browser] Extension compatibility preload failed", {
        extension_id: id.slice(0, 160),
        preload: String(preloadPath || "").slice(0, 300),
        error_code: record.lastError,
      });
    });
    contents.on("console-message", (_event, details) => {
      const level = Number(details && details.level || 0);
      if (level < 2) return;
      this.logger.warn?.("[workbench.browser] Extension compatibility page console", {
        extension_id: id.slice(0, 160),
        level,
        message: String(details && details.message || "").slice(0, 300),
      });
    });
    contents.on("will-navigate", (event, url) => {
      try {
        if (new URL(String(url || "")).origin !== allowedOrigin) event.preventDefault();
      } catch (_error) {
        event.preventDefault();
      }
    });
    contents.on("destroyed", () => {
      this.senderIds.delete(contents.id);
      if (record.view === view) record.view = null;
      if (!this.disposed && this.records.get(id) === record) {
        record.connected = false;
        record.lastError = "browser_extension_compatibility_page_closed";
      }
    });

    const pageUrl = `${allowedOrigin}/${record.config.bridge_page}`;
    try {
      await contents.loadURL(pageUrl);
      let connectTimer = null;
      const connectedResult = await Promise.race([
        connected,
        new Promise((resolve) => {
          connectTimer = setTimeout(() => resolve(false), CONNECT_TIMEOUT_MS);
        }),
      ]);
      if (connectTimer) clearTimeout(connectTimer);
      record.resolveConnected = null;
      if (!connectedResult || !record.connected) {
        throw compatibilityError(
          "browser_extension_compatibility_connect_timeout",
          "Extension compatibility bridge did not connect"
        );
      }
      if (probe && record.config.probe_action) {
        try {
          await this.request(id, record.config.probe_action, {
            _audit: {
              agent_name: `extension:${id}`,
              call_id: `compatibility-probe-${Date.now()}`,
            },
          });
          record.probe = {
            ok: true,
            action: record.config.probe_action,
            error_code: "",
          };
        } catch (error) {
          record.probe = {
            ok: false,
            action: record.config.probe_action,
            error_code: String(error && (error.code || error.message) || "probe_failed")
              .slice(0, 120),
          };
          throw error;
        }
      }
      return publicCompatibility(record);
    } catch (error) {
      record.connected = false;
      record.lastError = String(
        error && (error.code || error.message) ||
        "browser_extension_compatibility_failed"
      ).slice(0, 300);
      this.logger.warn?.("[workbench.browser] Extension compatibility failed", {
        extension_id: id.slice(0, 160),
        error_code: record.lastError,
      });
      return publicCompatibility(record);
    }
  }

  request(extensionId, action, args = {}, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    const id = String(extensionId || "").trim();
    const record = this.records.get(id);
    if (!record || !record.connected) {
      return Promise.reject(
        compatibilityError(
          "browser_extension_compatibility_not_connected",
          "Extension compatibility bridge is not connected"
        )
      );
    }
    const requestId = crypto.randomBytes(16).toString("hex");
    const payload = {
      type: "request",
      request_id: requestId,
      action: String(action || "").trim().slice(0, 80),
      args: args && typeof args === "object" ? args : {},
    };
    assertBoundedMessage(payload);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        record.pending.delete(requestId);
        reject(
          compatibilityError(
            "browser_extension_compatibility_request_timeout",
            "Extension compatibility request timed out"
          )
        );
      }, Math.max(100, Math.min(Number(timeoutMs) || REQUEST_TIMEOUT_MS, 60_000)));
      record.pending.set(requestId, {
        timer,
        resolve: (response) => {
          if (!response || response.ok !== true) {
            reject(
              compatibilityError(
                String(response && (response.error_code || response.error) ||
                  "browser_extension_compatibility_action_failed").slice(0, 120),
                String(response && response.error || "Extension action failed").slice(0, 300)
              )
            );
            return;
          }
          resolve(response);
        },
        reject,
      });
      try {
        this._sendHostMessage(record, payload);
      } catch (error) {
        clearTimeout(timer);
        record.pending.delete(requestId);
        reject(error);
      }
    });
  }

  statusFor(extension) {
    const id = String(extension && extension.id || "").trim();
    if (id && this.records.has(id)) {
      return publicCompatibility(this.records.get(id));
    }
    const inspected = this._inspect(extension || {});
    if (!inspected.config && !inspected.error) return null;
    return {
      mode: "workbench_bridge",
      adapter: "browser_bridge_v1",
      ready: false,
      capabilities: inspected.config ? inspected.config.capabilities : [],
      connected_at: "",
      last_error: inspected.error
        ? String(inspected.error.code || inspected.error.message).slice(0, 300)
        : "",
      probe: null,
    };
  }

  decorateExtension(extension) {
    if (!extension || typeof extension !== "object") return extension;
    const compatibility = this.statusFor(extension);
    return compatibility ? { ...extension, compatibility } : extension;
  }

  decorateResult(result) {
    if (!result || typeof result !== "object") return result;
    const output = { ...result };
    if (output.extension) {
      output.extension = this.decorateExtension(output.extension);
    }
    if (Array.isArray(output.items)) {
      output.items = output.items.map((item) => this.decorateExtension(item));
    }
    return output;
  }

  async restore(extensions = []) {
    const results = [];
    for (const extension of Array.isArray(extensions) ? extensions : []) {
      if (!extension || extension.enabled === false || extension.loaded !== true) continue;
      results.push(await this.attach(extension));
    }
    return results;
  }

  async detach(extensionId) {
    const id = String(extensionId || "").trim();
    const record = this.records.get(id);
    if (!record) return false;
    this.records.delete(id);
    for (const pending of record.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(
        compatibilityError(
          "browser_extension_compatibility_disconnected",
          "Extension compatibility bridge disconnected"
        )
      );
    }
    record.pending.clear();
    if (
      record.view &&
      record.view.webContents &&
      !record.view.webContents.isDestroyed()
    ) {
      const contents = record.view.webContents;
      this.senderIds.delete(contents.id);
      record.view = null;
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          resolve();
        };
        const timeout = setTimeout(finish, 2_000);
        contents.once("destroyed", finish);
        // A compatibility response may have reached Main before the renderer's
        // ipcRenderer.invoke promise has unwound. Close on the next turn.
        setImmediate(() => {
          if (!contents.isDestroyed()) {
            contents.close({ waitForBeforeUnload: false });
          }
        });
      });
    }
    record.view = null;
    record.connected = false;
    return true;
  }

  async suspend() {
    for (const id of [...this.records.keys()]) {
      await this.detach(id);
    }
  }

  async dispose() {
    this.disposed = true;
    await this.suspend();
    this.ipcMain.removeHandler(IPC_READY);
    this.ipcMain.removeHandler(IPC_WORKER_MESSAGE);
    this.ipcMain.removeHandler(IPC_EXECUTE_ACTION);
  }
}

module.exports = {
  COMPATIBILITY_CHANNEL,
  COMPATIBILITY_FILE,
  COMPATIBILITY_SCHEMA_VERSION,
  CONNECT_TIMEOUT_MS,
  IPC_EXECUTE_ACTION,
  IPC_HOST_MESSAGE,
  IPC_READY,
  IPC_WORKER_MESSAGE,
  MAX_MESSAGE_BYTES,
  REQUEST_TIMEOUT_MS,
  BrowserExtensionCompatibilityAdapter,
  assertBoundedMessage,
  publicCompatibility,
  readExtensionCompatibility,
};
