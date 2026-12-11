"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { normalizeBrowserUrl } = require("./embedded_browser_actions");

const SESSION_SCHEMA_VERSION = 1;
const MAX_TABS = 20;
const MAX_TITLE_CHARS = 160;
const DEFAULT_HOME_URL = "https://www.google.com/";

function createTabId() {
  return `tab_${crypto.randomBytes(8).toString("hex")}`;
}

function normaliseTitle(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TITLE_CHARS);
}

function normaliseUrl(value, fallback = DEFAULT_HOME_URL) {
  try {
    return normalizeBrowserUrl(value) || fallback;
  } catch (_error) {
    return fallback;
  }
}

function emptySession(homeUrl = DEFAULT_HOME_URL) {
  const tabId = createTabId();
  return {
    schema_version: SESSION_SCHEMA_VERSION,
    active_tab_id: tabId,
    tabs: [
      {
        tab_id: tabId,
        url: normaliseUrl(homeUrl),
        title: "",
        pinned: false,
        last_active_at: new Date().toISOString(),
      },
    ],
  };
}

function clampTabs(tabs) {
  const list = Array.isArray(tabs) ? tabs.slice(0, MAX_TABS) : [];
  return list
    .map((raw) => {
      if (!raw || typeof raw !== "object") return null;
      const tabId = String(raw.tab_id || "").trim();
      if (!/^tab_[a-f0-9]{8,32}$/iu.test(tabId)) return null;
      return {
        tab_id: tabId,
        url: normaliseUrl(raw.url),
        title: normaliseTitle(raw.title),
        pinned: raw.pinned === true,
        last_active_at: String(raw.last_active_at || new Date().toISOString()).slice(0, 40),
      };
    })
    .filter(Boolean);
}

function normaliseSession(value, homeUrl = DEFAULT_HOME_URL) {
  if (!value || typeof value !== "object" || Number(value.schema_version) !== SESSION_SCHEMA_VERSION) {
    return emptySession(homeUrl);
  }
  const tabs = clampTabs(value.tabs);
  if (!tabs.length) return emptySession(homeUrl);
  let active = String(value.active_tab_id || "").trim();
  if (!tabs.some((tab) => tab.tab_id === active)) {
    active = tabs[0].tab_id;
  }
  return {
    schema_version: SESSION_SCHEMA_VERSION,
    active_tab_id: active,
    tabs,
  };
}

function readTabSession(filePath, homeUrl = DEFAULT_HOME_URL) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return normaliseSession(parsed, homeUrl);
  } catch (_error) {
    return emptySession(homeUrl);
  }
}

function writeTabSession(filePath, session, homeUrl = DEFAULT_HOME_URL) {
  const payload = normaliseSession(session, homeUrl);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tempPath, filePath);
  return payload;
}

function publicTabs(session, liveById = new Map()) {
  const normalized = normaliseSession(session);
  const fromSession = normalized.tabs.map((tab) => {
    const live = liveById.get(tab.tab_id);
    return {
      tab_id: tab.tab_id,
      url: live && live.url ? live.url : tab.url,
      title: live && live.title ? live.title : tab.title,
      pinned: tab.pinned === true,
      loading: !!(live && live.loading),
      active: tab.tab_id === normalized.active_tab_id,
      can_go_back: !!(live && live.can_go_back),
      can_go_forward: !!(live && live.can_go_forward),
      private: !!(live && live.private),
    };
  });
  // Include live-only private tabs that are intentionally not persisted.
  for (const [tabId, live] of liveById.entries()) {
    if (fromSession.some((tab) => tab.tab_id === tabId)) continue;
    fromSession.push({
      tab_id: tabId,
      url: live && live.url ? live.url : "",
      title: live && live.title ? live.title : "",
      pinned: false,
      loading: !!(live && live.loading),
      active: tabId === normalized.active_tab_id,
      can_go_back: !!(live && live.can_go_back),
      can_go_forward: !!(live && live.can_go_forward),
      private: !!(live && live.private),
    });
  }
  return fromSession;
}

module.exports = {
  DEFAULT_HOME_URL,
  MAX_TABS,
  MAX_TITLE_CHARS,
  SESSION_SCHEMA_VERSION,
  clampTabs,
  createTabId,
  emptySession,
  normaliseSession,
  normaliseTitle,
  normaliseUrl,
  publicTabs,
  readTabSession,
  writeTabSession,
};
