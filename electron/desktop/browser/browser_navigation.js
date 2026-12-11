"use strict";

const { normalizeBrowserUrl } = require("./embedded_browser_actions");

const DEFAULT_SEARCH_URL = "https://www.google.com/search";

function hasExplicitScheme(value) {
  return /^[a-z][a-z0-9+.-]*:/iu.test(String(value || "").trim());
}

function isLikelyWebAddress(value) {
  const raw = String(value || "").trim();
  if (!raw || /\s/u.test(raw)) return false;
  if (hasExplicitScheme(raw)) return true;

  const host = raw.split(/[/?#]/u, 1)[0].replace(/:\d{1,5}$/u, "");
  if (!host) return false;
  if (/^localhost$/iu.test(host)) return true;
  if (/^\[[0-9a-f:]+\]$/iu.test(host)) return true;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/u.test(host)) return true;
  return host.includes(".") && !host.startsWith(".") && !host.endsWith(".");
}

function searchUrl(value, searchBaseUrl = DEFAULT_SEARCH_URL) {
  const target = new URL(searchBaseUrl);
  target.searchParams.set("q", String(value || "").trim());
  return target.href;
}

function resolveHumanBrowserInput(value, {
  homeUrl = "",
  searchBaseUrl = DEFAULT_SEARCH_URL,
} = {}) {
  const raw = String(value || "").trim();
  if (!raw) return normalizeBrowserUrl(homeUrl);
  if (isLikelyWebAddress(raw)) return normalizeBrowserUrl(raw);
  return searchUrl(raw.replace(/^\?/u, ""), searchBaseUrl);
}

function resolveNewTabUrl(value, homeUrl) {
  const raw = String(value || "").trim();
  return raw ? normalizeBrowserUrl(raw) : normalizeBrowserUrl(homeUrl);
}

module.exports = {
  DEFAULT_SEARCH_URL,
  hasExplicitScheme,
  isLikelyWebAddress,
  resolveHumanBrowserInput,
  resolveNewTabUrl,
  searchUrl,
};
