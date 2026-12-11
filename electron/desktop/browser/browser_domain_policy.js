"use strict";

const fs = require("fs");
const path = require("path");

const POLICY_SCHEMA_VERSION = 1;

function emptyPolicy() {
  return {
    schema_version: POLICY_SCHEMA_VERSION,
    // open: allow all except deny list
    // allowlist: only allow listed hosts (deny still wins)
    mode: "open",
    allow: [],
    deny: [],
  };
}

function normaliseHost(value) {
  const raw = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//u, "")
    .replace(/\/.*$/u, "")
    .replace(/^www\./u, "");
  if (!raw || raw.length > 253) return "";
  if (!/^[a-z0-9.-]+$/u.test(raw)) return "";
  return raw;
}

function normaliseHostList(list) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const host = normaliseHost(item);
    if (!host || seen.has(host)) continue;
    seen.add(host);
    out.push(host);
  }
  return out.slice(0, 500);
}

function normalisePolicy(value) {
  if (!value || typeof value !== "object" || Number(value.schema_version) !== POLICY_SCHEMA_VERSION) {
    return emptyPolicy();
  }
  const mode = String(value.mode || "open").toLowerCase() === "allowlist" ? "allowlist" : "open";
  return {
    schema_version: POLICY_SCHEMA_VERSION,
    mode,
    allow: normaliseHostList(value.allow),
    deny: normaliseHostList(value.deny),
  };
}

function readPolicy(filePath) {
  try {
    return normalisePolicy(JSON.parse(fs.readFileSync(filePath, "utf8")));
  } catch (_error) {
    return emptyPolicy();
  }
}

function writePolicy(filePath, policy) {
  const payload = normalisePolicy(policy);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tempPath, filePath);
  return payload;
}

function hostFromUrl(url) {
  try {
    return normaliseHost(new URL(String(url || "")).hostname);
  } catch (_error) {
    return normaliseHost(url);
  }
}

function hostMatches(pattern, host) {
  if (!pattern || !host) return false;
  if (pattern === host) return true;
  return host.endsWith(`.${pattern}`);
}

function isAgentNavigationAllowed(policy, url) {
  const base = normalisePolicy(policy);
  const host = hostFromUrl(url);
  if (!host) {
    return { allowed: false, reason: "invalid_host", host: "" };
  }
  if (base.deny.some((item) => hostMatches(item, host))) {
    return { allowed: false, reason: "denied", host };
  }
  if (base.mode === "allowlist") {
    if (!base.allow.length) {
      return { allowed: false, reason: "allowlist_empty", host };
    }
    if (!base.allow.some((item) => hostMatches(item, host))) {
      return { allowed: false, reason: "not_allowlisted", host };
    }
  }
  return { allowed: true, reason: "ok", host };
}

function setPolicyMode(policy, mode) {
  const base = normalisePolicy(policy);
  base.mode = String(mode || "").toLowerCase() === "allowlist" ? "allowlist" : "open";
  return base;
}

function addHost(policy, listName, host) {
  const base = normalisePolicy(policy);
  const key = listName === "allow" ? "allow" : "deny";
  const normalised = normaliseHost(host);
  if (!normalised) return base;
  if (!base[key].includes(normalised)) base[key].unshift(normalised);
  base[key] = base[key].slice(0, 500);
  return base;
}

function removeHost(policy, listName, host) {
  const base = normalisePolicy(policy);
  const key = listName === "allow" ? "allow" : "deny";
  const normalised = normaliseHost(host);
  base[key] = base[key].filter((item) => item !== normalised);
  return base;
}

module.exports = {
  POLICY_SCHEMA_VERSION,
  addHost,
  emptyPolicy,
  hostFromUrl,
  isAgentNavigationAllowed,
  normaliseHost,
  normalisePolicy,
  readPolicy,
  removeHost,
  setPolicyMode,
  writePolicy,
};
