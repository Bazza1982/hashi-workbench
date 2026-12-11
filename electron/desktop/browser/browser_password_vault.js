"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const VAULT_SCHEMA_VERSION = 1;
const MAX_ENTRIES = 500;
const MAX_AUDIT = 200;
const MAX_TITLE = 160;
const KDF = Object.freeze({
  algorithm: "scrypt",
  keyLength: 32,
  N: 16384,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024,
});

function createEntryId() {
  return `cred_${crypto.randomBytes(8).toString("hex")}`;
}

function createApprovalId() {
  return `pwa_${crypto.randomBytes(8).toString("hex")}`;
}

function normaliseOrigin(value) {
  try {
    const url = new URL(String(value || ""));
    if (!["http:", "https:"].includes(url.protocol)) return "";
    return url.origin.slice(0, 300);
  } catch (_error) {
    return "";
  }
}

function normaliseUsername(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TITLE);
}

function emptyVaultFile() {
  return {
    schema_version: VAULT_SCHEMA_VERSION,
    salt: "",
    ciphertext: "",
    iv: "",
    tag: "",
    audit: [],
    updated_at: "",
  };
}

function deriveVaultKey(pin, salt, cryptoModule = crypto) {
  return cryptoModule.scryptSync(Buffer.from(String(pin), "utf8"), salt, KDF.keyLength, {
    N: KDF.N,
    r: KDF.r,
    p: KDF.p,
    maxmem: KDF.maxmem,
  });
}

function encryptEntries(entries, key, cryptoModule = crypto) {
  const iv = cryptoModule.randomBytes(12);
  const cipher = cryptoModule.createCipheriv("aes-256-gcm", key, iv);
  const plain = Buffer.from(JSON.stringify(Array.isArray(entries) ? entries : []), "utf8");
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString("base64"),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
  };
}

function decryptEntries(fileRecord, key, cryptoModule = crypto) {
  if (!fileRecord || !fileRecord.ciphertext || !fileRecord.iv || !fileRecord.tag) {
    return [];
  }
  const decipher = cryptoModule.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(fileRecord.iv, "base64")
  );
  decipher.setAuthTag(Buffer.from(fileRecord.tag, "base64"));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(fileRecord.ciphertext, "base64")),
    decipher.final(),
  ]);
  const parsed = JSON.parse(plain.toString("utf8"));
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      id: String(item.id || createEntryId()).slice(0, 40),
      origin: normaliseOrigin(item.origin) || String(item.origin || "").slice(0, 300),
      username: normaliseUsername(item.username),
      password: String(item.password || "").slice(0, 512),
      label: normaliseUsername(item.label || item.username),
      created_at: String(item.created_at || new Date().toISOString()).slice(0, 40),
      updated_at: String(item.updated_at || item.created_at || new Date().toISOString()).slice(
        0,
        40
      ),
    }))
    .filter((item) => item.origin && item.password)
    .slice(0, MAX_ENTRIES);
}

function readVaultFile(filePath, fsModule = fs) {
  try {
    const parsed = JSON.parse(fsModule.readFileSync(filePath, "utf8"));
    if (!parsed || Number(parsed.schema_version) !== VAULT_SCHEMA_VERSION) {
      return emptyVaultFile();
    }
    return {
      schema_version: VAULT_SCHEMA_VERSION,
      salt: String(parsed.salt || ""),
      ciphertext: String(parsed.ciphertext || ""),
      iv: String(parsed.iv || ""),
      tag: String(parsed.tag || ""),
      audit: Array.isArray(parsed.audit) ? parsed.audit.slice(0, MAX_AUDIT) : [],
      updated_at: String(parsed.updated_at || ""),
    };
  } catch (_error) {
    return emptyVaultFile();
  }
}

function writeVaultFile(filePath, record, fsModule = fs) {
  fsModule.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = {
    schema_version: VAULT_SCHEMA_VERSION,
    salt: String(record.salt || ""),
    ciphertext: String(record.ciphertext || ""),
    iv: String(record.iv || ""),
    tag: String(record.tag || ""),
    audit: Array.isArray(record.audit) ? record.audit.slice(0, MAX_AUDIT) : [],
    updated_at: new Date().toISOString(),
  };
  fsModule.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fsModule.renameSync(tempPath, filePath);
  return payload;
}

function pushAudit(audit, entry) {
  const next = [
    {
      id: `aud_${crypto.randomBytes(4).toString("hex")}`,
      at: new Date().toISOString(),
      action: String(entry.action || "").slice(0, 40),
      origin: String(entry.origin || "").slice(0, 300),
      actor: String(entry.actor || "human").slice(0, 40),
      entry_id: String(entry.entry_id || "").slice(0, 40),
    },
    ...(Array.isArray(audit) ? audit : []),
  ].slice(0, MAX_AUDIT);
  return next;
}

