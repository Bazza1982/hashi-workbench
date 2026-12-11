"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { grantLocalServiceReadAccess } = require("./chat_attachments.cjs");

function trustedFileShareSender(event, window) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents) return false;
  try {
    const url = new URL(event.senderFrame.url);
    return ["127.0.0.1","localhost","[::1]"].includes(url.hostname) && url.protocol === "http:";
  } catch { return false; }
}
async function prepareSharedPaths(paths, {grant = grantLocalServiceReadAccess} = {}) {
  if (!Array.isArray(paths) || !paths.length) throw new Error("invalid selection");
  const pathsOut = [], rejected = [];
  for (const raw of paths) {
    try {
      if (typeof raw !== "string" || !path.isAbsolute(raw) || raw.length > 4096) throw new Error("invalid path");
      const stat = fs.lstatSync(raw);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("regular file required");
      const canonical = fs.realpathSync(raw);
      const permission = await grant(canonical, false);
      if (!permission?.ok) {
        const error = new Error("LocalService read permission could not be granted.");
        error.code = "fileshare_permission_failed";
        throw error;
      }
      if (!pathsOut.includes(canonical)) pathsOut.push(canonical);
    } catch (error) {
      rejected.push({
        path: typeof raw === "string" ? raw.slice(0, 4096) : "",
        error_code: error.code === "fileshare_permission_failed" ? error.code : "fileshare_selection_failed",
      });
    }
  }
  if (!pathsOut.length) {
    const error = new Error("no readable selection");
    error.code = rejected[0]?.error_code || "fileshare_selection_failed";
    throw error;
  }
  return {paths: pathsOut, rejected};
}
function installFileShareHandlers({ ipcMain, dialog, electronShell, getWindow }) {
  const handle = (name, action) => ipcMain.handle(name, async (event, payload) => {
    const window = getWindow();
    if (!trustedFileShareSender(event,window)) return {ok:false,error_code:"fileshare_sender_untrusted"};
    try { return await action(event,payload,window); }
    catch (error) { return {ok:false,error_code:error.code === "fileshare_permission_failed"
      ? error.code : "fileshare_selection_failed"}; }
  });
  handle("workbench:fileshare-select", async (event, options, window) => {
    const picked = await dialog.showOpenDialog(window,{
      title: typeof options?.title === "string" ? options.title.slice(0,120) : "File Share",
      properties:["openFile","multiSelections","dontAddToRecent"],
    });
    if (picked.canceled) return {ok:true,cancelled:true,paths:[]};
    return {ok:true,...await prepareSharedPaths(picked.filePaths)};
  });
  handle("workbench:fileshare-drop", async (event, paths) => ({ok:true,...await prepareSharedPaths(paths)}));
  handle("workbench:fileshare-reveal", async (event,id) => {
    if (typeof id !== "string" || id.length !== 36) throw new Error("invalid file id");
    const url = new URL("/api/fileshare/files/" + encodeURIComponent(id) + "/host-path", event.senderFrame.url);
    const response = await fetch(url,{redirect:"error",signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw new Error("unavailable");
    const data = await response.json();
    if (!data.ok || !path.isAbsolute(data.path)) throw new Error("invalid path");
    electronShell.showItemInFolder(data.path);
    return {ok:true};
  });
}
module.exports = { installFileShareHandlers, trustedFileShareSender, prepareSharedPaths };
