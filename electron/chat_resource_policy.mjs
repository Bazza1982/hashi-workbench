const MAX_TARGET_LENGTH = 8192;
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;
const WINDOWS_UNC_PATH = /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/;
const WSL_MOUNT_PATH = /^\/mnt\/([A-Za-z])(?:\/|$)/;

function boundedTarget(value) {
  const target = String(value == null ? "" : value)
    .replace(/\u0000/g, "")
    .trim()
    .slice(0, MAX_TARGET_LENGTH);
  return target.startsWith("<") && target.endsWith(">")
    ? target.slice(1, -1).trim()
    : target;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch (_error) {
    return value;
  }
}

function collapseSegments(parts, minimum) {
  const output = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (output.length > minimum) output.pop();
      continue;
    }
    output.push(part);
  }
  return output;
}

function normalizeWindowsPath(value) {
  const target = boundedTarget(value).replace(/\//g, "\\");
  if (/^\\\\/.test(target)) {
    const parts = collapseSegments(target.slice(2).split(/\\+/), 2);
    return parts.length >= 2 ? `\\\\${parts.join("\\")}` : "";
  }
  if (!WINDOWS_DRIVE_PATH.test(target)) return "";
  const drive = target.slice(0, 2).toUpperCase();
  const parts = collapseSegments(target.slice(2).split(/\\+/), 0);
  return `${drive}\\${parts.join("\\")}`;
}

function normalizeFileUri(value) {
  try {
    const parsed = new URL(boundedTarget(value));
    if (parsed.protocol.toLowerCase() !== "file:") return "";
    const host = safeDecode(parsed.hostname || "");
    const pathname = safeDecode(parsed.pathname || "");
    if (host && host.toLowerCase() !== "localhost") {
      return normalizeWindowsPath(`\\\\${host}${pathname}`);
    }
    if (/^\/[A-Za-z]:\//.test(pathname)) return normalizeWindowsPath(pathname.slice(1));
    return pathname;
  } catch (_error) {
    return "";
  }
}

function normalizeResourceRef(input) {
  const source = input && typeof input === "object" ? input : { target: input };
  const rawTarget = boundedTarget(source.target || source.href || source.path || "");
  if (!rawTarget) return null;

  if (/^https?:\/\//i.test(rawTarget)) {
    try {
      const url = new URL(rawTarget);
      if (!new Set(["http:", "https:"]).has(url.protocol.toLowerCase())) return null;
      return { kind: "web", target: url.href, local: false };
    } catch (_error) {
      return null;
    }
  }

  let target = "";
  if (/^file:/i.test(rawTarget)) target = normalizeFileUri(rawTarget);
  else if (WINDOWS_DRIVE_PATH.test(rawTarget) || WINDOWS_UNC_PATH.test(rawTarget)) {
    target = normalizeWindowsPath(rawTarget);
  } else {
    const wsl = rawTarget.match(WSL_MOUNT_PATH);
    if (wsl) {
      const rest = rawTarget.slice(wsl[0].length).replace(/\//g, "\\");
      target = normalizeWindowsPath(`${wsl[1].toUpperCase()}:\\${rest}`);
    } else if (rawTarget.startsWith("/")) {
      target = rawTarget;
    }
  }
  if (!target) return null;
  return {
    kind: /[\\/]$/.test(target) ? "folder" : "file",
    target: target.slice(0, MAX_TARGET_LENGTH),
    local: true,
  };
}

function isLocalResource(resource) {
  return Boolean(resource?.local === true && ["file", "folder"].includes(resource.kind));
}

const chatResourcePolicy = Object.freeze({
  MAX_TARGET_LENGTH,
  isLocalResource,
  normalizeFileUri,
  normalizeResourceRef,
  normalizeWindowsPath,
});

export {
  MAX_TARGET_LENGTH,
  isLocalResource,
  normalizeFileUri,
  normalizeResourceRef,
  normalizeWindowsPath,
};

export default chatResourcePolicy;
