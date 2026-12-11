"use strict";

const fsDefault = require("fs");

let policyDefaultPromise;

function loadDefaultPolicy() {
  if (!policyDefaultPromise) {
    policyDefaultPromise = import("./chat_resource_policy.mjs").then((module) => module.default);
  }
  return policyDefaultPromise;
}

function resourceErrorCode(error) {
  if (error?.code === "ENOENT") return "resource_not_found";
  if (["EACCES", "EPERM"].includes(error?.code)) return "resource_access_denied";
  return "resource_open_failed";
}

async function openChatResource(payload, options = {}) {
  const fsModule = options.fs || fsDefault;
  const electronShell = options.electronShell;
  const policy = options.policy || await loadDefaultPolicy();
  if (!electronShell?.openPath) throw new TypeError("electron shell dependency missing");

  const resource = policy.normalizeResourceRef(payload);
  if (!policy.isLocalResource(resource)) {
    return { ok: false, error_code: "resource_target_invalid" };
  }
  try {
    const stat = await fsModule.promises.stat(resource.target);
    if (!stat.isFile() && !stat.isDirectory()) {
      return { ok: false, error_code: "resource_type_unsupported" };
    }
    const detail = await electronShell.openPath(resource.target);
    if (detail) return { ok: false, error_code: "resource_open_failed" };
    return { ok: true, kind: stat.isDirectory() ? "folder" : "file" };
  } catch (error) {
    return {
      ok: false,
      error_code: resourceErrorCode(error),
      exception_type: error?.constructor?.name || "Error",
    };
  }
}

module.exports = { openChatResource, resourceErrorCode };
