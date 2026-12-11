"use strict";

const fs = require("fs");
const path = require("path");

const MAX_EXPORT_BYTES = 10 * 1024 * 1024;
const ALLOWED_SUFFIXES = Object.freeze([
  ".hashi-bluebox.json",
  ".hashibluebox",
  ".hashi-canvas.json",
  ".hashicanvas",
  ".hashiworkflow",
]);

function normalizeSuggestedName(value) {
  const basename = String(value || "bluebox.hashi-bluebox.json")
    .replace(/\\/g, "/")
    .split("/")
    .at(-1)
    .replace(/[<>:"|?*\u0000-\u001f]/g, "-")
    .replace(/^\.+/, "")
    .slice(0, 180);
  const safe = basename || "bluebox.hashi-bluebox.json";
  return ALLOWED_SUFFIXES.some((suffix) => safe.toLowerCase().endsWith(suffix))
    ? safe
    : `${safe}.hashi-bluebox.json`;
}

function exportKind(filename) {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".hashibluebox")) return "protected_bluebox";
  if (lower.endsWith(".hashi-bluebox.json")) return "bluebox";
  if (lower.endsWith(".hashicanvas")) return "protected_canvas";
  if (lower.endsWith(".hashi-canvas.json")) return "canvas";
  if (lower.endsWith(".hashiworkflow")) return "workflow";
  return "unknown";
}

function expectedSuffix(kind) {
  return {
    protected_bluebox: ".hashibluebox",
    bluebox: ".hashi-bluebox.json",
    protected_canvas: ".hashicanvas",
    canvas: ".hashi-canvas.json",
    workflow: ".hashiworkflow",
  }[kind] || ".hashi-bluebox.json";
}

function normalizeDestination(filePath, kind) {
  const destination = path.resolve(filePath);
  const suffix = expectedSuffix(kind);
  const lower = destination.toLowerCase();
  if (lower.endsWith(suffix)) return destination;
  const replaceable = ALLOWED_SUFFIXES.find((candidate) => lower.endsWith(candidate))
    || (lower.endsWith(".json") ? ".json" : "");
  return `${replaceable ? destination.slice(0, -replaceable.length) : destination}${suffix}`;
}

function validateTextPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error_code: "save_payload_invalid" };
  }
  if (typeof payload.text !== "string" || !payload.text) {
    return { ok: false, error_code: "save_payload_empty" };
  }
  const bytes = Buffer.byteLength(payload.text, "utf8");
  if (bytes > MAX_EXPORT_BYTES) {
    return { ok: false, error_code: "save_payload_too_large" };
  }
  const filename = normalizeSuggestedName(payload.filename);
  return { ok: true, filename, bytes, kind: exportKind(filename) };
}

async function saveWorkbenchTextFile(payload, {
  parentWindow,
  electronDialog,
  fsImpl = fs,
} = {}) {
  const validated = validateTextPayload(payload);
  if (!validated.ok) return validated;
  const selected = await electronDialog.showSaveDialog(parentWindow, {
    title: "Save HASHI package",
    defaultPath: validated.filename,
    buttonLabel: "Save",
    filters: [
      { name: "HASHI package", extensions: ["json", "hashibluebox", "hashicanvas", "hashiworkflow"] },
    ],
    properties: ["showOverwriteConfirmation", "dontAddToRecent"],
  });
  if (selected.canceled || !selected.filePath) {
    return { ok: true, canceled: true, kind: validated.kind, bytes: validated.bytes };
  }
  const destination = normalizeDestination(selected.filePath, validated.kind);
  fsImpl.writeFileSync(destination, payload.text, { encoding: "utf8", flag: "w" });
  return {
    ok: true,
    canceled: false,
    filename: path.basename(destination),
    kind: validated.kind,
    bytes: validated.bytes,
  };
}

module.exports = {
  ALLOWED_SUFFIXES,
  MAX_EXPORT_BYTES,
  normalizeSuggestedName,
  normalizeDestination,
  saveWorkbenchTextFile,
  validateTextPayload,
};
