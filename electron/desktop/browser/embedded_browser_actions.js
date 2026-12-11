"use strict";

const path = require("path");

const MAX_TEXT_LENGTH = 100_000;
const MAX_SESSION_STEPS = 100;
const SENSITIVE_URL_PARAMETER_PATTERN =
  /^(?:access_?token|id_?token|refresh_?token|auth_?token|session_?token|session_?id|sid|password|passwd|secret)$/iu;
const SENSITIVE_URL_FRAGMENT_PATTERN =
  /(?:^|[?&#/;])(?:access_?token|id_?token|refresh_?token|auth_?token|session_?token|session_?id|sid|password|passwd|secret)=/iu;

function assertActionAllowed(options = {}) {
  if (typeof options.assertAllowed === "function") options.assertAllowed();
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, milliseconds)));
}

function normalizeBrowserUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const candidate = /^[a-z][a-z0-9+.-]*:/iu.test(raw) ? raw : `https://${raw}`;
  const parsed = new URL(candidate);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw Object.assign(new Error("Only HTTP and HTTPS pages can open in the browser"), {
      code: "browser_url_scheme_invalid",
    });
  }
  return parsed.href;
}

function redactBrowserUrl(value) {
  try {
    const url = new URL(normalizeBrowserUrl(value));
    url.username = "";
    url.password = "";
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_URL_PARAMETER_PATTERN.test(key)) {
        url.searchParams.delete(key);
      }
    }
    if (SENSITIVE_URL_FRAGMENT_PATTERN.test(url.hash.slice(1))) {
      url.hash = "";
    }
    return url.href;
  } catch (_error) {
    return "";
  }
}

function boundedInteger(value, fallback, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.trunc(number)));
}

function stringifyOutput(value) {
  if (typeof value === "string") return value;
  if (value === undefined) return "undefined";
  try {
    return JSON.stringify(value);
  } catch (_error) {
    return String(value);
  }
}

function selectorScript(selector, body) {
  return `(() => {
    const element = document.querySelector(${JSON.stringify(String(selector || ""))});
    if (!element) throw new Error("selector_not_found");
    ${body}
  })()`;
}

async function navigateIfRequested(webContents, args, options = {}) {
  assertActionAllowed(options);
  const requested = normalizeBrowserUrl(args && args.url);
  if (!requested) return webContents.getURL();
  if (typeof options.assertNavigationAllowed === "function") {
    options.assertNavigationAllowed(requested);
  }
  if (webContents.getURL() !== requested) {
    await webContents.loadURL(requested);
    assertActionAllowed(options);
  }
  const waitMs = boundedInteger(args && args.wait_ms, 0, 0, 30_000);
  if (waitMs > 0) {
    await sleep(waitMs);
    assertActionAllowed(options);
  }
  return webContents.getURL();
}

async function focusSelector(webContents, selector) {
  if (!selector) return;
  await webContents.executeJavaScript(
    selectorScript(selector, "element.focus(); return true;"),
    true
  );
}

function focusWebContents(webContents) {
  if (webContents && typeof webContents.focus === "function") {
    webContents.focus();
  }
}

function withAgentInput(options, callback) {
  if (typeof options.beginAgentInput === "function") options.beginAgentInput();
  try {
    return callback();
  } finally {
    if (typeof options.endAgentInput === "function") options.endAgentInput();
  }
}

function inputPoint(webContents, point) {
  const zoom =
    webContents && typeof webContents.getZoomFactor === "function"
      ? Number(webContents.getZoomFactor()) || 1
      : 1;
  return {
    x: Math.round((Number(point && point.x) || 0) * zoom),
    y: Math.round((Number(point && point.y) || 0) * zoom),
  };
}

function keyParts(value) {
  const parts = String(value || "").split("+").map((item) => item.trim()).filter(Boolean);
  const keyCode = parts.pop() || "";
  const modifiers = parts.map((part) => {
    const normalized = part.toLowerCase();
    if (normalized === "ctrl") return "control";
    if (normalized === "cmd") return "meta";
    return normalized;
  }).filter((part) => ["alt", "control", "meta", "shift"].includes(part));
  return { keyCode, modifiers };
}

