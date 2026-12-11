"use strict";

/*
 * Workbench interface-language preference controller.
 *
 * This module owns only presentation-language selection. It never changes
 * agent prompts, voice language, model routing or user content. Catalogue
 * loading remains in i18n.js so either module can be replaced independently.
 */
(function initialiseLanguageModule(globalObject) {
  const STORAGE_KEY = "workbench.ui.language";
  const DEFAULT_PREFERENCE = "system";
  const PREFERENCE_IDS = Object.freeze([
    "system",
    "en",
    "ja",
    "zh-CN",
    "zh-TW",
    "ko",
    "de",
    "fr",
    "ru",
    "ar",
  ]);

  const PREFERENCE_ALIASES = Object.freeze({
    system: "system",
    auto: "system",
    en: "en",
    english: "en",
    ja: "ja",
    jp: "ja",
    "ja-jp": "ja",
    zh: "zh-CN",
    "zh-cn": "zh-CN",
    "zh-hans": "zh-CN",
    "zh-sg": "zh-CN",
    "zh-tw": "zh-TW",
    "zh-hant": "zh-TW",
    "zh-hk": "zh-TW",
    "zh-mo": "zh-TW",
    ko: "ko",
    "ko-kr": "ko",
    de: "de",
    "de-de": "de",
    fr: "fr",
    "fr-fr": "fr",
    ru: "ru",
    "ru-ru": "ru",
    ar: "ar",
  });

  function canonicalTag(value) {
    return String(value || "").trim().replace(/_/g, "-").toLowerCase();
  }

  function normalisePreference(value) {
    return PREFERENCE_ALIASES[canonicalTag(value)] || DEFAULT_PREFERENCE;
  }

  function isSupportedPreference(value) {
    const raw = canonicalTag(value);
    return !!raw && Object.prototype.hasOwnProperty.call(PREFERENCE_ALIASES, raw);
  }

  function resolveSystemLocale(value) {
    const raw = canonicalTag(value);
    if (raw === "en-au") return "en-AU";
    if (raw.startsWith("zh-hant") || raw.startsWith("zh-tw") ||
        raw.startsWith("zh-hk") || raw.startsWith("zh-mo")) return "zh-TW";
    if (raw.startsWith("zh")) return "zh-CN";
    if (raw.startsWith("ja")) return "ja";
    if (raw.startsWith("ko")) return "ko";
    if (raw.startsWith("de")) return "de";
    if (raw.startsWith("fr")) return "fr";
    if (raw.startsWith("ru")) return "ru";
    if (raw.startsWith("ar")) return "ar";
    return "en";
  }

  function resolveLocale(preference, systemLocale) {
    const selected = normalisePreference(preference);
    return selected === "system" ? resolveSystemLocale(systemLocale) : selected;
  }

  function createLanguageController(environment) {
    const root = environment || {};
    const doc = root.document || null;
    const logger = root.console || console;
    let currentPreference = DEFAULT_PREFERENCE;
    let currentLocale = "en";
    let currentSystemLocale = "en";

    function readStoredPreference() {
      try {
        return root.localStorage ? root.localStorage.getItem(STORAGE_KEY) : null;
      } catch (error) {
        logger.warn("[workbench.language] preference read failed; following system", error);
        return null;
      }
    }

    function persistPreference(preference) {
      try {
        if (root.localStorage) root.localStorage.setItem(STORAGE_KEY, preference);
        return true;
      } catch (error) {
        logger.error("[workbench.language] preference persist failed", error);
        return false;
      }
    }

    function applyDocumentDirection(locale) {
      if (!doc || !doc.documentElement) return;
      doc.documentElement.setAttribute("lang", locale);
      doc.documentElement.setAttribute("dir", locale === "ar" ? "rtl" : "ltr");
    }

    function dispatchLanguageChange(detail) {
      if (typeof root.dispatchEvent !== "function" || typeof root.CustomEvent !== "function") {
        return;
      }
      root.dispatchEvent(new root.CustomEvent("workbench-language-change", {
        detail: Object.freeze(detail),
      }));
    }

    function applyPreference(value, options) {
      const opts = options || {};
      const preference = normalisePreference(value);
      if (opts.systemLocale != null) currentSystemLocale = String(opts.systemLocale || "en");
      const locale = resolveLocale(preference, currentSystemLocale);
      const changed = preference !== currentPreference || locale !== currentLocale;
      currentPreference = preference;
      currentLocale = locale;
      applyDocumentDirection(locale);
      const persisted = opts.persist === false ? true : persistPreference(preference);

      if (changed || opts.forceLog === true) {
        logger.info("[workbench.language] applied", {
          preference,
          locale,
          system_locale: currentSystemLocale,
          source: opts.source || "runtime",
          persisted,
        });
      }
      dispatchLanguageChange({
        preference,
        locale,
        systemLocale: currentSystemLocale,
        source: opts.source || "runtime",
        persisted,
      });
      return Object.freeze({ preference, locale, persisted });
    }

    function initialise(systemLocale) {
      currentSystemLocale = String(systemLocale || "en");
      const stored = readStoredPreference();
      if (stored && !isSupportedPreference(stored)) {
        logger.warn("[workbench.language] unsupported stored preference; following system", {
          stored,
        });
      }
      return applyPreference(stored || DEFAULT_PREFERENCE, {
        systemLocale: currentSystemLocale,
        persist: !!stored && !isSupportedPreference(stored),
        source: "startup",
        forceLog: true,
      });
    }

    function handleStorageEvent(event) {
      if (!event || event.key !== STORAGE_KEY) return;
      applyPreference(event.newValue || DEFAULT_PREFERENCE, {
        persist: false,
        source: "storage",
      });
    }

    if (typeof root.addEventListener === "function") {
      root.addEventListener("storage", handleStorageEvent);
    }

    return Object.freeze({
      STORAGE_KEY,
      DEFAULT_PREFERENCE,
      PREFERENCE_IDS,
      normalise: normalisePreference,
      resolveSystemLocale,
      resolveLocale,
      initialise,
      getPreference: () => currentPreference,
      getLocale: () => currentLocale,
      getSystemLocale: () => currentSystemLocale,
      set: (preference, options) =>
        applyPreference(preference, Object.assign({ persist: true, source: "settings" }, options || {})),
    });
  }

  const exported = Object.freeze({
    STORAGE_KEY,
    DEFAULT_PREFERENCE,
    PREFERENCE_IDS,
    normalisePreference,
    resolveSystemLocale,
    resolveLocale,
    createLanguageController,
  });

  if (typeof module === "object" && module.exports) module.exports = exported;

  if (globalObject && globalObject.document) {
    globalObject.WorkbenchLanguage = createLanguageController(globalObject);
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
