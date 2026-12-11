"use strict";

const fs = require("fs");
const path = require("path");

const PERMISSIONS_SCHEMA_VERSION = 1;
const KNOWN_PERMISSIONS = Object.freeze([
  "media",
  "mediaKeySystem",
  "geolocation",
  "notifications",
  "midi",
  "midiSysex",
  "pointerLock",
  "fullscreen",
  "openExternal",
  "clipboard-read",
  "clipboard-sanitized-write",
  "display-capture",
  "idle-detection",
]);

function emptyPermissions() {
  return {
    schema_version: PERMISSIONS_SCHEMA_VERSION,
    origins: {},
    recent_denials: [],
  };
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

function normalisePermissionName(value) {
  const name = String(value || "").trim();
  if (!name) return "";
  if (KNOWN_PERMISSIONS.includes(name)) return name;
  // Allow Chromium-specific names while keeping storage bounded.
  return name.slice(0, 64);
}

function normalisePermissions(value) {
  if (!value || typeof value !== "object" || Number(value.schema_version) !== PERMISSIONS_SCHEMA_VERSION) {
    return emptyPermissions();
  }
  const origins = {};
  const rawOrigins = value.origins && typeof value.origins === "object" ? value.origins : {};
  for (const [originKey, grants] of Object.entries(rawOrigins)) {
    const origin = normaliseOrigin(originKey) || String(originKey || "").slice(0, 300);
    if (!origin || !grants || typeof grants !== "object") continue;
    const next = {};
    for (const [perm, decision] of Object.entries(grants)) {
      const permission = normalisePermissionName(perm);
      if (!permission) continue;
      if (decision === "allow" || decision === "deny") next[permission] = decision;
    }
    if (Object.keys(next).length) origins[origin] = next;
  }
  const recent = (Array.isArray(value.recent_denials) ? value.recent_denials : [])
    .filter((item) => item && typeof item === "object")
    .slice(0, 50)
    .map((item) => ({
      origin: String(item.origin || "").slice(0, 300),
      permission: normalisePermissionName(item.permission),
      at: String(item.at || new Date().toISOString()).slice(0, 40),
    }))
    .filter((item) => item.origin && item.permission);
  return {
    schema_version: PERMISSIONS_SCHEMA_VERSION,
    origins,
    recent_denials: recent,
  };
}

function readPermissions(filePath) {
  try {
    return normalisePermissions(JSON.parse(fs.readFileSync(filePath, "utf8")));
  } catch (_error) {
    return emptyPermissions();
  }
}

function writePermissions(filePath, permissions) {
  const payload = normalisePermissions(permissions);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tempPath, filePath);
  return payload;
}

function isPermissionAllowed(permissions, origin, permission) {
  const base = normalisePermissions(permissions);
  const key = normaliseOrigin(origin);
  const perm = normalisePermissionName(permission);
  if (!key || !perm) return false;
  return !!(base.origins[key] && base.origins[key][perm] === "allow");
}

function setPermission(permissions, origin, permission, decision) {
  const base = normalisePermissions(permissions);
  const key = normaliseOrigin(origin);
  const perm = normalisePermissionName(permission);
  if (!key || !perm) return base;
  if (decision !== "allow" && decision !== "deny") return base;
  if (!base.origins[key]) base.origins[key] = {};
  base.origins[key][perm] = decision;
  return base;
}

function clearOriginPermissions(permissions, origin) {
  const base = normalisePermissions(permissions);
  const key = normaliseOrigin(origin);
  if (key && base.origins[key]) delete base.origins[key];
  return base;
}

function clearAllPermissions(permissions) {
  return emptyPermissions();
}

function recordDenial(permissions, origin, permission) {
  const base = normalisePermissions(permissions);
  const key = normaliseOrigin(origin) || String(origin || "").slice(0, 300);
  const perm = normalisePermissionName(permission);
  if (!key || !perm) return base;
  base.recent_denials = [
    { origin: key, permission: perm, at: new Date().toISOString() },
    ...base.recent_denials.filter(
      (item) => !(item.origin === key && item.permission === perm)
    ),
  ].slice(0, 50);
  return base;
}

function listPermissions(permissions) {
  const base = normalisePermissions(permissions);
  const origins = Object.entries(base.origins).map(([origin, grants]) => ({
    origin,
    grants: { ...grants },
  }));
  return {
    origins,
    recent_denials: base.recent_denials.slice(0, 50),
    known_permissions: [...KNOWN_PERMISSIONS],
  };
}

module.exports = {
  KNOWN_PERMISSIONS,
  PERMISSIONS_SCHEMA_VERSION,
  clearAllPermissions,
  clearOriginPermissions,
  emptyPermissions,
  isPermissionAllowed,
  listPermissions,
  normaliseOrigin,
  normalisePermissionName,
  normalisePermissions,
  readPermissions,
  recordDenial,
  setPermission,
  writePermissions,
};
