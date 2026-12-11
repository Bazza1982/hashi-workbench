"use strict";

const { contextBridge, ipcRenderer, webUtils } = require("electron");

const OPEN_CHAT_RESOURCE_CHANNEL = "workbench:open-chat-resource";
const SELECT_CHAT_PATHS_CHANNEL = "workbench:select-chat-paths";
const DROP_CHAT_PATHS_CHANNEL = "workbench:drop-chat-paths";
const RESOLVE_CHAT_PATHS_CHANNEL = "workbench:resolve-chat-paths";
const RELEASE_CHAT_PATHS_CHANNEL = "workbench:release-chat-paths";
const SAVE_TEXT_FILE_CHANNEL = "workbench:save-text-file";

function readSystemLanguages() {
  const prefix = "--hashi-workbench-system-languages=";
  const argument = process.argv.find((value) => value.startsWith(prefix));
  if (!argument) return [];
  try {
    const languages = JSON.parse(decodeURIComponent(argument.slice(prefix.length)));
    return Array.isArray(languages)
      ? languages.filter((value) => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

contextBridge.exposeInMainWorld("hashiWorkbench", Object.freeze({
  systemLanguages: Object.freeze(readSystemLanguages()),
  selectSharedFiles(options) {
    return ipcRenderer.invoke("workbench:fileshare-select", options);
  },
  referenceDroppedSharedFiles(files) {
    if (!Array.isArray(files) || !files.length || files.length > 64) return Promise.resolve({ok:false});
    try {
      const paths = files.map(file => webUtils.getPathForFile(file));
      if (paths.some(value=>!value)) return Promise.resolve({ok:false});
      return ipcRenderer.invoke("workbench:fileshare-drop", paths);
    } catch { return Promise.resolve({ok:false}); }
  },
  openSharedFileLocation(id) {
    return ipcRenderer.invoke("workbench:fileshare-reveal", id);
  },
  openChatResource(payload) {
    return ipcRenderer.invoke(OPEN_CHAT_RESOURCE_CHANNEL, payload);
  },
  selectChatPaths(options) {
    return ipcRenderer.invoke(SELECT_CHAT_PATHS_CHANNEL, options);
  },
  attachDroppedFiles(files) {
    // Only native File objects carry a disk path. Do not expose an API that
    // lets renderer text claim an arbitrary filesystem path was dropped.
    if (!Array.isArray(files) || !files.length || files.length > 16) {
      return Promise.resolve({ ok: false, error_code: "attachment_count_exceeded" });
    }
    try {
      const paths = files.map((file) => webUtils.getPathForFile(file));
      if (paths.some((value) => !value)) {
        return Promise.resolve({ ok: false, error_code: "attachment_native_path_missing" });
      }
      return ipcRenderer.invoke(DROP_CHAT_PATHS_CHANNEL, paths);
    } catch {
      return Promise.resolve({ ok: false, error_code: "attachment_native_path_missing" });
    }
  },
  resolveChatPaths(attachmentIds) {
    return ipcRenderer.invoke(RESOLVE_CHAT_PATHS_CHANNEL, attachmentIds);
  },
  releaseChatPaths(attachmentIds) {
    return ipcRenderer.invoke(RELEASE_CHAT_PATHS_CHANNEL, attachmentIds);
  },
  saveTextFile(payload) {
    return ipcRenderer.invoke(SAVE_TEXT_FILE_CHANNEL, payload);
  },
}));

contextBridge.exposeInMainWorld("hashiMediaLifecycle", Object.freeze({
  getState: () => desktopInvoke("workbench:media-policy"),
  resume: () => desktopInvoke("workbench:media-resume"),
  quiesced: () => desktopInvoke("workbench:media-quiesced"),
  onState: callback => {
    if (typeof callback !== "function") throw new TypeError("callback required");
    const listener = (_event, value) => callback(value);
    ipcRenderer.on("workbench:media-policy-changed", listener);
    return () => ipcRenderer.removeListener("workbench:media-policy-changed", listener);
  },
}));

// Presence receives only typed local actions; credentials remain in the main process.
contextBridge.exposeInMainWorld("hashiPresence", Object.freeze({
  publish: value => desktopInvoke("workbench:presence-state", value),
  caption: value => desktopInvoke("workbench:presence-caption", value),
  complete: value => desktopInvoke("workbench:presence-complete", value),
  onIntent: callback => {
    if (typeof callback !== "function") throw new TypeError("callback required");
    const listener = (_event, value) => callback(value);
    ipcRenderer.on("workbench:presence-intent", listener);
    return () => ipcRenderer.removeListener("workbench:presence-intent", listener);
  },
}));
// Narrow desktop capabilities. Never expose raw IPC or a filesystem/process API.
async function desktopInvoke(channel, payload) {
  const result = await ipcRenderer.invoke(channel, payload);
  if (result?.ok === false) throw new Error(result.error_code || "desktop_operation_failed");
  return result;
}
contextBridge.exposeInMainWorld("hashiDesktop", Object.freeze({
  getState: () => desktopInvoke("workbench:desktop-state"),
  // The main process owns the browser window, the PIN lock and Agent takeover.
  // Settings subscribes so a person watching the page sees those changes.
  onState: callback => {
    if (typeof callback !== "function") throw new TypeError("callback required");
    const listener = (_event, value) => callback(value);
    ipcRenderer.on("workbench:desktop-state-changed", listener);
    return () => ipcRenderer.removeListener("workbench:desktop-state-changed", listener);
  },
  setContext: value => desktopInvoke("workbench:desktop-context", value),
  openBrowser: () => desktopInvoke("workbench:desktop-browser"),
  setPreferences: value => desktopInvoke("workbench:desktop-preferences", value),
  action: name => desktopInvoke("workbench:desktop-action", name),
}));
