"use strict";

const { contextBridge, ipcRenderer } = require("electron");

function safeObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

contextBridge.exposeInMainWorld("WorkbenchExtensionCompatibility", {
  v1: Object.freeze({
    ready: (payload = {}) =>
      ipcRenderer.invoke(
        "workbench:extension-compatibility:ready",
        safeObject(payload)
      ),
    sendWorkerMessage: (payload = {}) =>
      ipcRenderer.invoke(
        "workbench:extension-compatibility:workerMessage",
        safeObject(payload)
      ),
    executeAction: (payload = {}) =>
      ipcRenderer.invoke(
        "workbench:extension-compatibility:executeAction",
        safeObject(payload)
      ),
    onHostMessage: (callback) => {
      if (typeof callback !== "function") return () => {};
      const handler = (_event, payload) => {
        callback(safeObject(payload));
      };
      ipcRenderer.on("workbench:extension-compatibility:hostMessage", handler);
      return () => {
        ipcRenderer.removeListener(
          "workbench:extension-compatibility:hostMessage",
          handler
        );
      };
    },
  }),
});
