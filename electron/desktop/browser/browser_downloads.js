"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DOWNLOADS_SCHEMA_VERSION = 1;
const MAX_DOWNLOAD_HISTORY = 100;

function createDownloadId() {
  return `dl_${crypto.randomBytes(8).toString("hex")}`;
}

function emptyDownloads() {
  return {
    schema_version: DOWNLOADS_SCHEMA_VERSION,
    items: [],
  };
}

function normaliseDownload(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id || "").trim();
  if (!/^dl_[a-f0-9]{8,32}$/iu.test(id)) return null;
  const state = ["progressing", "completed", "cancelled", "interrupted"].includes(
    String(raw.state || "")
  )
    ? String(raw.state)
    : "progressing";
  return {
    id,
    url: String(raw.url || "").slice(0, 4096),
    filename: String(raw.filename || "download").slice(0, 260),
    save_path: String(raw.save_path || "").slice(0, 1024),
    mime_type: String(raw.mime_type || "").slice(0, 120),
    total_bytes: Math.max(0, Number(raw.total_bytes) || 0),
    received_bytes: Math.max(0, Number(raw.received_bytes) || 0),
    state,
    started_at: String(raw.started_at || new Date().toISOString()).slice(0, 40),
    ended_at: raw.ended_at ? String(raw.ended_at).slice(0, 40) : "",
    private: raw.private === true,
  };
}

function normaliseDownloads(value) {
  if (!value || typeof value !== "object" || Number(value.schema_version) !== DOWNLOADS_SCHEMA_VERSION) {
    return emptyDownloads();
  }
  const items = (Array.isArray(value.items) ? value.items : [])
    .map(normaliseDownload)
    .filter(Boolean)
    .slice(0, MAX_DOWNLOAD_HISTORY);
  return {
    schema_version: DOWNLOADS_SCHEMA_VERSION,
    items,
  };
}

function readDownloads(filePath) {
  try {
    return normaliseDownloads(JSON.parse(fs.readFileSync(filePath, "utf8")));
  } catch (_error) {
    return emptyDownloads();
  }
}

function writeDownloads(filePath, downloads) {
  const payload = normaliseDownloads(downloads);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tempPath, filePath);
  return payload;
}

function upsertDownload(downloads, entry) {
  const base = normaliseDownloads(downloads);
  if (!entry || typeof entry !== "object") return base;
  const id = String(entry.id || "").trim();
  const index = id ? base.items.findIndex((item) => item.id === id) : -1;
  const merged = index >= 0 ? { ...base.items[index], ...entry } : { ...entry, id: id || createDownloadId() };
  const next = normaliseDownload(merged);
  if (!next) return base;
  if (index >= 0) base.items[index] = next;
  else base.items.unshift(next);
  base.items = base.items.slice(0, MAX_DOWNLOAD_HISTORY);
  return base;
}

function listDownloads(downloads, { limit = 50, active_only = false } = {}) {
  const base = normaliseDownloads(downloads);
  let items = base.items;
  if (active_only) {
    items = items.filter((item) => item.state === "progressing");
  }
  const max = Math.max(1, Math.min(100, Math.trunc(Number(limit) || 50)));
  return {
    items: items.slice(0, max),
    total: items.length,
    active_count: base.items.filter((item) => item.state === "progressing").length,
  };
}

function clearCompletedDownloads(downloads) {
  const base = normaliseDownloads(downloads);
  base.items = base.items.filter((item) => item.state === "progressing");
  return base;
}

function removeDownload(downloads, id) {
  const wanted = String(id || "").trim();
  const base = normaliseDownloads(downloads);
  base.items = base.items.filter((item) => item.id !== wanted);
  return base;
}

function publicDownload(item) {
  if (!item) return null;
  const total = Number(item.total_bytes) || 0;
  const received = Number(item.received_bytes) || 0;
  return {
    id: item.id,
    url: item.url,
    filename: item.filename,
    save_path: item.save_path,
    mime_type: item.mime_type,
    total_bytes: total,
    received_bytes: received,
    percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null,
    state: item.state,
    started_at: item.started_at,
    ended_at: item.ended_at || "",
    private: item.private === true,
  };
}

module.exports = {
  DOWNLOADS_SCHEMA_VERSION,
  MAX_DOWNLOAD_HISTORY,
  clearCompletedDownloads,
  createDownloadId,
  emptyDownloads,
  listDownloads,
  normaliseDownloads,
  publicDownload,
  readDownloads,
  removeDownload,
  upsertDownload,
  writeDownloads,
};
