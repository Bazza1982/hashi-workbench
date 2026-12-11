"use strict";

const crypto = require("crypto");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");

const BRIDGE_PROTOCOL_VERSION = 1;
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const REQUEST_READ_TIMEOUT_MS = 5_000;

function endpointForStateDirectory(stateDirectory, platform = process.platform) {
  const stableId = crypto
    .createHash("sha256")
    .update(path.resolve(String(stateDirectory || "")))
    .digest("hex")
    .slice(0, 16);
  if (platform === "win32") {
    return `\\\\.\\pipe\\workbench-embedded-browser-${stableId}`;
  }
  return path.join(os.tmpdir(), `workbench-embedded-browser-${stableId}.sock`);
}

function defaultBridgeDirectory(
  stateDirectory,
  environment = process.env,
  platform = process.platform
) {
  const localAppData = String(environment && environment.LOCALAPPDATA || "").trim();
  if (platform === "win32" && localAppData) {
    return path.join(localAppData, "Workbench", "embedded-browser-bridge");
  }
  return path.join(path.resolve(String(stateDirectory || "")), "browser");
}

function secureTokenEquals(expected, supplied) {
  const left = Buffer.from(String(expected || ""), "utf8");
  const right = Buffer.from(String(supplied || ""), "utf8");
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

class EmbeddedBrowserBridgeServer {
  constructor({
    stateDirectory,
    bridgeDirectory = "",
    execute,
    endpoint = "",
    fsModule = fs,
    netModule = net,
    logger = console,
  } = {}) {
    if (!stateDirectory) throw new TypeError("stateDirectory is required");
    if (typeof execute !== "function") throw new TypeError("execute is required");
    this.stateDirectory = path.resolve(String(stateDirectory));
    this.bridgeDirectory = bridgeDirectory
      ? path.resolve(String(bridgeDirectory))
      : defaultBridgeDirectory(this.stateDirectory);
    this.authFile = path.join(this.bridgeDirectory, "agent-bridge.key");
    this.descriptorFile = path.join(this.bridgeDirectory, "agent-bridge.json");
    this.endpoint = endpoint || endpointForStateDirectory(this.stateDirectory);
    this.execute = execute;
    this.fs = fsModule;
    this.net = netModule;
    this.logger = logger;
    this.server = null;
    this.sockets = new Set();
    this.authToken = "";
    this.instanceId = "";
    this.lifecycle = Promise.resolve();
  }

  _ensureAuthToken() {
    this.fs.mkdirSync(this.bridgeDirectory, { recursive: true });
    try {
      const existing = String(this.fs.readFileSync(this.authFile, "utf8")).trim();
      if (/^[a-f0-9]{64}$/iu.test(existing)) {
        this.authToken = existing;
        return existing;
      }
    } catch (_error) {
      /* generate below */
    }
    const token = crypto.randomBytes(32).toString("hex");
    this.fs.writeFileSync(this.authFile, `${token}\n`, { encoding: "utf8", mode: 0o600 });
    this.authToken = token;
    return token;
  }

  _writeDescriptor(enabled, { onlyIfOwned = false } = {}) {
    this.fs.mkdirSync(this.bridgeDirectory, { recursive: true });
    if (onlyIfOwned) {
      if (!this.instanceId) return null;
      try {
        const existing = JSON.parse(
          String(this.fs.readFileSync(this.descriptorFile, "utf8"))
        );
        if (String(existing.instance_id || "") !== this.instanceId) return existing;
      } catch (_error) {
        return null;
      }
    }
    const descriptor = {
      schema_version: BRIDGE_PROTOCOL_VERSION,
      backend: "workbench_embedded",
      enabled: enabled === true,
      transport: process.platform === "win32" ? "windows_named_pipe_jsonl" : "unix_jsonl",
      endpoint: this.endpoint,
      auth_file: this.authFile,
      instance_id: this.instanceId,
      state_directory: this.stateDirectory,
      runtime_class: String(process.env.HASHI_WORKBENCH_RUNTIME_CLASS || ""),
      run_id: String(process.env.HASHI_WORKBENCH_RUN_ID || ""),
      source_commit: String(process.env.HASHI_WORKBENCH_SOURCE_COMMIT || ""),
      source_branch: String(process.env.HASHI_WORKBENCH_SOURCE_BRANCH || ""),
      pid: process.pid,
      updated_at: new Date().toISOString(),
    };
    const tempFile = `${this.descriptorFile}.${process.pid}.${Date.now()}.tmp`;
    this.fs.writeFileSync(tempFile, `${JSON.stringify(descriptor, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    this.fs.renameSync(tempFile, this.descriptorFile);
    return descriptor;
  }

  _enqueue(operation) {
    const result = this.lifecycle.then(operation, operation);
    this.lifecycle = result.catch(() => {});
    return result;
  }

  async _start() {
    if (this.server && this.server.listening) return this.status();
    this.instanceId = crypto.randomBytes(16).toString("hex");
    this._ensureAuthToken();
    this._writeDescriptor(false);
    if (process.platform !== "win32") {
      try {
        this.fs.rmSync(this.endpoint, { force: true });
      } catch (_error) {
        /* stale socket cleanup is best effort */
      }
    }
    const server = this.net.createServer((socket) => this._handleSocket(socket));
    this.server = server;
    try {
      await new Promise((resolve, reject) => {
        const onError = (error) => {
          server.off("listening", onListening);
          reject(error);
        };
        const onListening = () => {
          server.off("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(this.endpoint);
      });
    } catch (error) {
      this.server = null;
      try {
        this._writeDescriptor(false, { onlyIfOwned: true });
      } catch (_descriptorError) {
        /* preserve the original listen failure */
      }
      this.instanceId = "";
      throw error;
    }
    server.on("error", (error) => {
      this.logger.warn?.("[workbench.browser] Agent bridge server error", {
        error_code: String(error && error.code || "bridge_server_error").slice(0, 80),
      });
    });
    this._writeDescriptor(true);
    return this.status();
  }

  start() {
    return this._enqueue(() => this._start());
  }

  _handleSocket(socket) {
    this.sockets.add(socket);
    socket.setEncoding("utf8");
    socket.setTimeout(REQUEST_READ_TIMEOUT_MS);
    let buffer = "";
    let finished = false;
    const respond = (payload) => {
      if (finished) return;
      finished = true;
      try {
        socket.end(`${JSON.stringify(payload)}\n`);
      } catch (_error) {
        socket.destroy();
      }
    };
    socket.on("close", () => {
      this.sockets.delete(socket);
    });
    socket.on("timeout", () => {
      respond({ ok: false, error: "request_timeout" });
    });
    socket.on("data", (chunk) => {
      if (finished) return;
      buffer += chunk;
      if (Buffer.byteLength(buffer, "utf8") > MAX_REQUEST_BYTES) {
        respond({ ok: false, error: "request_too_large" });
        return;
      }
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      socket.setTimeout(0);
      const raw = buffer.slice(0, newline).trim();
      Promise.resolve().then(async () => {
        let request = null;
        try {
          request = JSON.parse(raw);
        } catch (_error) {
          respond({ ok: false, error: "invalid_json" });
          return;
        }
        if (
          !request ||
          typeof request !== "object" ||
          !secureTokenEquals(this.authToken, request.auth_token)
        ) {
          respond({ ok: false, error: "unauthorised" });
          return;
        }
        try {
          const output = await this.execute(
            String(request.action || ""),
            request.args && typeof request.args === "object" ? request.args : {}
          );
          respond({
            ok: true,
            request_id: String(request.request_id || "").slice(0, 160),
            output: output == null ? "" : String(output),
            backend: "workbench_embedded",
          });
        } catch (error) {
          this.logger.warn?.("[workbench.browser] Agent action failed", {
            action: String(request.action || "").slice(0, 80),
            error_code: String(error && error.code || "browser_action_failed").slice(0, 80),
          });
          respond({
            ok: false,
            request_id: String(request.request_id || "").slice(0, 160),
            error: String(error && error.code || error && error.message || "browser_action_failed").slice(0, 300),
            backend: "workbench_embedded",
          });
        }
      });
    });
    socket.on("error", () => {
      finished = true;
    });
  }

  status() {
    return {
      running: !!(this.server && this.server.listening),
      starting: !!(this.server && !this.server.listening),
      endpoint: this.endpoint,
      descriptor_file: this.descriptorFile,
      auth_file: this.authFile,
    };
  }

  async _stop() {
    const server = this.server;
    this.server = null;
    if (this.instanceId) {
      try {
        this._writeDescriptor(false, { onlyIfOwned: true });
      } catch (_error) {
        /* shutdown must continue */
      }
    }
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    if (server) {
      await new Promise((resolve) => {
        try {
          server.close(() => resolve());
        } catch (error) {
          if (error && error.code !== "ERR_SERVER_NOT_RUNNING") throw error;
          resolve();
        }
      });
    }
    if (process.platform !== "win32") {
      try {
        this.fs.rmSync(this.endpoint, { force: true });
      } catch (_error) {
        /* best effort */
      }
    }
    this.instanceId = "";
    return this.status();
  }

  stop() {
    return this._enqueue(() => this._stop());
  }
}

module.exports = {
  BRIDGE_PROTOCOL_VERSION,
  EmbeddedBrowserBridgeServer,
  MAX_REQUEST_BYTES,
  REQUEST_READ_TIMEOUT_MS,
  defaultBridgeDirectory,
  endpointForStateDirectory,
  secureTokenEquals,
};
