"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { normalizeBrowserUrl } = require("./embedded_browser_actions");

const HISTORY_SCHEMA_VERSION = 1;
const MAX_HISTORY_ENTRIES = 5000;
const MAX_RECENTLY_CLOSED = 25;
const DEFAULT_RETENTION_DAYS = 90;
const MAX_TITLE_CHARS = 160;
const DEFAULT_SEARCH_LIMIT = 50;
const MAX_SEARCH_LIMIT = 200;
const DEDUPE_WINDOW_MS = 30_000;

function createHistoryId() {
  return `hist_${crypto.randomBytes(8).toString("hex")}`;
}

function normaliseTitle(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TITLE_CHARS);
}

function normaliseHistoryUrl(value) {
  try {
    const href = normalizeBrowserUrl(value);
    return href || "";
  } catch (_error) {
    return "";
  }
}

function isRecordableUrl(url) {
  return Boolean(normaliseHistoryUrl(url));
}

function emptyHistory() {
  return {
    schema_version: HISTORY_SCHEMA_VERSION,
    entries: [],
    recently_closed: [],
  };
}

function clampLimit(value, fallback = DEFAULT_SEARCH_LIMIT) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.trunc(number)));
}

function parseSince(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d+$/u.test(raw)) {
    const n = Number(raw);
    return n > 1e12 ? n : n * 1000;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function pruneEntries(entries, retentionDays = DEFAULT_RETENTION_DAYS) {
  const cutoff = Date.now() - Math.max(1, Number(retentionDays) || DEFAULT_RETENTION_DAYS) * 86_400_000;
  return (Array.isArray(entries) ? entries : [])
    .filter((entry) => {
      if (!entry || typeof entry !== "object") return false;
      const visited = Date.parse(String(entry.visited_at || ""));
      if (!Number.isFinite(visited)) return false;
      if (visited < cutoff) return false;
      return Boolean(normaliseHistoryUrl(entry.url));
    })
    .sort((a, b) => Date.parse(b.visited_at) - Date.parse(a.visited_at))
    .slice(0, MAX_HISTORY_ENTRIES)
    .map((entry) => ({
      id: String(entry.id || createHistoryId()).slice(0, 40),
      url: normaliseHistoryUrl(entry.url),
      title: normaliseTitle(entry.title),
      visited_at: String(entry.visited_at).slice(0, 40),
      transition: ["typed", "link", "reload", "restored"].includes(String(entry.transition || ""))
        ? String(entry.transition)
        : "link",
    }));
}

function pruneRecentlyClosed(items) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => item && typeof item === "object" && normaliseHistoryUrl(item.url))
    .slice(0, MAX_RECENTLY_CLOSED)
    .map((item) => ({
      id: String(item.id || createHistoryId()).slice(0, 40),
      url: normaliseHistoryUrl(item.url),
      title: normaliseTitle(item.title),
      closed_at: String(item.closed_at || new Date().toISOString()).slice(0, 40),
      tab_id: String(item.tab_id || "").slice(0, 40),
    }));
}

function normaliseHistory(value, retentionDays = DEFAULT_RETENTION_DAYS) {
  if (!value || typeof value !== "object" || Number(value.schema_version) !== HISTORY_SCHEMA_VERSION) {
    return emptyHistory();
  }
  return {
    schema_version: HISTORY_SCHEMA_VERSION,
    entries: pruneEntries(value.entries, retentionDays),
    recently_closed: pruneRecentlyClosed(value.recently_closed),
  };
}

function readHistory(filePath, retentionDays = DEFAULT_RETENTION_DAYS) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return normaliseHistory(parsed, retentionDays);
  } catch (_error) {
    return emptyHistory();
  }
}

function writeHistory(filePath, history, retentionDays = DEFAULT_RETENTION_DAYS) {
  const payload = normaliseHistory(history, retentionDays);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tempPath, filePath);
  return payload;
}

function recordVisit(history, { url, title = "", transition = "link", visited_at = "" } = {}, retentionDays = DEFAULT_RETENTION_DAYS) {
  const href = normaliseHistoryUrl(url);
  if (!href) return normaliseHistory(history, retentionDays);
  const nowIso = visited_at && Date.parse(visited_at) ? String(visited_at).slice(0, 40) : new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const base = normaliseHistory(history, retentionDays);
  const nextTransition = ["typed", "link", "reload", "restored"].includes(String(transition || ""))
    ? String(transition)
    : "link";
  const nextTitle = normaliseTitle(title);
  const head = base.entries[0];
  if (
    head &&
    head.url === href &&
    Number.isFinite(Date.parse(head.visited_at)) &&
    nowMs - Date.parse(head.visited_at) <= DEDUPE_WINDOW_MS
  ) {
    base.entries[0] = {
      ...head,
      title: nextTitle || head.title,
      visited_at: nowIso,
      transition: nextTransition,
    };
    return normaliseHistory(base, retentionDays);
  }
  base.entries.unshift({
    id: createHistoryId(),
    url: href,
    title: nextTitle,
    visited_at: nowIso,
    transition: nextTransition,
  });
  return normaliseHistory(base, retentionDays);
}

