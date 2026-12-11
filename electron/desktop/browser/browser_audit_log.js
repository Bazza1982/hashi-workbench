"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const AUDIT_SCHEMA_VERSION = 1;
const MAX_AUDIT_ENTRIES = 500;

function createAuditId() {
  return `aud_${crypto.randomBytes(6).toString("hex")}`;
}

function emptyAudit() {
  return {
    schema_version: AUDIT_SCHEMA_VERSION,
    entries: [],
  };
}

function redactDetail(detail) {
  if (detail == null) return "";
  if (typeof detail === "string") {
    return detail
      .replace(/password[=:]\s*\S+/giu, "password=[redacted]")
      .replace(/Bearer\s+\S+/giu, "Bearer [redacted]")
      .slice(0, 300);
  }
  if (typeof detail === "object") {
    try {
      const copy = { ...detail };
      for (const key of Object.keys(copy)) {
        if (/pass|secret|token|cookie|authorization/iu.test(key)) {
          copy[key] = "[redacted]";
        } else if (typeof copy[key] === "string") {
          copy[key] = String(copy[key]).slice(0, 200);
        }
      }
      return JSON.stringify(copy).slice(0, 400);
    } catch (_error) {
      return "[unserialisable]";
    }
  }
  return String(detail).slice(0, 300);
}

function normaliseEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    id: String(raw.id || createAuditId()).slice(0, 40),
    at: String(raw.at || new Date().toISOString()).slice(0, 40),
    actor: ["human", "agent", "system"].includes(String(raw.actor || ""))
      ? String(raw.actor)
      : "system",
    agent_name: String(raw.agent_name || "").slice(0, 120),
    action: String(raw.action || "").slice(0, 80),
    tab_id: String(raw.tab_id || "").slice(0, 40),
    origin: String(raw.origin || "").slice(0, 300),
    outcome: String(raw.outcome || "ok").slice(0, 40),
    detail: redactDetail(raw.detail),
  };
}

function normaliseAudit(value) {
  if (!value || typeof value !== "object" || Number(value.schema_version) !== AUDIT_SCHEMA_VERSION) {
    return emptyAudit();
  }
  const entries = (Array.isArray(value.entries) ? value.entries : [])
    .map(normaliseEntry)
    .filter(Boolean)
    .slice(0, MAX_AUDIT_ENTRIES);
  return { schema_version: AUDIT_SCHEMA_VERSION, entries };
}

function readAudit(filePath) {
  try {
    return normaliseAudit(JSON.parse(fs.readFileSync(filePath, "utf8")));
  } catch (_error) {
    return emptyAudit();
  }
}

function writeAudit(filePath, audit) {
  const payload = normaliseAudit(audit);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tempPath, filePath);
  return payload;
}

function appendAudit(audit, entry) {
  const base = normaliseAudit(audit);
  const next = normaliseEntry({
    id: createAuditId(),
    at: new Date().toISOString(),
    ...entry,
  });
  if (!next) return base;
  base.entries.unshift(next);
  base.entries = base.entries.slice(0, MAX_AUDIT_ENTRIES);
  return base;
}

function listAudit(audit, { limit = 50, actor = "" } = {}) {
  const base = normaliseAudit(audit);
  let entries = base.entries;
  const wanted = String(actor || "").trim();
  if (wanted) entries = entries.filter((item) => item.actor === wanted);
  const max = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 50)));
  return {
    entries: entries.slice(0, max),
    total: entries.length,
  };
}

function clearAudit() {
  return emptyAudit();
}

module.exports = {
  AUDIT_SCHEMA_VERSION,
  MAX_AUDIT_ENTRIES,
  appendAudit,
  clearAudit,
  createAuditId,
  emptyAudit,
  listAudit,
  normaliseAudit,
  readAudit,
  redactDetail,
  writeAudit,
};