async function pressKey(webContents, value, selector = "", options = {}) {
  await focusSelector(webContents, selector);
  focusWebContents(webContents);
  const { keyCode, modifiers } = keyParts(value);
  if (!keyCode) throw new Error("key_required");
  withAgentInput(options, () => {
    webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
  });
}

async function uploadFile(webContents, selector, filePath) {
  const requestedPath = String(filePath || "").trim();
  if (!requestedPath) throw new Error("file_path_required");
  const target = path.resolve(requestedPath);
  const debuggerApi = webContents.debugger;
  let attachedHere = false;
  if (!debuggerApi.isAttached()) {
    debuggerApi.attach("1.3");
    attachedHere = true;
  }
  try {
    const document = await debuggerApi.sendCommand("DOM.getDocument", { depth: 0 });
    const selected = await debuggerApi.sendCommand("DOM.querySelector", {
      nodeId: document.root.nodeId,
      selector: String(selector || ""),
    });
    if (!selected.nodeId) throw new Error("selector_not_found");
    await debuggerApi.sendCommand("DOM.setFileInputFiles", {
      nodeId: selected.nodeId,
      files: [target],
    });
  } finally {
    if (attachedHere && debuggerApi.isAttached()) debuggerApi.detach();
  }
}

async function executeSingleAction(webContents, action, rawArgs = {}, options = {}) {
  assertActionAllowed(options);
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
  const name = String(action || "").trim().toLowerCase();

  if (name === "ping") return "pong";
  if (name === "status" || name === "active_tab" || name === "tab_list") {
    if (typeof options.listTabs === "function") {
      const tabs = options.listTabs();
      const activeId =
        typeof options.activeTabId === "function" ? options.activeTabId() : "";
      return stringifyOutput({
        tabId: activeId || webContents.id,
        active_tab_id: activeId || "",
        tabs,
        url: redactBrowserUrl(webContents.getURL()),
        title: webContents.getTitle(),
        loading: webContents.isLoading(),
      });
    }
    return stringifyOutput({
      tabId: webContents.id,
      url: redactBrowserUrl(webContents.getURL()),
      title: webContents.getTitle(),
      loading: webContents.isLoading(),
    });
  }
  if (name === "tab_create" || name === "session_create") {
    if (typeof options.createTab === "function") {
      const created = options.createTab(args.url || args.href || "");
      const tabId =
        (created && (created.tab_id || created.active_tab_id)) ||
        (typeof options.activeTabId === "function" ? options.activeTabId() : "");
      return stringifyOutput({
        tab_id: tabId,
        tabId,
        session_id: String(args.session_id || ""),
        url: String(
          (created && (created.created_url || created.url)) ||
          webContents.getURL() ||
          ""
        ),
        title: String((created && created.title) || webContents.getTitle() || ""),
      });
    }
    await navigateIfRequested(webContents, args, options);
    return stringifyOutput({
      tabId: webContents.id,
      session_id: String(args.session_id || ""),
      url: webContents.getURL(),
      title: webContents.getTitle(),
    });
  }
  if (name === "page_summary" || name === "summarise_page" || name === "summarize_page") {
    const maximum = boundedInteger(args.max_length, 8_000, 500, MAX_TEXT_LENGTH);
    const summary = await webContents.executeJavaScript(
      `(() => {
        const title = document.title || "";
        const url = location.href || "";
        const headings = Array.from(document.querySelectorAll("h1,h2,h3"))
          .map((el) => String(el.innerText || el.textContent || "").trim())
          .filter(Boolean)
          .slice(0, 30);
        const forms = Array.from(document.querySelectorAll("form")).slice(0, 20).map((form, index) => {
          const fields = Array.from(form.querySelectorAll("input, select, textarea")).slice(0, 40).map((el) => ({
            tag: el.tagName.toLowerCase(),
            type: String(el.type || "").toLowerCase() || el.tagName.toLowerCase(),
            name: String(el.name || el.id || "").slice(0, 80),
          }));
          let actionOrigin = "";
          try { actionOrigin = new URL(form.action || location.href).origin; } catch (_error) {}
          return { index, action_origin: actionOrigin, fields };
        });
        const controls = Array.from(document.querySelectorAll(
          'button,a[href],input[type="button"],input[type="submit"],input[type="image"],[role="button"]'
        ))
          .filter((el) => {
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
          })
          .slice(0, 120)
          .map((el) => {
            let hrefOrigin = "";
            if (el instanceof HTMLAnchorElement) {
              try { hrefOrigin = new URL(el.href, location.href).origin; } catch (_error) {}
            }
            return {
              tag: el.tagName.toLowerCase(),
              type: String(el.type || "").toLowerCase(),
              id: String(el.id || "").slice(0, 100),
              name: String(el.name || "").slice(0, 100),
              role: String(el.getAttribute("role") || "").slice(0, 40),
              label: String(
                el.innerText ||
                el.textContent ||
                el.getAttribute("aria-label") ||
                el.value ||
                ""
              ).replace(/\\s+/g, " ").trim().slice(0, 160),
              href_origin: hrefOrigin,
              disabled: Boolean(el.disabled || el.getAttribute("aria-disabled") === "true"),
            };
          });
        const links = Array.from(document.querySelectorAll("a[href]")).length;
        const text = document.body ? String(document.body.innerText || "").replace(/\\s+/g, " ").trim() : "";
        const snippet = text.slice(0, 1500);
        return { title, url, headings, forms, controls, link_count: links, text_snippet: snippet };
      })()`,
      true
    );
    const payload = summary && typeof summary === "object" ? summary : {};
    payload.url = redactBrowserUrl(payload.url || webContents.getURL());
    const serialised = stringifyOutput(payload);
    return serialised.length > maximum
      ? `${serialised.slice(0, maximum)}\n...[truncated]`
      : serialised;
  }
  if (name === "agent_occupancy" || name === "occupancy") {
    if (typeof options.getOccupancy === "function") {
      return stringifyOutput(options.getOccupancy());
    }
    return stringifyOutput({ occupied: false });
  }
  if (name === "audit_list") {
    if (typeof options.listAudit !== "function") {
      throw Object.assign(new Error("Browser audit is unavailable"), {
        code: "browser_audit_unavailable",
      });
    }
    return stringifyOutput(options.listAudit({
      limit: args.limit,
      actor: args.actor || "",
    }));
  }
  if (name === "domain_policy_get") {
    if (typeof options.getDomainPolicy !== "function") {
      throw Object.assign(new Error("Domain policy is unavailable"), {
        code: "browser_domain_policy_unavailable",
      });
    }
    return stringifyOutput(options.getDomainPolicy());
  }
  if (
    name === "source_list" ||
    name === "information_source_list"
  ) {
    if (typeof options.listInformationSources !== "function") {
      throw Object.assign(new Error("Browser information sources are unavailable"), {
        code: "browser_sources_unavailable",
      });
    }
    return stringifyOutput(await options.listInformationSources({
      query: args.query || args.q || "",
      limit: args.limit,
    }));
  }
  if (
    name === "source_check" ||
    name === "information_source_check" ||
    name === "source_cached" ||
    name === "information_source_cached"
  ) {
    if (typeof options.resolveInformationSource !== "function") {
      throw Object.assign(new Error("Browser information source checks are unavailable"), {
        code: "browser_sources_unavailable",
      });
    }
    const cached =
      name === "source_cached" ||
      name === "information_source_cached";
    return stringifyOutput(await options.resolveInformationSource({
      source_id: args.source_id || args.id || "",
      alias: args.alias || args.reference || "",
      mode: cached ? "cached" : String(args.mode || "live"),
    }));
  }
  if (name === "handoff_status") {
    if (typeof options.getHandoffStatus !== "function") {
      throw Object.assign(new Error("Live tab handoff is unavailable"), {
        code: "browser_handoff_unavailable",
      });
    }
    return stringifyOutput(options.getHandoffStatus({
      handoff_id: args.handoff_id || args.id || "",
    }));
  }
  if (name === "handoff_complete") {
    if (typeof options.completeHandoff !== "function") {
      throw Object.assign(new Error("Live tab handoff is unavailable"), {
        code: "browser_handoff_unavailable",
      });
    }
    return stringifyOutput(options.completeHandoff({
      handoff_id: args.handoff_id || args.id || "",
      summary: args.summary || "",
    }));
  }
  if (name === "tab_switch") {
    if (typeof options.switchTab === "function") {
      const switched = options.switchTab(args.tab_id || args.tabId || "");
      return stringifyOutput({
        tab_id: (switched && switched.active_tab_id) || args.tab_id || "",
        ok: !(switched && switched.ok === false),
      });
    }
    return "OK: single-tab session retained";
  }
  if (name === "tab_close" || name === "session_close") {
    if (typeof options.closeTab === "function") {
      const closed = options.closeTab(args.tab_id || args.tabId || "");
      return stringifyOutput({
        tab_id: args.tab_id || args.tabId || "",
        ok: !(closed && closed.ok === false),
        event: closed && closed.event,
      });
    }
    return "OK: single-tab session retained";
  }
  if (name === "history_search") {
    if (typeof options.searchHistory !== "function") {
      throw Object.assign(new Error("Browser history search is unavailable"), {
        code: "browser_history_unavailable",
      });
    }
    const result = options.searchHistory({
      query: args.query || args.q || "",
      since: args.since || args.from || null,
      limit: args.limit,
    });
    return stringifyOutput({
      entries: (result && result.entries) || [],
      total: Number((result && result.total) || 0),
      recently_closed: (result && result.recently_closed) || [],
    });
  }
  if (name === "bookmark_list" || name === "bookmark_search") {
    if (typeof options.listBookmarks !== "function") {
      throw Object.assign(new Error("Browser bookmarks are unavailable"), {
        code: "browser_bookmarks_unavailable",
      });
    }
    const result = options.listBookmarks({
      query: args.query || args.q || "",
      limit: args.limit,
      parent_id: args.parent_id || args.folder_id || "",
    });
    return stringifyOutput({
      items: (result && result.items) || [],
      total: Number((result && result.total) || 0),
      bar_visible: !!(result && result.bar_visible),
      bar: (result && result.bar) || [],
    });
  }
  if (name === "bookmark_add") {
    if (typeof options.addBookmark !== "function") {
      throw Object.assign(new Error("Browser bookmark write is unavailable"), {
        code: "browser_bookmarks_unavailable",
      });
    }
    const result = options.addBookmark({
      url: args.url || webContents.getURL(),
      title: args.title || webContents.getTitle(),
      parent_id: args.parent_id || args.folder_id || "",
    });
    return stringifyOutput(result || { ok: false });
  }
  if (name === "bookmark_remove") {
    if (typeof options.removeBookmark !== "function") {
      throw Object.assign(new Error("Browser bookmark write is unavailable"), {
        code: "browser_bookmarks_unavailable",
      });
    }
    const result = options.removeBookmark({
      id: args.id || args.bookmark_id || "",
      url: args.url || "",
    });
    return stringifyOutput(result || { ok: false });
  }
  if (name === "find_in_page" || name === "find") {
    if (typeof options.findInPage !== "function") {
      throw Object.assign(new Error("Find in page is unavailable"), {
        code: "browser_find_unavailable",
      });
    }
    const result = options.findInPage({
      text: args.text || args.query || args.q || "",
      forward: args.forward !== false,
      findNext: args.findNext === true || args.next === true,
    });
    return stringifyOutput(result || { ok: false });
  }
  if (name === "download_list" || name === "downloads_list") {
    if (typeof options.listDownloads !== "function") {
      throw Object.assign(new Error("Download list is unavailable"), {
        code: "browser_downloads_unavailable",
      });
    }
    const result = options.listDownloads({
      limit: args.limit,
      active_only: args.active_only === true,
    });
    return stringifyOutput(result || { items: [], total: 0 });
  }
  if (name === "permission_list" || name === "permissions_list") {
    if (typeof options.listPermissions !== "function") {
      throw Object.assign(new Error("Permission list is unavailable"), {
        code: "browser_permissions_unavailable",
      });
    }
    return stringifyOutput(options.listPermissions() || { origins: [], recent_denials: [] });
  }
  if (
    name === "password_list" ||
    name === "password_export" ||
    name === "passwords_list" ||
    name === "passwords_export"
  ) {
    throw Object.assign(new Error("Agent password list/export is forbidden"), {
      code: "browser_password_forbidden",
    });
  }
  if (name === "password_has" || name === "password_has_origin") {
    if (typeof options.passwordHasOrigin !== "function") {
      throw Object.assign(new Error("Password vault is unavailable"), {
        code: "browser_vault_unavailable",
      });
    }
    const origin = redactBrowserUrl(
      args.origin || args.url || webContents.getURL()
    );
    return stringifyOutput({
      origin,
      has_password: options.passwordHasOrigin(origin) === true,
    });
  }
  if (name === "password_fill" || name === "vault_fill") {
    if (typeof options.requestPasswordFill !== "function") {
      throw Object.assign(new Error("Password fill is unavailable"), {
        code: "browser_vault_unavailable",
      });
    }
    const result = options.requestPasswordFill({
      origin: args.origin || args.url || webContents.getURL(),
      tab_id: args.tab_id || args.tabId || "",
      entry_id: args.entry_id || args.id || "",
      agent_name: args.agent_name || (args._audit && args._audit.agent_name) || "agent",
    });
    return stringifyOutput({
      ok: !!(result && result.ok),
      pending: !!(result && result.pending),
      approval_id: result && result.approval_id,
      origin: result && result.origin,
      sensitive: !!(result && result.sensitive),
      error_code: result && result.error_code,
      message: result && result.message,
    });
  }
  if (name === "tab_create_private") {
    if (typeof options.createPrivateTab === "function") {
      const created = options.createPrivateTab(args.url || args.href || "");
      return stringifyOutput(created || { ok: false });
    }
    if (typeof options.createTab === "function") {
      const created = options.createTab(args.url || "", { private: true });
      return stringifyOutput(created || { ok: false });
    }
    throw Object.assign(new Error("Private tab create is unavailable"), {
      code: "browser_private_unavailable",
    });
  }

  await navigateIfRequested(webContents, args, options);

  if (name === "screenshot") {
    if (args.full_page === true) {
      const debuggerApi = webContents.debugger;
      let attachedHere = false;
      if (!debuggerApi.isAttached()) {
        debuggerApi.attach("1.3");
        attachedHere = true;
      }
      try {
        await debuggerApi.sendCommand("Page.enable");
        const result = await debuggerApi.sendCommand("Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: true,
          fromSurface: true,
        });
        assertActionAllowed(options);
        return `data:image/png;base64,${String(result && result.data || "")}`;
      } finally {
        if (attachedHere && debuggerApi.isAttached()) debuggerApi.detach();
      }
    }
    const image = await webContents.capturePage();
    assertActionAllowed(options);
    return image.toDataURL();
  }
  if (name === "get_text") {
    const maximum = boundedInteger(args.max_length, 15_000, 1, MAX_TEXT_LENGTH);
    const text = await webContents.executeJavaScript(
      "document.body ? document.body.innerText : ''",
      true
    );
    const value = String(text || "").trim();
    return value.length > maximum ? `${value.slice(0, maximum)}\n...[truncated]` : value;
  }
  if (name === "get_html") {
    const maximum = boundedInteger(args.max_length, 20_000, 1, MAX_TEXT_LENGTH);
    const html = await webContents.executeJavaScript(
      "document.documentElement ? document.documentElement.outerHTML : ''",
      true
    );
    const value = String(html || "");
    return value.length > maximum ? `${value.slice(0, maximum)}\n<!-- truncated -->` : value;
  }
  if (name === "click") {
    const selector = String(args.selector || "").trim();
    const point = await webContents.executeJavaScript(
      selectorScript(
        selector,
        "element.scrollIntoView({ block: 'center', inline: 'center' });" +
          "const rect = element.getBoundingClientRect();" +
          "return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };"
      ),
      true
    );
    focusWebContents(webContents);
    const input = inputPoint(webContents, point);
    withAgentInput(options, () => {
      webContents.sendInputEvent({ type: "mouseDown", x: input.x, y: input.y, button: "left", clickCount: 1 });
      webContents.sendInputEvent({ type: "mouseUp", x: input.x, y: input.y, button: "left", clickCount: 1 });
    });
    return `OK: clicked '${selector}'`;
  }
  if (name === "fill") {
    const selector = String(args.selector || "").trim();
    const text = String(args.text || "");
    await webContents.executeJavaScript(
      selectorScript(
        selector,
        `element.focus();
        if (element.isContentEditable) {
          element.textContent = ${JSON.stringify(text)};
        } else {
          const prototype = element instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
          if (setter) setter.call(element, ${JSON.stringify(text)});
          else element.value = ${JSON.stringify(text)};
        }
        element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: ${JSON.stringify(text)} }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
        return true;`
      ),
      true
    );
    if (args.submit) await pressKey(webContents, "Enter", selector, options);
    return `OK: filled '${selector}'${args.submit ? " and submitted" : ""}`;
  }
  if (name === "type_text") {
    const selector = String(args.selector || "").trim();
    const text = String(args.text || "");
    await webContents.executeJavaScript(
      selectorScript(
        selector,
        `element.focus();
        if (document.execCommand("insertText", false, ${JSON.stringify(text)})) return true;
        if (element.isContentEditable) element.textContent += ${JSON.stringify(text)};
        else element.value = String(element.value || "") + ${JSON.stringify(text)};
        element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: ${JSON.stringify(text)} }));
        return true;`
      ),
      true
    );
    return `OK: typed text into '${selector}'`;
  }
  if (name === "scroll") {
    const selector = String(args.selector || "").trim();
    if (selector) {
      await webContents.executeJavaScript(
        selectorScript(selector, "element.scrollIntoView({ block: 'center', inline: 'nearest' }); return true;"),
        true
      );
      return `OK: scrolled '${selector}' into view`;
    }
    const x = boundedInteger(args.x, 0, -100_000, 100_000);
    const y = boundedInteger(args.y, 500, -100_000, 100_000);
    await webContents.executeJavaScript(`window.scrollBy(${x}, ${y}); true`, true);
    return `OK: scrolled by (${x}, ${y})`;
  }
  if (name === "hover") {
    const selector = String(args.selector || "").trim();
    const point = await webContents.executeJavaScript(
      selectorScript(
        selector,
        "element.scrollIntoView({ block: 'center', inline: 'center' });" +
          "const rect = element.getBoundingClientRect();" +
          "return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };"
      ),
      true
    );
    focusWebContents(webContents);
    const input = inputPoint(webContents, point);
    withAgentInput(options, () => {
      webContents.sendInputEvent({ type: "mouseMove", x: input.x, y: input.y });
    });
    return `OK: hovered '${selector}'`;
  }
  if (name === "key") {
    await pressKey(webContents, args.key, args.selector, options);
    return `OK: pressed '${String(args.key || "")}'`;
  }
  if (name === "select") {
    const selector = String(args.selector || "").trim();
    const selected = await webContents.executeJavaScript(
      selectorScript(
        selector,
        `const options = Array.from(element.options || []);
        let option = null;
        if (${JSON.stringify(args.value != null)}) option = options.find((item) => item.value === ${JSON.stringify(args.value == null ? "" : String(args.value))});
        else if (${JSON.stringify(args.label != null)}) option = options.find((item) => item.label === ${JSON.stringify(args.label == null ? "" : String(args.label))});
        else if (${JSON.stringify(args.index != null)}) option = options[${boundedInteger(args.index, -1, -1, 100_000)}];
        if (!option) throw new Error("option_not_found");
        element.value = option.value;
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
        return option.value;`
      ),
      true
    );
    return stringifyOutput(selected);
  }
  if (name === "wait_for") {
    const selector = String(args.selector || "").trim();
    const timeoutMs = boundedInteger(args.timeout_ms, 10_000, 100, 60_000);
    const started = Date.now();
    while (Date.now() - started <= timeoutMs) {
      const found = await webContents.executeJavaScript(
        `(() => {
          const element = document.querySelector(${JSON.stringify(selector)});
          return element ? { found: true, text: String(element.innerText || element.textContent || "").slice(0, 500) } : { found: false };
        })()`,
        true
      );
      assertActionAllowed(options);
      if (found && found.found) return `OK: found '${selector}' — text: ${found.text}`;
      await sleep(100);
      assertActionAllowed(options);
    }
    throw new Error("selector_wait_timeout");
  }
  if (name === "get_attribute") {
    const selector = String(args.selector || "").trim();
    const attribute = String(args.attribute || "").trim();
    const value = await webContents.executeJavaScript(
      selectorScript(
        selector,
        `const value = element.getAttribute(${JSON.stringify(attribute)});
        if (value === null) throw new Error("attribute_not_found");
        return value;`
      ),
      true
    );
    return String(value);
  }
  if (name === "drag") {
    const source = String(args.source || "").trim();
    const target = String(args.target || "").trim();
    await webContents.executeJavaScript(
      `(() => {
        const source = document.querySelector(${JSON.stringify(source)});
        const target = document.querySelector(${JSON.stringify(target)});
        if (!source || !target) throw new Error("selector_not_found");
        const transfer = new DataTransfer();
        source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
        target.dispatchEvent(new DragEvent("dragenter", { bubbles: true, dataTransfer: transfer }));
        target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
        target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
        source.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: transfer }));
        return true;
      })()`,
      true
    );
    return `OK: dragged '${source}' → '${target}'`;
  }
  if (name === "upload") {
    const selector = String(args.selector || "").trim();
    await uploadFile(webContents, selector, args.file_path);
    return `OK: uploaded '${String(args.file_path || "")}' to '${selector}'`;
  }
  if (name === "evaluate") {
    const script = String(args.script || "").trim();
    if (!script) throw new Error("script_required");
    const result = await webContents.executeJavaScript(
      `(async () => {
        const value = await (0, eval)(${JSON.stringify(script)});
        return typeof value === "function" ? await value() : value;
      })()`,
      true
    );
    assertActionAllowed(options);
    return stringifyOutput(result);
  }
  if (name === "back") {
    if (webContents.navigationHistory.canGoBack()) webContents.navigationHistory.goBack();
    return "OK: back";
  }
  if (name === "forward") {
    if (webContents.navigationHistory.canGoForward()) webContents.navigationHistory.goForward();
    return "OK: forward";
  }
  if (name === "reload") {
    webContents.reload();
    return "OK: reload";
  }

  throw Object.assign(new Error(`unsupported embedded browser action: ${name}`), {
    code: "browser_action_unsupported",
  });
}

