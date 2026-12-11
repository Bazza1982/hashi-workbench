"use strict";

/*
 * Workbench theme preference controller.
 *
 * This module is deliberately independent from app.js and Host IPC. Theme
 * selection is presentation-only, local to the renderer, and safe to load in
 * <head> before the first paint.
 */
(function initialiseThemeModule(globalObject) {
  const STORAGE_KEY = "workbench.ui.theme";
  const DEFAULT_THEME = "bright";
  const THEME_IDS = Object.freeze(["bright", "dark", "cli"]);

  function normaliseTheme(value) {
    const candidate = String(value || "").trim().toLowerCase();
    return THEME_IDS.includes(candidate) ? candidate : DEFAULT_THEME;
  }

  function createThemeController(environment) {
    const root = environment || {};
    const doc = root.document || null;
    const logger = root.console || console;
    let currentTheme = DEFAULT_THEME;

    function readStoredTheme() {
      try {
        return root.localStorage ? root.localStorage.getItem(STORAGE_KEY) : null;
      } catch (error) {
        logger.warn("[workbench.theme] preference read failed; using Bright", error);
        return null;
      }
    }

    function persistTheme(theme) {
      try {
        if (root.localStorage) root.localStorage.setItem(STORAGE_KEY, theme);
        return true;
      } catch (error) {
        logger.error("[workbench.theme] preference persist failed", error);
        return false;
      }
    }

    function dispatchThemeChange(theme, source) {
      if (typeof root.dispatchEvent !== "function" || typeof root.CustomEvent !== "function") {
        return;
      }
      root.dispatchEvent(
        new root.CustomEvent("workbench-theme-change", {
          detail: Object.freeze({ theme, source: source || "unknown" }),
        })
      );
    }

    function applyTheme(value, options) {
      const opts = options || {};
      const theme = normaliseTheme(value);
      const previous = currentTheme;
      currentTheme = theme;

      if (doc && doc.documentElement) {
        doc.documentElement.setAttribute("data-theme", theme);
        doc.documentElement.style.colorScheme = theme === "bright" ? "light" : "dark";
      }

      const persisted = opts.persist === false ? true : persistTheme(theme);
      if (previous !== theme || opts.forceLog === true) {
        logger.info("[workbench.theme] applied", {
          theme,
          source: opts.source || "runtime",
          persisted,
        });
      }
      dispatchThemeChange(theme, opts.source);
      return Object.freeze({ theme, persisted });
    }

    function loadTheme() {
      const stored = readStoredTheme();
      const theme = normaliseTheme(stored);
      if (stored && stored !== theme) {
        logger.warn("[workbench.theme] unsupported stored theme; resetting to Bright", {
          stored,
        });
      }
      return applyTheme(theme, {
        persist: !!stored && stored !== theme,
        source: "startup",
        forceLog: true,
      });
    }

    function handleStorageEvent(event) {
      if (!event || event.key !== STORAGE_KEY) return;
      applyTheme(event.newValue, { persist: false, source: "storage" });
    }

    if (typeof root.addEventListener === "function") {
      root.addEventListener("storage", handleStorageEvent);
    }

    return Object.freeze({
      STORAGE_KEY,
      DEFAULT_THEME,
      THEME_IDS,
      normalise: normaliseTheme,
      load: loadTheme,
      get: () => currentTheme,
      set: (theme, options) =>
        applyTheme(theme, Object.assign({ persist: true, source: "settings" }, options || {})),
    });
  }

  const exported = Object.freeze({
    STORAGE_KEY,
    DEFAULT_THEME,
    THEME_IDS,
    normaliseTheme,
    createThemeController,
  });

  if (typeof module === "object" && module.exports) module.exports = exported;

  if (globalObject && globalObject.document) {
    const controller = createThemeController(globalObject);
    globalObject.WorkbenchTheme = controller;
    controller.load();
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
