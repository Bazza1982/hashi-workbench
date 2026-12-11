/* Local catalogues from preload (no network, no Node in renderer). */
(function (global) {
  let locale = "en";
  let strings = {};

  function catalogueKey(loc, packs) {
    const available = packs || {};
    const requested = String(loc || "en").replace(/_/g, "-");
    if (available[requested]) return requested;
    const lower = requested.toLowerCase();
    const exact = Object.keys(available).find((key) => key.toLowerCase() === lower);
    if (exact) return exact;
    const base = lower.split("-")[0];
    const baseMatch = Object.keys(available).find((key) => key.toLowerCase() === base);
    return baseMatch || "en";
  }

  function load(loc, packs) {
    const key = catalogueKey(loc, packs);
    const english = (packs && packs.en) || {};
    strings = Object.assign({}, english, (packs && packs[key]) || {});
    locale = key;
    document.documentElement.lang = key;
    document.documentElement.dir = key === "ar" ? "rtl" : "ltr";
    return strings;
  }

  function t(id) {
    return strings[id] != null ? strings[id] : id;
  }

  function applyStatic() {
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const id = el.getAttribute("data-i18n");
      if (id) el.textContent = t(id);
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      const id = el.getAttribute("data-i18n-placeholder");
      if (id) el.setAttribute("placeholder", t(id));
    });
    document.querySelectorAll("[data-i18n-aria]").forEach((el) => {
      const id = el.getAttribute("data-i18n-aria");
      if (id) el.setAttribute("aria-label", t(id));
    });
    document.querySelectorAll("[data-i18n-alt]").forEach((el) => {
      const id = el.getAttribute("data-i18n-alt");
      if (id) el.setAttribute("alt", t(id));
    });
    document.querySelectorAll("[data-i18n-title]").forEach((el) => {
      const id = el.getAttribute("data-i18n-title");
      if (id) el.setAttribute("title", t(id));
    });
    document.querySelectorAll("[data-i18n-tooltip]").forEach((el) => {
      const id = el.getAttribute("data-i18n-tooltip");
      if (id) el.setAttribute("data-tooltip", t(id));
    });
    document.title = t("app_title");
  }

  global.WorkbenchI18n = { catalogueKey, load, t, applyStatic, getLocale: () => locale };
})(window);