async function executeBrowserAction(webContents, action, args = {}, options = {}) {
  if (!webContents || webContents.isDestroyed()) {
    throw Object.assign(new Error("Embedded browser page is unavailable"), {
      code: "browser_page_unavailable",
    });
  }
  assertActionAllowed(options);
  if (String(action || "").trim().toLowerCase() !== "session") {
    return executeSingleAction(webContents, action, args, options);
  }

  const steps = Array.isArray(args.steps) ? args.steps.slice(0, MAX_SESSION_STEPS) : [];
  const results = [];
  if (args.url) {
    await navigateIfRequested(webContents, args, options);
    results.push(`[goto] ${webContents.getURL()}`);
  }
  for (let index = 0; index < steps.length; index += 1) {
    assertActionAllowed(options);
    const step = steps[index] && typeof steps[index] === "object" ? steps[index] : {};
    const stepAction = String(step.action || "").trim().toLowerCase();
    try {
      if (stepAction === "goto") {
        await navigateIfRequested(webContents, step, options);
        results.push(`[goto] ${webContents.getURL()}`);
      } else if (stepAction === "submit") {
        await pressKey(webContents, "Enter", step.selector, options);
        assertActionAllowed(options);
        results.push("[submit] Enter pressed");
      } else if (stepAction === "scroll_to") {
        results.push(
          `[scroll_to] ${await executeSingleAction(webContents, "scroll", step, options)}`
        );
      } else if (stepAction === "wait") {
        const milliseconds = boundedInteger(step.ms, 1000, 0, 60_000);
        await sleep(milliseconds);
        assertActionAllowed(options);
        results.push(`[wait] ${milliseconds}ms`);
      } else {
        const output = await executeSingleAction(
          webContents,
          stepAction,
          step,
          options
        );
        results.push(`[${stepAction}] ${output}`);
      }
    } catch (error) {
      assertActionAllowed(options);
      results.push(`[${stepAction || `step ${index}`}] ERROR: ${String(error.message || error)}`);
    }
  }
  return results.join("\n");
}

module.exports = {
  MAX_SESSION_STEPS,
  assertActionAllowed,
  boundedInteger,
  executeBrowserAction,
  executeSingleAction,
  keyParts,
  navigateIfRequested,
  normalizeBrowserUrl,
  redactBrowserUrl,
  selectorScript,
  stringifyOutput,
};
