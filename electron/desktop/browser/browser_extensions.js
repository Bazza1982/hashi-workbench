"use strict";

const fs = require("fs");
const path = require("path");

const EXTENSIONS_SCHEMA_VERSION = 1;
const MAX_MANAGED_EXTENSIONS = 50;

function extensionError(code, message) {
  return Object.assign(new Error(message), { code });
}

function emptyExtensions() {
  return {
    schema_version: EXTENSIONS_SCHEMA_VERSION,
    extensions: [],
  };
}

function normaliseExtension(raw) {
  if (!raw || typeof raw !== "object") return null;
  const sourcePath = String(raw.path || "").trim().slice(0, 4096);
  if (!sourcePath) return null;
  return {
    id: String(raw.id || "").trim().slice(0, 160),
    path: sourcePath,
    name: String(raw.name || "").trim().slice(0, 160),
    version: String(raw.version || "").trim().slice(0, 80),
    enabled: raw.enabled !== false,
    allow_file_access: raw.allow_file_access === true,
    created_at: String(raw.created_at || new Date().toISOString()).slice(0, 40),
    updated_at: String(raw.updated_at || new Date().toISOString()).slice(0, 40),
    last_error: String(raw.last_error || "").trim().slice(0, 300),
  };
}

function normaliseExtensions(value) {
  const input = value && typeof value === "object" ? value : {};
  const extensions = [];
  const seenPaths = new Set();
  for (const raw of Array.isArray(input.extensions) ? input.extensions : []) {
    const item = normaliseExtension(raw);
    if (
      !item ||
      seenPaths.has(item.path) ||
      extensions.length >= MAX_MANAGED_EXTENSIONS
    ) {
      continue;
    }
    seenPaths.add(item.path);
    extensions.push(item);
  }
  return {
    schema_version: EXTENSIONS_SCHEMA_VERSION,
    extensions,
  };
}

function readExtensions(filePath) {
  try {
    return normaliseExtensions(JSON.parse(fs.readFileSync(filePath, "utf8")));
  } catch (_error) {
    return emptyExtensions();
  }
}

