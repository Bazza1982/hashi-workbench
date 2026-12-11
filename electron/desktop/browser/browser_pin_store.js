"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const PIN_PATTERN = /^.{4,8}$/u;
const KDF = Object.freeze({
  algorithm: "scrypt",
  keyLength: 32,
  N: 32768,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024,
});
const FAILURE_THRESHOLD = 5;
const BASE_COOLDOWN_MS = 30_000;
const MAX_COOLDOWN_MS = 15 * 60_000;

function publicSnapshot(record, now = Date.now()) {
  const value = record && typeof record === "object" ? record : {};
  const lockedUntil = Math.max(0, Number(value.locked_until_ms) || 0);
  return {
    configured: typeof value.pin_hash === "string" && typeof value.salt === "string",
    failed_attempts: Math.max(0, Number(value.failed_attempts) || 0),
    locked_until_ms: lockedUntil,
    retry_after_ms: Math.max(0, lockedUntil - now),
  };
}

function validatePin(pin) {
  const value = String(pin == null ? "" : pin).trim();
  if (!PIN_PATTERN.test(value)) {
    throw Object.assign(
      new Error("PIN must contain between 4 and 8 characters"),
      { code: "pin_format_invalid" }
    );
  }
  return value;
}

function derivePinHash(pin, salt, cryptoModule = crypto) {
  return cryptoModule.scryptSync(
    Buffer.from(pin, "utf8"),
    salt,
    KDF.keyLength,
    {
      N: KDF.N,
      r: KDF.r,
      p: KDF.p,
      maxmem: KDF.maxmem,
    }
  );
}

function cooldownForFailures(failedAttempts) {
  if (failedAttempts < FAILURE_THRESHOLD) return 0;
  const exponent = Math.min(8, failedAttempts - FAILURE_THRESHOLD);
  return Math.min(MAX_COOLDOWN_MS, BASE_COOLDOWN_MS * (2 ** exponent));
}

class BrowserPinStore {
  constructor({
    filePath,
    fsModule = fs,
    cryptoModule = crypto,
    now = () => Date.now(),
  } = {}) {
    if (!filePath) throw new TypeError("BrowserPinStore requires filePath");
    this.filePath = path.resolve(String(filePath));
    this.fs = fsModule;
    this.crypto = cryptoModule;
    this.now = now;
    this.record = this._read();
  }

  _read() {
    try {
      const parsed = JSON.parse(this.fs.readFileSync(this.filePath, "utf8"));
      if (!parsed || parsed.schema_version !== 1) return {};
      return parsed;
    } catch (_error) {
      return {};
    }
  }

  _write(record) {
    this.fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    this.fs.writeFileSync(tempPath, `${JSON.stringify(record, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    this.fs.renameSync(tempPath, this.filePath);
    this.record = record;
    return publicSnapshot(record, this.now());
  }

  snapshot() {
    return publicSnapshot(this.record, this.now());
  }

  set(pin) {
    const normalized = validatePin(pin);
    const salt = this.crypto.randomBytes(16);
    const pinHash = derivePinHash(normalized, salt, this.crypto);
    return this._write({
      schema_version: 1,
      kdf: {
        algorithm: KDF.algorithm,
        N: KDF.N,
        r: KDF.r,
        p: KDF.p,
        key_length: KDF.keyLength,
      },
      salt: salt.toString("base64"),
      pin_hash: pinHash.toString("base64"),
      failed_attempts: 0,
      locked_until_ms: 0,
      updated_at: new Date(this.now()).toISOString(),
    });
  }

  verify(pin) {
    const now = this.now();
    const snapshot = publicSnapshot(this.record, now);
    if (!snapshot.configured) {
      return { ok: false, error_code: "pin_not_configured", ...snapshot };
    }
    if (snapshot.retry_after_ms > 0) {
      return { ok: false, error_code: "pin_cooldown", ...snapshot };
    }

    let normalized = "";
    try {
      normalized = validatePin(pin);
    } catch (_error) {
      normalized = String(pin == null ? "" : pin);
    }

    const expected = Buffer.from(this.record.pin_hash, "base64");
    const actual = derivePinHash(
      normalized,
      Buffer.from(this.record.salt, "base64"),
      this.crypto
    );
    const matches =
      expected.length === actual.length &&
      this.crypto.timingSafeEqual(expected, actual);

    if (matches) {
      const next = {
        ...this.record,
        failed_attempts: 0,
        locked_until_ms: 0,
        verified_at: new Date(now).toISOString(),
      };
      this._write(next);
      return { ok: true, ...publicSnapshot(next, now) };
    }

    const failedAttempts = snapshot.failed_attempts + 1;
    const cooldown = cooldownForFailures(failedAttempts);
    const next = {
      ...this.record,
      failed_attempts: failedAttempts,
      locked_until_ms: cooldown ? now + cooldown : 0,
      last_failed_at: new Date(now).toISOString(),
    };
    this._write(next);
    return {
      ok: false,
      error_code: cooldown ? "pin_cooldown" : "pin_incorrect",
      ...publicSnapshot(next, now),
    };
  }

  reset() {
    try {
      this.fs.rmSync(this.filePath, { force: true });
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
    }
    this.record = {};
    return this.snapshot();
  }
}

module.exports = {
  BASE_COOLDOWN_MS,
  BrowserPinStore,
  FAILURE_THRESHOLD,
  KDF,
  MAX_COOLDOWN_MS,
  PIN_PATTERN,
  cooldownForFailures,
  derivePinHash,
  publicSnapshot,
  validatePin,
};
