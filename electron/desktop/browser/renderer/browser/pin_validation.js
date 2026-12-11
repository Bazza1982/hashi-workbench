"use strict";

(function exposeBrowserPinValidation(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.WorkbenchBrowserPinValidation = api;
})(
  typeof window !== "undefined" ? window : globalThis,
  () => {
    const PIN_PATTERN = /^.{4,8}$/u;

    function validatePin(rawValue) {
      const pin = String(rawValue == null ? "" : rawValue).trim();
      if (!pin) return { ok: false, error_code: "pin_required", pin: "" };
      if (!PIN_PATTERN.test(pin)) {
        return { ok: false, error_code: "pin_format_invalid", pin };
      }
      return { ok: true, error_code: "", pin };
    }

    function errorMessage(state, translate) {
      const source = state && typeof state === "object" ? state : {};
      const text = typeof translate === "function"
        ? translate
        : (_key, fallback) => fallback;
      switch (String(source.error_code || "")) {
        case "":
          return "";
        case "pin_required":
          return text("browser_pin_required", "Enter your PIN.");
        case "pin_format_invalid":
          return text(
            "local_pin_format_flexible",
            "Enter 4–8 characters. Numbers, letters and symbols are all accepted."
          );
        case "pin_incorrect":
          return text("browser_pin_incorrect", "That PIN is not correct.");
        case "pin_cooldown": {
          const seconds = Math.max(
            1,
            Math.ceil(Number(source.retry_after_ms || 0) / 1000)
          );
          return text(
            "browser_pin_cooldown",
            "Too many attempts. Try again in {seconds} seconds."
          ).replace("{seconds}", String(seconds));
        }
        case "pin_mismatch":
          return text("browser_pin_mismatch", "The PINs do not match.");
        case "pin_already_configured":
          return text(
            "browser_pin_already_configured",
            "A browser PIN is already set. Reopen the browser and unlock it."
          );
        case "pin_not_configured":
          return text(
            "browser_pin_not_configured",
            "No browser PIN is set. Reopen the browser from Settings."
          );
        default:
          return text(
            "browser_pin_request_failed",
            "The browser could not complete that request. Try again."
          );
      }
    }

    return Object.freeze({
      PIN_PATTERN,
      errorMessage,
      validatePin,
    });
  }
);