function publicEntry(entry) {
  if (!entry) return null;
  return {
    id: entry.id,
    origin: entry.origin,
    username: entry.username,
    label: entry.label || entry.username,
    created_at: entry.created_at,
    updated_at: entry.updated_at,
    // password intentionally omitted from public list shape helpers
  };
}

function publicEntryWithPassword(entry) {
  if (!entry) return null;
  return {
    ...publicEntry(entry),
    password: entry.password,
  };
}

class BrowserPasswordVault {
  constructor({
    filePath,
    fsModule = fs,
    cryptoModule = crypto,
  } = {}) {
    if (!filePath) throw new TypeError("BrowserPasswordVault requires filePath");
    this.filePath = path.resolve(String(filePath));
    this.fs = fsModule;
    this.crypto = cryptoModule;
    this.fileRecord = readVaultFile(this.filePath, this.fs);
    this.unlocked = false;
    this.entries = [];
    this.key = null;
  }

  status() {
    return {
      configured: Boolean(this.fileRecord.salt && this.fileRecord.ciphertext),
      unlocked: this.unlocked === true,
      entry_count: this.unlocked ? this.entries.length : null,
      audit: (this.fileRecord.audit || []).slice(0, 30).map((item) => ({
        id: item.id,
        at: item.at,
        action: item.action,
        origin: item.origin,
        actor: item.actor,
      })),
    };
  }

  lock() {
    this.unlocked = false;
    this.entries = [];
    if (this.key) {
      try {
        this.key.fill(0);
      } catch (_error) {
        /* best-effort wipe */
      }
    }
    this.key = null;
    return this.status();
  }

  unlock(pin) {
    const pinValue = String(pin == null ? "" : pin);
    if (!pinValue) {
      return { ok: false, error_code: "vault_pin_required", ...this.status() };
    }
    let salt;
    if (this.fileRecord.salt) {
      salt = Buffer.from(this.fileRecord.salt, "base64");
    } else {
      salt = this.crypto.randomBytes(16);
      this.fileRecord.salt = salt.toString("base64");
    }
    const key = deriveVaultKey(pinValue, salt, this.crypto);
    try {
      if (this.fileRecord.ciphertext) {
        this.entries = decryptEntries(this.fileRecord, key, this.crypto);
      } else {
        this.entries = [];
        const sealed = encryptEntries([], key, this.crypto);
        this.fileRecord = writeVaultFile(
          this.filePath,
          {
            ...this.fileRecord,
            salt: salt.toString("base64"),
            ...sealed,
            audit: this.fileRecord.audit || [],
          },
          this.fs
        );
      }
    } catch (_error) {
      try {
        key.fill(0);
      } catch (_wipeError) {
        /* ignore */
      }
      return { ok: false, error_code: "vault_unlock_failed", ...this.status() };
    }
    this.key = key;
    this.unlocked = true;
    return { ok: true, ...this.status() };
  }

  _requireUnlocked() {
    if (!this.unlocked || !this.key) {
      throw Object.assign(new Error("Password vault is locked"), {
        code: "vault_locked",
      });
    }
  }

  _persist(auditEntry) {
    this._requireUnlocked();
    const sealed = encryptEntries(this.entries, this.key, this.crypto);
    const audit = auditEntry
      ? pushAudit(this.fileRecord.audit, auditEntry)
      : this.fileRecord.audit || [];
    this.fileRecord = writeVaultFile(
      this.filePath,
      {
        salt: this.fileRecord.salt,
        ...sealed,
        audit,
      },
      this.fs
    );
  }

  listPublic() {
    this._requireUnlocked();
    return this.entries.map(publicEntry);
  }

  /** Human-only. Never expose via Agent bridge. */
  listSecrets() {
    this._requireUnlocked();
    return this.entries.map(publicEntryWithPassword);
  }

  findForOrigin(origin) {
    this._requireUnlocked();
    const key = normaliseOrigin(origin);
    if (!key) return [];
    return this.entries.filter((entry) => entry.origin === key);
  }

  hasForOrigin(origin) {
    if (!this.unlocked) return false;
    return this.findForOrigin(origin).length > 0;
  }

  save({ origin, username = "", password = "", label = "", id = "" } = {}, actor = "human") {
    this._requireUnlocked();
    const originKey = normaliseOrigin(origin);
    const secret = String(password || "");
    if (!originKey || !secret) {
      return { ok: false, error_code: "vault_entry_invalid" };
    }
    if (this.entries.length >= MAX_ENTRIES && !id) {
      return { ok: false, error_code: "vault_limit" };
    }
    const now = new Date().toISOString();
    const existingIndex = id
      ? this.entries.findIndex((entry) => entry.id === id)
      : this.entries.findIndex(
          (entry) =>
            entry.origin === originKey && entry.username === normaliseUsername(username)
        );
    let entry;
    if (existingIndex >= 0) {
      entry = {
        ...this.entries[existingIndex],
        username: normaliseUsername(username),
        password: secret.slice(0, 512),
        label: normaliseUsername(label || username),
        updated_at: now,
      };
      this.entries[existingIndex] = entry;
    } else {
      entry = {
        id: createEntryId(),
        origin: originKey,
        username: normaliseUsername(username),
        password: secret.slice(0, 512),
        label: normaliseUsername(label || username),
        created_at: now,
        updated_at: now,
      };
      this.entries.unshift(entry);
    }
    this._persist({
      action: existingIndex >= 0 ? "update" : "save",
      origin: originKey,
      actor,
      entry_id: entry.id,
    });
    return { ok: true, entry: publicEntry(entry) };
  }