function searchHistory(
  history,
  { query = "", since = null, limit = DEFAULT_SEARCH_LIMIT } = {},
  retentionDays = DEFAULT_RETENTION_DAYS
) {
  const base = normaliseHistory(history, retentionDays);
  const q = String(query || "").trim().toLowerCase();
  const sinceMs = parseSince(since);
  const max = clampLimit(limit);
  const entries = base.entries.filter((entry) => {
    const visited = Date.parse(entry.visited_at);
    if (sinceMs != null && Number.isFinite(visited) && visited < sinceMs) return false;
    if (!q) return true;
    return (
      entry.url.toLowerCase().includes(q) ||
      entry.title.toLowerCase().includes(q) ||
      (() => {
        try {
          return new URL(entry.url).hostname.toLowerCase().includes(q);
        } catch (_error) {
          return false;
        }
      })()
    );
  });
  return {
    entries: entries.slice(0, max),
    total: entries.length,
    recently_closed: base.recently_closed.slice(0, MAX_RECENTLY_CLOSED),
  };
}

function deleteHistoryEntry(history, entryId, retentionDays = DEFAULT_RETENTION_DAYS) {
  const id = String(entryId || "").trim();
  const base = normaliseHistory(history, retentionDays);
  if (!id) return base;
  base.entries = base.entries.filter((entry) => entry.id !== id);
  return normaliseHistory(base, retentionDays);
}

function deleteHistoryByHost(history, host, retentionDays = DEFAULT_RETENTION_DAYS) {
  const wanted = String(host || "")
    .trim()
    .toLowerCase()
    .replace(/^www\./u, "");
  const base = normaliseHistory(history, retentionDays);
  if (!wanted) return base;
  base.entries = base.entries.filter((entry) => {
    try {
      const hostname = new URL(entry.url).hostname.toLowerCase().replace(/^www\./u, "");
      return hostname !== wanted && !hostname.endsWith(`.${wanted}`);
    } catch (_error) {
      return true;
    }
  });
  return normaliseHistory(base, retentionDays);
}

function clearHistory(history, { keepRecentlyClosed = true } = {}, retentionDays = DEFAULT_RETENTION_DAYS) {
  const base = normaliseHistory(history, retentionDays);
  return {
    schema_version: HISTORY_SCHEMA_VERSION,
    entries: [],
    recently_closed: keepRecentlyClosed ? base.recently_closed : [],
  };
}

function pushRecentlyClosed(history, { url, title = "", tab_id = "" } = {}, retentionDays = DEFAULT_RETENTION_DAYS) {
  const href = normaliseHistoryUrl(url);
  if (!href) return normaliseHistory(history, retentionDays);
  const base = normaliseHistory(history, retentionDays);
  base.recently_closed = pruneRecentlyClosed([
    {
      id: createHistoryId(),
      url: href,
      title: normaliseTitle(title),
      closed_at: new Date().toISOString(),
      tab_id: String(tab_id || "").slice(0, 40),
    },
    ...base.recently_closed,
  ]);
  return normaliseHistory(base, retentionDays);
}

function removeRecentlyClosed(history, closedId, retentionDays = DEFAULT_RETENTION_DAYS) {
  const id = String(closedId || "").trim();
  const base = normaliseHistory(history, retentionDays);
  if (!id) return { history: base, item: null };
  const item = base.recently_closed.find((entry) => entry.id === id) || null;
  base.recently_closed = base.recently_closed.filter((entry) => entry.id !== id);
  return { history: normaliseHistory(base, retentionDays), item };
}

module.exports = {
  DEFAULT_RETENTION_DAYS,
  DEFAULT_SEARCH_LIMIT,
  DEDUPE_WINDOW_MS,
  HISTORY_SCHEMA_VERSION,
  MAX_HISTORY_ENTRIES,
  MAX_RECENTLY_CLOSED,
  MAX_SEARCH_LIMIT,
  clearHistory,
  createHistoryId,
  deleteHistoryByHost,
  deleteHistoryEntry,
  emptyHistory,
  isRecordableUrl,
  normaliseHistory,
  normaliseHistoryUrl,
  normaliseTitle,
  pruneEntries,
  pushRecentlyClosed,
  readHistory,
  recordVisit,
  removeRecentlyClosed,
  searchHistory,
  writeHistory,
};