function writeExtensions(filePath, value) {
  const store = normaliseExtensions(value);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(store, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(temporary, filePath);
  return store;
}

function resolveExtensionDirectory(value) {
  const requested = String(value || "").trim();
  if (!requested) {
    throw extensionError(
      "browser_extension_path_required",
      "An unpacked extension directory is required"
    );
  }
  let resolved = "";
  try {
    resolved = fs.realpathSync(path.resolve(requested));
  } catch (_error) {
    throw extensionError(
      "browser_extension_path_missing",
      `Extension directory does not exist: ${requested}`
    );
  }
  let stat = null;
  try {
    stat = fs.statSync(resolved);
  } catch (_error) {
    stat = null;
  }
  if (!stat || !stat.isDirectory()) {
    throw extensionError(
      "browser_extension_path_invalid",
      `Extension path is not a directory: ${resolved}`
    );
  }
  return resolved;
}

function readExtensionManifest(extensionPath) {
  const resolved = resolveExtensionDirectory(extensionPath);
  const manifestPath = path.join(resolved, "manifest.json");
  let manifest = null;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (_error) {
    throw extensionError(
      "browser_extension_manifest_invalid",
      `Extension manifest is missing or invalid: ${manifestPath}`
    );
  }
  if (
    !manifest ||
    typeof manifest !== "object" ||
    Array.isArray(manifest) ||
    !String(manifest.name || "").trim() ||
    !String(manifest.version || "").trim()
  ) {
    throw extensionError(
      "browser_extension_manifest_invalid",
      `Extension manifest requires name and version: ${manifestPath}`
    );
  }
  return { path: resolved, manifest };
}

function publicExtension(record, loadedIds = new Set()) {
  const item = normaliseExtension(record);
  if (!item) return null;
  return {
    ...item,
    loaded: Boolean(item.id && loadedIds.has(item.id)),
  };
}

class BrowserExtensionManager {
  constructor({
    browserSession,
    filePath,
    logger = console,
  } = {}) {
    if (!browserSession) throw new TypeError("browserSession is required");
    if (!filePath) throw new TypeError("filePath is required");
    this.browserSession = browserSession;
    this.filePath = path.resolve(String(filePath));
    this.logger = logger;
    this.store = readExtensions(this.filePath);
    this.queue = Promise.resolve();
    this.restored = false;
  }

  _enqueue(operation) {
    const result = this.queue.then(operation, operation);
    this.queue = result.catch(() => {});
    return result;
  }

  _api() {
    const api = this.browserSession && this.browserSession.extensions;
    if (
      !api ||
      typeof api.loadExtension !== "function" ||
      typeof api.removeExtension !== "function" ||
      typeof api.getAllExtensions !== "function"
    ) {
      throw extensionError(
        "browser_extensions_unavailable",
        "This Electron runtime does not expose extension management"
      );
    }
    return api;
  }

  _loaded() {
    return this._api().getAllExtensions() || [];
  }

  _loadedIds() {
    return new Set(
      this._loaded()
        .map((item) => String(item && item.id || "").trim())
        .filter(Boolean)
    );
  }

  _write() {
    this.store = writeExtensions(this.filePath, this.store);
  }

  _find(reference) {
    const value = String(reference || "").trim();
    if (!value) return null;
    const requestedPath = path.resolve(value);
    return this.store.extensions.find(
      (item) => item.id === value || path.resolve(item.path) === requestedPath
    ) || null;
  }

  _upsert(extension, inspected, options = {}) {
    const now = new Date().toISOString();
    const id = String(extension && extension.id || "").trim();
    const existing = this.store.extensions.find(
      (item) => item.id === id || path.resolve(item.path) === inspected.path
    );
    const record = normaliseExtension({
      ...(existing || {}),
      id,
      path: inspected.path,
      name:
        String(extension && extension.name || "").trim() ||
        String(inspected.manifest.name || "").trim(),
      version:
        String(extension && extension.version || "").trim() ||
        String(inspected.manifest.version || "").trim(),
      enabled: true,
      allow_file_access: options.allowFileAccess === true,
      created_at: existing ? existing.created_at : now,
      updated_at: now,
      last_error: "",
    });
    this.store.extensions = this.store.extensions.filter(
      (item) =>
        item !== existing &&
        item.id !== record.id &&
        path.resolve(item.path) !== inspected.path
    );
    this.store.extensions.push(record);
    this.store.extensions = this.store.extensions.slice(-MAX_MANAGED_EXTENSIONS);
    this._write();
    return record;
  }

  async _load(extensionPath, options = {}, { force = false } = {}) {
    const inspected = readExtensionManifest(extensionPath);
    const loaded = this._loaded();
    const existingRecord = this._find(inspected.path);
    const existingLoaded = loaded.find(
      (item) =>
        (existingRecord && item.id === existingRecord.id) ||
        path.resolve(String(item.path || "")) === inspected.path
    );
    if (existingLoaded && !force) {
      const record = this._upsert(existingLoaded, inspected, options);
      return {
        ok: true,
        event: "extension_loaded",
        already_loaded: true,
        extension: publicExtension(record, this._loadedIds()),
      };
    }
    if (existingLoaded) {
      await this._api().removeExtension(existingLoaded.id);
    }
    let extension = null;
    try {
      extension = await this._api().loadExtension(inspected.path, {
        allowFileAccess: options.allowFileAccess === true,
      });
    } catch (error) {
      throw extensionError(
        "browser_extension_load_failed",
        String(error && error.message || "Electron could not load the extension").slice(0, 300)
      );
    }
    const record = this._upsert(extension, inspected, options);
    return {
      ok: true,
      event: force ? "extension_reloaded" : "extension_loaded",
      already_loaded: false,
      extension: publicExtension(record, this._loadedIds()),
    };
  }

  restore() {
    return this._enqueue(async () => {
      if (this.restored) {
        return { ok: true, restored: 0, ...this.snapshot() };
      }
      this.restored = true;
      let restored = 0;
      let changed = false;
      for (const record of [...this.store.extensions]) {
        if (!record.enabled) continue;
        try {
          const result = await this._load(record.path, {
            allowFileAccess: record.allow_file_access === true,
          }, { force: true });
          if (result.ok) restored += 1;
        } catch (error) {
          record.last_error = String(
            error && (error.code || error.message) || "browser_extension_restore_failed"
          ).slice(0, 300);
          record.updated_at = new Date().toISOString();
          changed = true;
          this.logger.warn?.("[workbench.browser] Extension restore failed", {
            extension_id: record.id,
            error_code: record.last_error,
          });
        }
      }
      if (changed) this._write();
      return { ok: true, restored, ...this.snapshot() };
    });
  }

  load(extensionPath, options = {}) {
    return this._enqueue(() => this._load(extensionPath, options));
  }

  reload(reference, options = {}) {
    return this._enqueue(async () => {
      const record = this._find(reference);
      if (!record) {
        const requestedPath = String(options.path || "").trim();
        const candidate = requestedPath || (
          path.isAbsolute(String(reference || "").trim())
            ? String(reference).trim()
            : ""
        );
        if (candidate) return this._load(candidate, options, { force: true });
        throw extensionError(
          "browser_extension_missing",
          "The managed extension could not be found"
        );
      }
      return this._load(record.path, {
        allowFileAccess:
          options.allowFileAccess === undefined
            ? record.allow_file_access
            : options.allowFileAccess === true,
      }, { force: true });
    });
  }

  disable(reference) {
    return this._enqueue(async () => {
      const record = this._find(reference);
      if (!record) {
        throw extensionError(
          "browser_extension_missing",
          "The managed extension could not be found"
        );
      }
      if (record.id && this._loadedIds().has(record.id)) {
        await this._api().removeExtension(record.id);
      }
      record.enabled = false;
      record.updated_at = new Date().toISOString();
      record.last_error = "";
      this._write();
      return {
        ok: true,
        event: "extension_disabled",
        extension: publicExtension(record, this._loadedIds()),
      };
    });
  }

  remove(reference) {
    return this._enqueue(async () => {
      const record = this._find(reference);
      if (!record) {
        throw extensionError(
          "browser_extension_missing",
          "The managed extension could not be found"
        );
      }
      if (record.id && this._loadedIds().has(record.id)) {
        await this._api().removeExtension(record.id);
      }
      this.store.extensions = this.store.extensions.filter((item) => item !== record);
      this._write();
      return {
        ok: true,
        event: "extension_removed",
        extension: publicExtension(record),
      };
    });
  }

  list() {
    return this._enqueue(async () => ({ ok: true, ...this.snapshot() }));
  }

  clear() {
    return this._enqueue(async () => {
      let api = null;
      try {
        api = this._api();
      } catch (_error) {
        api = null;
      }
      const loadedIds = api ? this._loadedIds() : new Set();
      for (const record of this.store.extensions) {
        if (!api || !record.id || !loadedIds.has(record.id)) continue;
        try {
          await api.removeExtension(record.id);
        } catch (_error) {
          /* Browser reset still clears the managed extension registry. */
        }
      }
      this.store = emptyExtensions();
      this._write();
      return { ok: true, event: "extensions_cleared", ...this.snapshot() };
    });
  }

  snapshot() {
    let loadedIds = new Set();
    try {
      loadedIds = this._loadedIds();
    } catch (_error) {
      /* Unsupported runtimes expose the saved state without claiming it is loaded. */
    }
    const items = this.store.extensions
      .map((item) => publicExtension(item, loadedIds))
      .filter(Boolean);
    return {
      items,
      total: items.length,
      loaded_count: items.filter((item) => item.loaded).length,
    };
  }
}

module.exports = {
  BrowserExtensionManager,
  EXTENSIONS_SCHEMA_VERSION,
  MAX_MANAGED_EXTENSIONS,
  emptyExtensions,
  normaliseExtensions,
  publicExtension,
  readExtensionManifest,
  readExtensions,
  resolveExtensionDirectory,
  writeExtensions,
};