  remove(entryId, actor = "human") {
    this._requireUnlocked();
    const id = String(entryId || "").trim();
    const before = this.entries.length;
    const removed = this.entries.find((entry) => entry.id === id) || null;
    this.entries = this.entries.filter((entry) => entry.id !== id);
    if (this.entries.length === before) {
      return { ok: false, error_code: "vault_entry_missing" };
    }
    this._persist({
      action: "remove",
      origin: removed ? removed.origin : "",
      actor,
      entry_id: id,
    });
    return { ok: true, removed: publicEntry(removed) };
  }

  getSecretById(entryId) {
    this._requireUnlocked();
    const id = String(entryId || "").trim();
    return this.entries.find((entry) => entry.id === id) || null;
  }

  /** Human export after confirmation — includes secrets. */
  exportSecrets() {
    this._requireUnlocked();
    this.fileRecord.audit = pushAudit(this.fileRecord.audit, {
      action: "export",
      origin: "",
      actor: "human",
    });
    this._persist(null);
    return {
      schema_version: VAULT_SCHEMA_VERSION,
      exported_at: new Date().toISOString(),
      entries: this.entries.map(publicEntryWithPassword),
    };
  }

  clearAll(actor = "human") {
    this._requireUnlocked();
    this.entries = [];
    this._persist({ action: "clear", origin: "", actor });
    return { ok: true };
  }

  resetFile() {
    this.lock();
    try {
      this.fs.rmSync(this.filePath, { force: true });
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
    }
    this.fileRecord = emptyVaultFile();
    return this.status();
  }
}

function generatePassword(length = 20, cryptoModule = crypto) {
  const size = Math.max(12, Math.min(64, Math.trunc(Number(length) || 20)));
  const alphabet =
    "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%^&*-_=+";
  const bytes = cryptoModule.randomBytes(size);
  let out = "";
  for (let index = 0; index < size; index += 1) {
    out += alphabet[bytes[index] % alphabet.length];
  }
  return out;
}

function buildAutofillScript({ username = "", password = "" } = {}) {
  return `(() => {
    const user = ${JSON.stringify(String(username || ""))};
    const pass = ${JSON.stringify(String(password || ""))};
    const passwordInputs = Array.from(document.querySelectorAll('input[type="password"]'))
      .filter((el) => !el.disabled && el.offsetParent !== null);
    if (!passwordInputs.length) return { ok: false, reason: "no_password_field" };
    const passwordInput = passwordInputs[0];
    const form = passwordInput.form || passwordInput.closest("form");
    const candidates = form
      ? Array.from(form.querySelectorAll("input"))
      : Array.from(document.querySelectorAll("input"));
    const usernameInput = candidates.find((el) => {
      if (el === passwordInput || el.disabled) return false;
      const type = String(el.type || "text").toLowerCase();
      if (["hidden", "submit", "button", "checkbox", "radio", "file", "password"].includes(type)) {
        return false;
      }
      const name = String(el.name || el.id || el.autocomplete || "").toLowerCase();
      return /user|email|login|account|id|name/i.test(name) || type === "email" || type === "text";
    }) || candidates.find((el) => {
      const type = String(el.type || "text").toLowerCase();
      return el !== passwordInput && !el.disabled && (type === "text" || type === "email");
    });
    const setValue = (element, value) => {
      if (!element) return;
      element.focus();
      const prototype = element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      if (setter) setter.call(element, value);
      else element.value = value;
      element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    };
    if (user) setValue(usernameInput, user);
    setValue(passwordInput, pass);
    return {
      ok: true,
      filled_username: Boolean(user && usernameInput),
      filled_password: true,
    };
  })()`;
}

function isSensitiveOrigin(origin) {
  const key = normaliseOrigin(origin).toLowerCase();
  if (!key) return true;
  return /bank|pay|paypal|stripe|checkout|wallet|crypto|coinbase|binance|invest|broker|insurance|tax|gov|irs|hmrc/i.test(
    key
  );
}

module.exports = {
  BrowserPasswordVault,
  KDF,
  MAX_ENTRIES,
  VAULT_SCHEMA_VERSION,
  buildAutofillScript,
  createApprovalId,
  createEntryId,
  decryptEntries,
  deriveVaultKey,
  emptyVaultFile,
  encryptEntries,
  generatePassword,
  isSensitiveOrigin,
  normaliseOrigin,
  publicEntry,
  publicEntryWithPassword,
  pushAudit,
  readVaultFile,
  writeVaultFile,
};
