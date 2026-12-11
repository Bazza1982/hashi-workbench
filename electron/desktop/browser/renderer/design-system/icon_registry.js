/**
 * Workbench UI icon registry.
 *
 * The registry owns deterministic 24px geometry only. Colour is always
 * inherited through currentColor so each surface can apply semantic theme
 * tokens without maintaining theme-specific image assets.
 */
(function exposeWorkbenchIcons(root) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const STANDARD_SIZES = new Set(["small", "default", "large"]);

  const ICONS = Object.freeze({
    "read-aloud": [
      ["path", { d: "M4 10v4h3l5 4V6l-5 4H4Z" }],
      ["path", { d: "M15.5 9.5a3.5 3.5 0 0 1 0 5" }],
      ["path", { d: "M18 6.5a7.5 7.5 0 0 1 0 11" }],
    ],
    "stop": [
      ["circle", { cx: "12", cy: "12", r: "9" }],
      ["rect", { x: "9", y: "9", width: "6", height: "6", rx: "1" }],
    ],
    "copy": [
      ["rect", { x: "8", y: "8", width: "11", height: "12", rx: "2" }],
      ["path", { d: "M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h2" }],
    ],
    "copied": [
      ["circle", { cx: "12", cy: "12", r: "9" }],
      ["path", { d: "m8 12 2.6 2.6L16.5 9" }],
    ],
    "more": [
      ["circle", { cx: "5", cy: "12", r: "1.5", fill: "currentColor", stroke: "none" }],
      ["circle", { cx: "12", cy: "12", r: "1.5", fill: "currentColor", stroke: "none" }],
      ["circle", { cx: "19", cy: "12", r: "1.5", fill: "currentColor", stroke: "none" }],
    ],
    "delete": [
      ["path", { d: "M4 7h16" }],
      ["path", { d: "M9 7V4h6v3" }],
      ["path", { d: "m6.5 7 .8 13h9.4l.8-13" }],
      ["path", { d: "M10 11v5M14 11v5" }],
    ],
    "quote": [
      ["path", { d: "M5 18.5v-3A8 8 0 1 1 9 19l-4 2v-2.5Z" }],
      ["path", { d: "M9.5 9.5h-2v2h2V13a2 2 0 0 1-2 2" }],
      ["path", { d: "M16.5 9.5h-2v2h2V13a2 2 0 0 1-2 2" }],
    ],
    "pin-to-canvas": [
      ["rect", { x: "4", y: "4", width: "16", height: "16", rx: "2" }],
      ["path", { d: "m14 4 6 6-3 1-3 3 1 3-1 1-4-4-5 5" }],
    ],
    "sources": [
      ["path", { d: "M8 4h7l4 4v8a2 2 0 0 1-2 2h-1" }],
      ["path", { d: "M15 4v4h4" }],
      ["path", { d: "M6 8h7l3 3v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z" }],
      ["path", { d: "M13 8v3h3" }],
    ],
    "handoff": [
      ["rect", { x: "3", y: "5", width: "11", height: "14", rx: "2" }],
      ["path", { d: "M8 12h12M16 8l4 4-4 4" }],
    ],
    "takeover": [
      ["rect", { x: "10", y: "5", width: "11", height: "14", rx: "2" }],
      ["path", { d: "M16 12H4M8 8l-4 4 4 4" }],
    ],
    "preview": [
      ["path", { d: "M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6S2.5 12 2.5 12Z" }],
      ["circle", { cx: "12", cy: "12", r: "3" }],
    ],
    "open-external": [
      ["path", { d: "M14 4h6v6" }],
      ["path", { d: "m20 4-9 9" }],
      ["path", { d: "M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5" }],
    ],
    "show-in-folder": [
      ["path", { d: "M3 8a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" }],
      ["path", { d: "M18 3v4M16 5h4" }],
    ],
    "save-as": [
      ["path", { d: "M6 3h8l4 4v14H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" }],
      ["path", { d: "M14 3v5h4" }],
      ["path", { d: "M11 11v6m-3-3 3 3 3-3" }],
    ],
    "wrap": [
      ["path", { d: "M4 5h16M4 10h11a4 4 0 0 1 0 8h-3m3-3-3 3 3 3M4 15h5" }],
    ],
    "file": [
      ["path", { d: "M6 3h8l4 4v14H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" }],
      ["path", { d: "M14 3v5h4" }],
    ],
    "link": [
      ["path", { d: "m9.5 14.5 5-5" }],
      ["path", { d: "M8 16H6.5a4.5 4.5 0 0 1 0-9H10" }],
      ["path", { d: "M16 8h1.5a4.5 4.5 0 0 1 0 9H14" }],
    ],
    "code": [
      ["path", { d: "m9 7-5 5 5 5M15 7l5 5-5 5" }],
    ],
    "add": [
      ["path", { d: "M12 5v14M5 12h14" }],
    ],
    "remove": [
      ["path", { d: "M5 12h14" }],
    ],
    "close": [
      ["path", { d: "m6 6 12 12M18 6 6 18" }],
    ],
    "star": [
      ["path", { d: "m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z" }],
    ],
    "star-filled": [
      ["path", { d: "m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z", fill: "currentColor" }],
    ],
    "find-previous": [
      ["path", { d: "m6 14 6-6 6 6" }],
    ],
    "find-next": [
      ["path", { d: "m6 10 6 6 6-6" }],
    ],
    "browser": [
      ["circle", { cx: "12", cy: "12", r: "9" }],
      ["path", { d: "M3 12h18M12 3a14.5 14.5 0 0 1 0 18M12 3a14.5 14.5 0 0 0 0 18" }],
    ],
    "back": [
      ["path", { d: "m14.5 5-7 7 7 7" }],
    ],
    "forward": [
      ["path", { d: "m9.5 5 7 7-7 7" }],
    ],
    "reload": [
      ["path", { d: "M20 7v5h-5" }],
      ["path", { d: "M18.4 16a8 8 0 1 1 .8-7.5L20 12" }],
    ],
    "lock": [
      ["rect", { x: "5", y: "10", width: "14", height: "10", rx: "2" }],
      ["path", { d: "M8 10V7a4 4 0 0 1 8 0v3" }],
      ["circle", { cx: "12", cy: "15", r: "1" }],
    ],
  });

  const RTL_MIRRORED = new Set([
    "open-external",
    "pin-to-canvas",
    "quote",
    "wrap",
    "handoff",
    "takeover",
    "back",
    "forward",
  ]);
  const NAMES = Object.freeze(Object.keys(ICONS));

  function iconName(value) {
    return String(value || "").trim().toLowerCase();
  }

  function has(name) {
    return Object.prototype.hasOwnProperty.call(ICONS, iconName(name));
  }

  function create(name, options = {}) {
    const normalized = iconName(name);
    if (!has(normalized)) throw new RangeError(`Unknown Workbench icon: ${normalized || "(empty)"}`);
    if (!root.document || typeof root.document.createElementNS !== "function") {
      throw new Error("Workbench icon registry requires an SVG-capable document");
    }

    const requestedSize = iconName(options.size || "default");
    const size = STANDARD_SIZES.has(requestedSize) ? requestedSize : "default";
    const svg = root.document.createElementNS(SVG_NS, "svg");
    const classNames = ["ui-icon", `ui-icon--${size}`];
    if (options.className) classNames.push(String(options.className).trim());
    svg.setAttribute("class", classNames.filter(Boolean).join(" "));
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.9");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("data-icon", normalized);
    if (RTL_MIRRORED.has(normalized)) svg.setAttribute("data-rtl-mirror", "true");

    const label = String(options.label || "").trim();
    if (label) {
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", label);
      const title = root.document.createElementNS(SVG_NS, "title");
      title.textContent = label;
      svg.appendChild(title);
    } else {
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
    }

    ICONS[normalized].forEach(([tagName, attributes]) => {
      const shape = root.document.createElementNS(SVG_NS, tagName);
      Object.entries(attributes).forEach(([attribute, value]) => {
        shape.setAttribute(attribute, value);
      });
      svg.appendChild(shape);
    });
    return svg;
  }

  function mount(target, name, options = {}) {
    if (!target || typeof target.appendChild !== "function") {
      throw new TypeError("Workbench icon target must be a DOM element");
    }
    const icon = create(name, options);
    if (options.replace !== false && typeof target.replaceChildren === "function") {
      target.replaceChildren(icon);
    } else {
      target.appendChild(icon);
    }
    return icon;
  }

  root.WorkbenchIcons = Object.freeze({
    schemaVersion: 1,
    names: NAMES,
    has,
    create,
    mount,
  });
})(window);
