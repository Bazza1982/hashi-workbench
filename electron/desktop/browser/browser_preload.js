"use strict";

const { contextBridge, ipcRenderer } = require("electron");

function pinPayload(pin) {
  return { pin: String(pin == null ? "" : pin).trim().slice(0, 8) };
}

contextBridge.exposeInMainWorld("WorkbenchBrowser", {
  v1: Object.freeze({
    getState: () => ipcRenderer.invoke("workbench:browser:getState"),
    setupPin: (pin) => ipcRenderer.invoke("workbench:browser:setupPin", pinPayload(pin)),
    unlock: (pin) => ipcRenderer.invoke("workbench:browser:unlock", pinPayload(pin)),
    lock: () => ipcRenderer.invoke("workbench:browser:lock"),
    navigate: (url) =>
      ipcRenderer.invoke("workbench:browser:navigate", {
        url: String(url == null ? "" : url).trim().slice(0, 4096),
      }),
    back: () => ipcRenderer.invoke("workbench:browser:back"),
    forward: () => ipcRenderer.invoke("workbench:browser:forward"),
    reload: () => ipcRenderer.invoke("workbench:browser:reload"),
    newTab: (url = "", options = {}) =>
      ipcRenderer.invoke("workbench:browser:newTab", {
        url: String(url == null ? "" : url).trim().slice(0, 4096),
        private: options && options.private === true,
      }),
    moveTab: (tabId = "", toIndex = 0) =>
      ipcRenderer.invoke("workbench:browser:moveTab", {
        tab_id: String(tabId == null ? "" : tabId).trim().slice(0, 40),
        to_index: Number.isFinite(Number(toIndex)) ? Math.trunc(Number(toIndex)) : 0,
      }),
    reopenClosedTab: () => ipcRenderer.invoke("workbench:browser:reopenClosedTab"),
    closeTab: (tabId = "") =>
      ipcRenderer.invoke("workbench:browser:closeTab", {
        tab_id: String(tabId == null ? "" : tabId).trim().slice(0, 40),
      }),
    switchTab: (tabId = "") =>
      ipcRenderer.invoke("workbench:browser:switchTab", {
        tab_id: String(tabId == null ? "" : tabId).trim().slice(0, 40),
      }),
    setZoom: (action = "reset") =>
      ipcRenderer.invoke("workbench:browser:setZoom", {
        action: ["in", "out"].includes(String(action)) ? String(action) : "reset",
      }),
    setPanel: (panel = "") =>
      ipcRenderer.invoke("workbench:browser:setPanel", {
        panel: String(panel == null ? "" : panel).trim().slice(0, 40),
      }),
    setChromeOverlay: (open = false) =>
      ipcRenderer.invoke("workbench:browser:setChromeOverlay", {
        open: open === true,
      }),
    historyQuery: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:historyQuery", {
        query: String(payload && payload.query != null ? payload.query : "").trim().slice(0, 500),
        since: payload && payload.since != null ? String(payload.since).slice(0, 40) : "",
        limit: Number(payload && payload.limit) || 50,
      }),
    historyDelete: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:historyDelete", {
        id: String(payload && payload.id != null ? payload.id : "").trim().slice(0, 40),
        host: String(payload && payload.host != null ? payload.host : "").trim().slice(0, 253),
        query: String(payload && payload.query != null ? payload.query : "").trim().slice(0, 500),
        limit: Number(payload && payload.limit) || 50,
      }),
    historyClear: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:historyClear", {
        query: String(payload && payload.query != null ? payload.query : "").trim().slice(0, 500),
        limit: Number(payload && payload.limit) || 50,
      }),
    historyRestoreClosed: (id = "") =>
      ipcRenderer.invoke("workbench:browser:historyRestoreClosed", {
        id: String(id == null ? "" : id).trim().slice(0, 40),
      }),
    bookmarkQuery: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:bookmarkQuery", {
        query: String(payload && payload.query != null ? payload.query : "").trim().slice(0, 500),
        parent_id: String(payload && payload.parent_id != null ? payload.parent_id : "")
          .trim()
          .slice(0, 40),
        limit: Number(payload && payload.limit) || 100,
      }),
    bookmarkAdd: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:bookmarkAdd", {
        url: String(payload && payload.url != null ? payload.url : "").trim().slice(0, 4096),
        title: String(payload && payload.title != null ? payload.title : "").trim().slice(0, 160),
        parent_id: String(payload && payload.parent_id != null ? payload.parent_id : "")
          .trim()
          .slice(0, 40),
        query: String(payload && payload.query != null ? payload.query : "").trim().slice(0, 500),
        limit: Number(payload && payload.limit) || 100,
      }),
    bookmarkUpdate: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:bookmarkUpdate", {
        id: String(payload && payload.id != null ? payload.id : "").trim().slice(0, 40),
        title: String(payload && payload.title != null ? payload.title : "").trim().slice(0, 160),
        parent_id: String(payload && payload.parent_id != null ? payload.parent_id : "")
          .trim()
          .slice(0, 40),
        view_parent_id: String(
          payload && payload.view_parent_id != null ? payload.view_parent_id : ""
        )
          .trim()
          .slice(0, 40),
        query: String(payload && payload.query != null ? payload.query : "").trim().slice(0, 500),
        limit: Number(payload && payload.limit) || 100,
      }),
    bookmarkFolderAdd: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:bookmarkFolderAdd", {
        title: String(payload && payload.title != null ? payload.title : "").trim().slice(0, 160),
        parent_id: String(payload && payload.parent_id != null ? payload.parent_id : "")
          .trim()
          .slice(0, 40),
        view_parent_id: String(
          payload && payload.view_parent_id != null ? payload.view_parent_id : ""
        )
          .trim()
          .slice(0, 40),
        query: String(payload && payload.query != null ? payload.query : "").trim().slice(0, 500),
        limit: Number(payload && payload.limit) || 100,
      }),
    bookmarkRemove: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:bookmarkRemove", {
        id: String(payload && payload.id != null ? payload.id : "").trim().slice(0, 40),
        url: String(payload && payload.url != null ? payload.url : "").trim().slice(0, 4096),
        parent_id: String(payload && payload.parent_id != null ? payload.parent_id : "")
          .trim()
          .slice(0, 40),
        query: String(payload && payload.query != null ? payload.query : "").trim().slice(0, 500),
        limit: Number(payload && payload.limit) || 100,
      }),
    bookmarkSetBar: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:bookmarkSetBar", {
        id: String(payload && payload.id != null ? payload.id : "").trim().slice(0, 40),
        pinned: payload && payload.pinned === true,
        parent_id: String(payload && payload.parent_id != null ? payload.parent_id : "")
          .trim()
          .slice(0, 40),
        query: String(payload && payload.query != null ? payload.query : "").trim().slice(0, 500),
        limit: Number(payload && payload.limit) || 100,
      }),
    bookmarkToggleBar: (visible) =>
      ipcRenderer.invoke("workbench:browser:bookmarkToggleBar", {
        visible: visible === true ? true : visible === false ? false : undefined,
      }),
    bookmarkStar: () => ipcRenderer.invoke("workbench:browser:bookmarkStar"),
    bookmarkExport: () => ipcRenderer.invoke("workbench:browser:bookmarkExport"),
    bookmarkImport: (html = "") =>
      ipcRenderer.invoke("workbench:browser:bookmarkImport", {
        html: String(html == null ? "" : html).slice(0, 2_000_000),
      }),
    omniboxSuggest: (query = "") =>
      ipcRenderer.invoke("workbench:browser:omniboxSuggest", {
        query: String(query == null ? "" : query).trim().slice(0, 500),
        limit: 8,
      }),
    find: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:find", {
        text: String(payload && payload.text != null ? payload.text : "").slice(0, 500),
        forward: payload && payload.forward !== false,
        findNext: payload && payload.findNext === true,
      }),
    findStop: () => ipcRenderer.invoke("workbench:browser:findStop"),
    downloadsQuery: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:downloadsQuery", {
        limit: Number(payload && payload.limit) || 50,
        active_only: payload && payload.active_only === true,
      }),
    downloadCancel: (id = "") =>
      ipcRenderer.invoke("workbench:browser:downloadCancel", {
        id: String(id == null ? "" : id).trim().slice(0, 40),
      }),
    downloadOpen: (id = "") =>
      ipcRenderer.invoke("workbench:browser:downloadOpen", {
        id: String(id == null ? "" : id).trim().slice(0, 40),
      }),
    downloadShow: (id = "") =>
      ipcRenderer.invoke("workbench:browser:downloadShow", {
        id: String(id == null ? "" : id).trim().slice(0, 40),
      }),
    downloadClearCompleted: () => ipcRenderer.invoke("workbench:browser:downloadClearCompleted"),
    permissionsQuery: () => ipcRenderer.invoke("workbench:browser:permissionsQuery"),
    permissionSet: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:permissionSet", {
        origin: String(payload && payload.origin != null ? payload.origin : "").trim().slice(0, 300),
        permission: String(payload && payload.permission != null ? payload.permission : "")
          .trim()
          .slice(0, 64),
        decision: String(payload && payload.decision != null ? payload.decision : "")
          .trim()
          .slice(0, 16),
      }),
    permissionClear: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:permissionClear", {
        origin: String(payload && payload.origin != null ? payload.origin : "").trim().slice(0, 300),
        all: payload && payload.all === true,
      }),
    vaultList: () => ipcRenderer.invoke("workbench:browser:vaultList"),
    vaultSave: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:vaultSave", {
        origin: String(payload && payload.origin != null ? payload.origin : "").trim().slice(0, 300),
        username: String(payload && payload.username != null ? payload.username : "").trim().slice(0, 160),
        password: String(payload && payload.password != null ? payload.password : "").slice(0, 512),
        label: String(payload && payload.label != null ? payload.label : "").trim().slice(0, 160),
        id: String(payload && payload.id != null ? payload.id : "").trim().slice(0, 40),
      }),
    vaultRemove: (id = "") =>
      ipcRenderer.invoke("workbench:browser:vaultRemove", {
        id: String(id == null ? "" : id).trim().slice(0, 40),
      }),
    vaultFill: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:vaultFill", {
        id: String(payload && payload.id != null ? payload.id : "").trim().slice(0, 40),
        origin: String(payload && payload.origin != null ? payload.origin : "").trim().slice(0, 300),
      }),
    vaultGenerate: (length = 20) =>
      ipcRenderer.invoke("workbench:browser:vaultGenerate", { length: Number(length) || 20 }),
    vaultExport: () => ipcRenderer.invoke("workbench:browser:vaultExport"),
    vaultApproveFill: (id = "") =>
      ipcRenderer.invoke("workbench:browser:vaultApproveFill", {
        id: String(id == null ? "" : id).trim().slice(0, 40),
      }),
    vaultDenyFill: (id = "") =>
      ipcRenderer.invoke("workbench:browser:vaultDenyFill", {
        id: String(id == null ? "" : id).trim().slice(0, 40),
      }),
    takeover: () => ipcRenderer.invoke("workbench:browser:takeover"),
    handoffAgents: () => ipcRenderer.invoke("workbench:browser:handoffAgents"),
    handoffStart: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:handoffStart", {
        agent_name: String(payload && payload.agent_name != null ? payload.agent_name : "")
          .trim()
          .slice(0, 120),
        task: String(payload && payload.task != null ? payload.task : "")
          .trim()
          .slice(0, 4_000),
        permission: ["read", "fill", "operate"].includes(
          String(payload && payload.permission || "")
        )
          ? String(payload.permission)
          : "read",
        confirm_high_impact: payload && payload.confirm_high_impact !== false,
      }),
    handoffControl: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:handoffControl", {
        id: String(payload && (payload.id || payload.handoff_id) || "").trim().slice(0, 80),
        tab_id: String(payload && payload.tab_id || "").trim().slice(0, 40),
        action: ["pause", "resume", "stop", "takeover"].includes(
          String(payload && payload.action || "")
        )
          ? String(payload.action)
          : "",
      }),
    handoffApproval: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:handoffApproval", {
        id: String(payload && (payload.id || payload.approval_id) || "")
          .trim()
          .slice(0, 80),
        decision: ["approve", "deny"].includes(
          String(payload && payload.decision || "")
        )
          ? String(payload.decision)
          : "",
      }),
    sourceQuery: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:sourceQuery", {
        query: String(payload && payload.query != null ? payload.query : "").trim().slice(0, 240),
        limit: Math.max(1, Math.min(100, Number(payload && payload.limit) || 50)),
      }),
    sourceSave: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:sourceSave", {
        id: String(payload && payload.id || "").trim().slice(0, 120),
        name: String(payload && payload.name || "").trim().slice(0, 120),
        alias: String(payload && payload.alias || "").trim().slice(0, 48),
        instructions: String(payload && payload.instructions || "").trim().slice(0, 2_000),
        freshness_minutes: Math.max(
          1,
          Math.min(10_080, Number(payload && payload.freshness_minutes) || 60)
        ),
        permissions: {
          read: true,
          refresh: payload && payload.permissions
            ? payload.permissions.refresh !== false
            : true,
          same_origin_navigation: payload && payload.permissions
            ? payload.permissions.same_origin_navigation !== false
            : true,
          download: payload && payload.permissions
            ? payload.permissions.download === true
            : false,
        },
        allowed_agents: Array.isArray(payload && payload.allowed_agents)
          ? payload.allowed_agents
            .map((item) => String(item || "").trim().slice(0, 120))
            .filter(Boolean)
            .slice(0, 20)
          : [],
      }),
    sourceRemove: (id = "") =>
      ipcRenderer.invoke("workbench:browser:sourceRemove", {
        id: String(id == null ? "" : id).trim().slice(0, 120),
      }),
    sourceCheck: (id = "") =>
      ipcRenderer.invoke("workbench:browser:sourceCheck", {
        id: String(id == null ? "" : id).trim().slice(0, 120),
      }),
    auditQuery: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:auditQuery", {
        limit: Number(payload && payload.limit) || 50,
        actor: String(payload && payload.actor != null ? payload.actor : "").trim().slice(0, 20),
      }),
    auditClear: () => ipcRenderer.invoke("workbench:browser:auditClear"),
    domainPolicyGet: () => ipcRenderer.invoke("workbench:browser:domainPolicyGet"),
    domainPolicySet: (payload = {}) =>
      ipcRenderer.invoke("workbench:browser:domainPolicySet", payload && typeof payload === "object" ? payload : {}),
    pageSummary: () => ipcRenderer.invoke("workbench:browser:pageSummary"),
    exportPdf: () => ipcRenderer.invoke("workbench:browser:exportPdf"),
    setAgentControl: (enabled) =>
      ipcRenderer.invoke("workbench:browser:setAgentControl", { enabled: enabled === true }),
    reset: () => ipcRenderer.invoke("workbench:browser:reset"),
    onState: (callback) => {
      if (typeof callback !== "function") return () => {};
      const handler = (_event, state) => {
        try {
          callback(state && typeof state === "object" ? state : {});
        } catch (_error) {
          /* isolate the local browser renderer */
        }
      };
      ipcRenderer.on("workbench:browser:state", handler);
      return () => ipcRenderer.removeListener("workbench:browser:state", handler);
    },
    onFocusControl: (callback) => {
      if (typeof callback !== "function") return () => {};
      const handler = (_event, payload) => {
        try {
          callback(
            payload && typeof payload === "object"
              ? String(payload.control || "").slice(0, 32)
              : ""
          );
        } catch (_error) {
          /* isolate the local browser renderer */
        }
      };
      ipcRenderer.on("workbench:browser:focusControl", handler);
      return () => ipcRenderer.removeListener("workbench:browser:focusControl", handler);
    },
  }),
});
