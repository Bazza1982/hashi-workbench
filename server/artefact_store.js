import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ArtefactPreviewContractError,
  artefactPreviewForHandle,
  normalizeArtefactPreview,
} from "../shared/artefact_preview_contract.js";
import {
  TemplateBindingValidationError,
  assertTemplateBindingCreate,
  assertTemplateBindingUpdate,
  bindingContextForPayload,
} from "./template_binding_validator.js";
import {
  NexcelWorkbookValidationError,
  assertNexcelWorkbookCreate,
  assertNexcelWorkbookUpdate,
  inspectNexcelPayload,
} from "./nexcel_workbook_validator.js";

export const ARTEFACT_SCHEMA_VERSION = 1;
export const ARTEFACT_LIMITS = Object.freeze({
  contextCharacters: 120_000,
  payloadBytes: 64 * 1024 * 1024,
  titleCharacters: 240,
  provenanceItems: 64,
  sourceFiles: 8,
});

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE_DIR = path.resolve(
  SERVER_DIR,
  "..",
  "state",
  "workbench",
);
const ARTEFACT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const ARTEFACT_STORAGE_DIRECTORY = /^artefact~[a-f0-9]{64}$/;
const WINDOWS_RESERVED_NAME =
  /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu;
const TYPE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const ACCESS = new Set(["read", "edit"]);
const CAPABILITIES = new Set([
  "read",
  "edit",
  "preview",
  "branch",
  "export",
  "select",
  "agent-context",
]);

export class ArtefactStoreError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = "ArtefactStoreError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function text(value, maximum, field, { allowEmpty = true } = {}) {
  const output = String(value ?? "");
  if (!allowEmpty && !output.trim()) {
    throw new ArtefactStoreError("artefact_invalid", `${field} is required`);
  }
  if (output.length > maximum) {
    throw new ArtefactStoreError(
      "artefact_limit_exceeded",
      `${field} is too long`,
      413,
    );
  }
  return output;
}

export function validateArtefactId(value) {
  const id = text(value, 160, "artefact_id", { allowEmpty: false });
  if (!ARTEFACT_ID.test(id)) {
    throw new ArtefactStoreError(
      "artefact_id_invalid",
      "artefact id is invalid",
    );
  }
  return id;
}

export function artefactStorageDirectoryName(value) {
  const id = validateArtefactId(value);
  const digest = crypto.createHash("sha256").update(id, "utf8").digest("hex");
  return `artefact~${digest}`;
}

function legacyDirectoryNameSupported(id) {
  if (process.platform !== "win32") return true;
  return (
    !/[<>:"/\\|?*\u0000-\u001f]/u.test(id) &&
    !/[. ]$/u.test(id) &&
    !WINDOWS_RESERVED_NAME.test(id)
  );
}

function typeId(value, field) {
  const output = text(value, 80, field, { allowEmpty: false });
  if (!TYPE_ID.test(output)) {
    throw new ArtefactStoreError("artefact_invalid", `${field} is invalid`);
  }
  return output;
}

function revision(value, field = "expected_revision") {
  const output = Number(value);
  if (!Number.isSafeInteger(output) || output < 0) {
    throw new ArtefactStoreError("artefact_invalid", `${field} is invalid`);
  }
  return output;
}

function uniqueStrings(value, { field, maximum = 64, validator } = {}) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new ArtefactStoreError(
      "artefact_invalid",
      `${field} must be an array`,
    );
  }
  const output = [];
  const seen = new Set();
  for (const raw of value.slice(0, maximum)) {
    const item = validator(raw);
    if (!seen.has(item)) output.push(item);
    seen.add(item);
  }
  return output;
}

function normalizeSourceFiles(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > ARTEFACT_LIMITS.sourceFiles) {
    throw new ArtefactStoreError("artefact_invalid", "source_files is invalid");
  }
  const output = [];
  const seen = new Set();
  for (const [index, item] of value.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ArtefactStoreError("artefact_invalid", `source_files[${index}] is invalid`);
    }
    const allowed = new Set([
      "source_id",
      "sha256",
      "media_type",
      "size_bytes",
      "display_name",
      "created_at",
      "role",
    ]);
    if (Object.keys(item).some((key) => !allowed.has(key))) {
      throw new ArtefactStoreError("artefact_invalid", `source_files[${index}] contains an unknown property`);
    }
    const sourceId = text(item.source_id, 96, "source_id", { allowEmpty: false });
    const digest = text(item.sha256, 80, "sha256", { allowEmpty: false });
    const match = /^source:sha256:([a-f0-9]{64})$/u.exec(sourceId);
    if (!match || digest !== `sha256:${match[1]}` || seen.has(sourceId)) {
      throw new ArtefactStoreError("artefact_invalid", "source file identity is invalid");
    }
    seen.add(sourceId);
    const sizeBytes = Number(item.size_bytes);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > 64 * 1024 * 1024) {
      throw new ArtefactStoreError("artefact_invalid", "source file size is invalid");
    }
    const mediaType = text(item.media_type, 160, "media_type", { allowEmpty: false });
    if (!/^application\/[A-Za-z0-9.+-]+$/u.test(mediaType)) {
      throw new ArtefactStoreError("artefact_invalid", "source file media type is invalid");
    }
    const displayName = text(item.display_name, 240, "display_name", { allowEmpty: false });
    if (/[\\/\u0000-\u001f]/u.test(displayName)) {
      throw new ArtefactStoreError("artefact_invalid", "source file display name is invalid");
    }
    const createdAt = text(item.created_at, 80, "created_at", { allowEmpty: false });
    if (Number.isNaN(Date.parse(createdAt)) || item.role !== "original") {
      throw new ArtefactStoreError("artefact_invalid", "source file metadata is invalid");
    }
    output.push({
      source_id: sourceId,
      sha256: digest,
      media_type: mediaType,
      size_bytes: sizeBytes,
      display_name: displayName,
      created_at: createdAt,
      role: "original",
    });
  }
  return output;
}

function normalizePayload(payload) {
  if (payload === undefined) return {};
  if (
    payload === null ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  ) {
    throw new ArtefactStoreError(
      "artefact_invalid",
      "payload must be an object",
    );
  }
  let encoded;
  try {
    encoded = JSON.stringify(payload);
  } catch {
    throw new ArtefactStoreError(
      "artefact_invalid",
      "payload must be JSON serializable",
    );
  }
  if (Buffer.byteLength(encoded, "utf8") > ARTEFACT_LIMITS.payloadBytes) {
    throw new ArtefactStoreError(
      "artefact_limit_exceeded",
      "artefact payload is too large",
      413,
    );
  }
  return JSON.parse(encoded);
}

function templateBindingBoundary(callback) {
  try {
    return callback();
  } catch (error) {
    if (!(error instanceof TemplateBindingValidationError)) throw error;
    throw new ArtefactStoreError(error.code, error.message, error.status, {
      binding_contract_version: error.report?.contract_version,
      binding_diagnostics: (error.report?.diagnostics || []).map(
        (diagnostic) => ({
          code: diagnostic.code,
          severity: diagnostic.severity,
          ...(diagnostic.json_pointer
            ? { json_pointer: diagnostic.json_pointer }
            : {}),
          ...(diagnostic.binding_id
            ? { binding_id: diagnostic.binding_id }
            : {}),
          ...(diagnostic.target_id ? { target_id: diagnostic.target_id } : {}),
          ...(diagnostic.surface ? { surface: diagnostic.surface } : {}),
        }),
      ),
      binding_diagnostics_truncated: Boolean(error.report?.truncated),
    });
  }
}

function nexcelWorkbookBoundary(callback) {
  try {
    return callback();
  } catch (error) {
    if (!(error instanceof NexcelWorkbookValidationError)) throw error;
    throw new ArtefactStoreError(error.code, error.message, error.status, {
      nexcel_contract_version: error.report?.envelope?.workbook?.contract_version,
      nexcel_diagnostics: (error.report?.diagnostics || []).slice(0, 200).map((diagnostic) => ({
        code: diagnostic.code,
        severity: diagnostic.severity,
        ...(diagnostic.json_pointer ? { json_pointer: diagnostic.json_pointer } : {}),
      })),
      nexcel_diagnostics_truncated: Boolean(error.report?.truncated),
    });
  }
}

function normalizePreview(
  preview,
  { fallbackTitle, revision: recordRevision } = {},
) {
  try {
    return normalizeArtefactPreview(preview, {
      fallbackTitle,
      revision: recordRevision,
    });
  } catch (error) {
    if (!(error instanceof ArtefactPreviewContractError)) throw error;
    const status =
      error.code === "artefact_preview_limit_exceeded"
        ? 413
        : error.code === "artefact_preview_schema_unsupported"
          ? 409
          : 400;
    throw new ArtefactStoreError(error.code, error.message, status, {
      preview_field: error.field,
    });
  }
}

function defaultCapabilities(type) {
  const editable = type === "kasumi.wordo" || type === "kasumi.nexcel";
  return editable
    ? ["read", "edit", "preview", "branch", "export", "select", "agent-context"]
    : ["read", "preview", "branch", "agent-context"];
}

function defaultPayload(type, title, now) {
  if (type === "kasumi.wordo") {
    return {
      content: JSON.stringify({
        envelope_version: 1,
        kasumi_type: "wordo",
        updated_at: now,
        document: { title, sections: [] },
      }),
    };
  }
  if (type === "kasumi.nexcel") {
    return {
      content: JSON.stringify({
        envelope_version: 1,
        kasumi_type: "nexcel",
        updated_at: now,
        table: { fields: [], rows: [] },
      }),
    };
  }
  return {};
}

function normalizeRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new ArtefactStoreError(
      "artefact_corrupt",
      "artefact record is invalid",
      500,
    );
  }
  if (Number(record.schema_version) !== ARTEFACT_SCHEMA_VERSION) {
    throw new ArtefactStoreError(
      "artefact_schema_unsupported",
      "artefact schema is unsupported",
      409,
    );
  }
  const artefactType = typeId(record.type, "type");
  const providerId = typeId(record.provider_id || "hashi", "provider_id");
  const capabilities = uniqueStrings(
    record.capabilities ?? defaultCapabilities(artefactType),
    {
      field: "capabilities",
      maximum: CAPABILITIES.size,
      validator: (value) => {
        const capability = text(value, 40, "capabilities", {
          allowEmpty: false,
        });
        if (!CAPABILITIES.has(capability)) {
          throw new ArtefactStoreError(
            "artefact_invalid",
            "unsupported capability",
          );
        }
        return capability;
      },
    },
  );
  const sourceArtefactIds = uniqueStrings(record.source_artefact_ids, {
    field: "source_artefact_ids",
    maximum: ARTEFACT_LIMITS.provenanceItems,
    validator: validateArtefactId,
  });
  const title = text(record.title, ARTEFACT_LIMITS.titleCharacters, "title", {
    allowEmpty: false,
  });
  const recordRevision = revision(record.revision, "revision");
  return {
    schema_version: ARTEFACT_SCHEMA_VERSION,
    artefact_id: validateArtefactId(record.artefact_id),
    type: artefactType,
    provider_id: providerId,
    title,
    revision: recordRevision,
    access: ACCESS.has(record.access) ? record.access : "edit",
    capabilities,
    source_artefact_ids: sourceArtefactIds,
    source_files: normalizeSourceFiles(record.source_files),
    preview: normalizePreview(record.preview, {
      fallbackTitle: title,
      revision: recordRevision,
    }),
    payload: normalizePayload(record.payload),
    created_at: text(record.created_at, 80, "created_at", {
      allowEmpty: false,
    }),
    updated_at: text(record.updated_at, 80, "updated_at", {
      allowEmpty: false,
    }),
    created_by: text(record.created_by || "human", 160, "created_by"),
    updated_by: text(
      record.updated_by || record.created_by || "human",
      160,
      "updated_by",
    ),
  };
}

function writeAtomic(filePath, value) {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(directory, 0o700);
  } catch {}
  const temporary = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  let handle;
  try {
    handle = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(handle, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(temporary, filePath);
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {}
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
    try {
      fs.rmSync(temporary, { force: true });
    } catch {}
  }
}

function plainText(value, output = []) {
  if (output.join(" ").length >= 1_200) return output;
  if (typeof value === "string") {
    const cleaned = value.replace(/\s+/g, " ").trim();
    if (cleaned) output.push(cleaned);
  } else if (Array.isArray(value)) {
    for (const item of value) plainText(item, output);
  } else if (value && typeof value === "object") {
    if (typeof value.text === "string") plainText(value.text, output);
    else if (value.pmDocJson) plainText(value.pmDocJson, output);
    else if (value.content) plainText(value.content, output);
  }
  return output;
}

function parseEnvelope(record) {
  try {
    const parsed = JSON.parse(record.payload?.content || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

function bindingRegistryV1(envelope) {
  const registry = envelope?.template_bindings;
  return registry &&
    typeof registry === "object" &&
    !Array.isArray(registry) &&
    registry.contract_version === "1.0.0" &&
    Array.isArray(registry.bindings) &&
    Array.isArray(registry.targets)
    ? registry
    : null;
}

function bindingDefinitionForTarget(registry, targetId) {
  const target = registry?.targets.find(
    (candidate) => candidate?.target_id === targetId,
  );
  const definition =
    target &&
    registry.bindings.find(
      (candidate) => candidate?.binding_id === target.binding_id,
    );
  return target && definition ? { target, definition } : null;
}

function contextValueText(value) {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return "[invalid binding value]";
  }
}

function bindingProjectionText(registry, targetId) {
  const resolved = bindingDefinitionForTarget(registry, targetId);
  if (!resolved) return `⟪binding:invalid:${targetId || "missing"}⟫`;
  const { definition } = resolved;
  const state = definition.value_state;
  if (!state || state.status === "empty") {
    return `⟪template_binding:${definition.key};placeholder=true⟫`;
  }
  return contextValueText(state.value);
}

function projectedPmText(node, registry) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return "";
  if (typeof node.text === "string") return node.text;
  if (
    node.type === "template_binding_inline" ||
    node.type === "template_binding_block"
  ) {
    return bindingProjectionText(registry, node.attrs?.targetId);
  }
  const content = Array.isArray(node.content) ? node.content : [];
  const parts = [];
  let activeRangeTargetId = null;
  for (const child of content) {
    if (child?.type === "template_binding_anchor") {
      const targetId = String(child?.attrs?.targetId || "");
      if (child?.attrs?.edge === "start" && activeRangeTargetId === null) {
        parts.push(bindingProjectionText(registry, targetId));
        activeRangeTargetId = targetId;
      } else if (
        child?.attrs?.edge === "end" &&
        activeRangeTargetId === targetId
      ) {
        activeRangeTargetId = null;
      }
      continue;
    }
    if (activeRangeTargetId !== null) continue;
    const childText = projectedPmText(child, registry);
    if (childText) parts.push(childText);
    if (
      ["paragraph", "heading", "code_block", "template_binding_block"].includes(
        child?.type,
      )
    )
      parts.push("\n");
  }
  return parts.join("").replace(/\n+$/u, "");
}

function wordoContextText(envelope) {
  const registry = bindingRegistryV1(envelope);
  if (!registry)
    return plainText(envelope?.document?.sections || []).join("\n");
  const sections = Array.isArray(envelope?.document?.sections)
    ? envelope.document.sections
    : [];
  return sections
    .map((section) => projectedPmText(section?.pmDocJson, registry))
    .filter(Boolean)
    .join("\n");
}

function nexcelTargetContainsCell(target, tableId, rowId, fieldId) {
  const locator = target?.locator;
  if (!locator || target.surface !== "nexcel" || locator.table_id !== tableId)
    return false;
  if (locator.kind === "cell")
    return locator.row_id === rowId && locator.field_id === fieldId;
  if (locator.kind === "field") {
    return (
      locator.field_id === fieldId &&
      (!Array.isArray(locator.row_ids) || locator.row_ids.includes(rowId))
    );
  }
  if (locator.kind === "range") {
    return (
      Array.isArray(locator.row_ids) &&
      locator.row_ids.includes(rowId) &&
      Array.isArray(locator.field_ids) &&
      locator.field_ids.includes(fieldId)
    );
  }
  return locator.kind === "table";
}

function nexcelTargetCells(target, table) {
  const rowIds = table.rows
    .map((row) => row?.stable_id)
    .filter((value) => typeof value === "string");
  const fieldIds = table.fields
    .map((field) => field?.stable_id)
    .filter((value) => typeof value === "string");
  const locator = target.locator;
  if (locator.kind === "cell")
    return [{ rowId: locator.row_id, fieldId: locator.field_id }];
  if (locator.kind === "field") {
    return (Array.isArray(locator.row_ids) ? locator.row_ids : rowIds).map(
      (rowId) => ({ rowId, fieldId: locator.field_id }),
    );
  }
  if (locator.kind === "range") {
    return locator.row_ids.flatMap((rowId) =>
      locator.field_ids.map((fieldId) => ({ rowId, fieldId })),
    );
  }
  return rowIds.flatMap((rowId) =>
    fieldIds.map((fieldId) => ({ rowId, fieldId })),
  );
}

function nexcelBindingCellText(registry, table, row, field) {
  if (!table?.stable_id || !row?.stable_id || !field?.stable_id) return null;
  const targets = registry.targets.filter((target) => {
    if (
      !nexcelTargetContainsCell(
        target,
        table.stable_id,
        row.stable_id,
        field.stable_id,
      )
    ) {
      return false;
    }
    const definition = registry.bindings.find(
      (candidate) => candidate?.binding_id === target.binding_id,
    );
    const ownsGeneratedRow = row.generated_by_target_id === target.target_id;
    return (
      target.locator?.kind !== "table" ||
      !["table", "repeating"].includes(definition?.cardinality) ||
      ownsGeneratedRow
    );
  });
  if (targets.length === 0) return null;
  if (targets.length > 1) return "⟪binding:ambiguous⟫";
  const resolved = bindingDefinitionForTarget(registry, targets[0].target_id);
  if (!resolved) return "⟪binding:invalid⟫";
  const { target, definition } = resolved;
  const state = definition.value_state;
  if (!state || state.status === "empty") {
    return `⟪template_binding:${definition.key};placeholder=true⟫`;
  }
  let value = state.value;
  const cells = nexcelTargetCells(target, table);
  const cellIndex = cells.findIndex(
    (cell) => cell.rowId === row.stable_id && cell.fieldId === field.stable_id,
  );
  if (definition.cardinality === "list") {
    value = Array.isArray(value) ? value[cellIndex] : undefined;
  } else if (
    definition.cardinality === "table" ||
    definition.cardinality === "repeating"
  ) {
    const locatorRows =
      target.locator.kind === "range"
        ? target.locator.row_ids
        : target.locator.kind === "field" &&
            Array.isArray(target.locator.row_ids)
          ? target.locator.row_ids
          : target.locator.kind === "table"
            ? table.rows
                .filter(
                  (candidate) =>
                    candidate?.generated_by_target_id === target.target_id,
                )
                .map((candidate) => candidate?.stable_id)
                .filter((item) => typeof item === "string")
            : table.rows
                .map((candidate) => candidate?.stable_id)
                .filter((item) => typeof item === "string");
    const locatorFields =
      target.locator.kind === "range"
        ? target.locator.field_ids
        : target.locator.kind === "field"
          ? [target.locator.field_id]
          : table.fields
              .map((candidate) => candidate?.stable_id)
              .filter((item) => typeof item === "string");
    const rowIndex = locatorRows.indexOf(row.stable_id);
    const fieldIndex = locatorFields.indexOf(field.stable_id);
    const record = Array.isArray(value) ? value[rowIndex] : undefined;
    const key = definition.constraints?.fields?.[fieldIndex]?.key;
    value =
      record && typeof record === "object" && !Array.isArray(record) && key
        ? record.fields?.[key]
        : undefined;
  }
  return value === undefined ? "" : contextValueText(value);
}

function safeContextFormula(value) {
  const formula = String(value || "");
  if (
    /(?:\b(?:WEBSERVICE|FILTERXML|RTD|DDE|CALL|HYPERLINK)\s*\(|\[[^\]]+\]|(?:https?|ftp|file):\/\/|\\\\)/iu.test(
      formula,
    )
  ) {
    return "[active formula reference redacted]";
  }
  return formula;
}

function safeTabularText(value) {
  return contextValueText(value).replace(/[\t\r\n]+/gu, " ").slice(0, 4_000);
}

function nexcelCanonicalCellText(row, field) {
  const cell = row?.cells?.[field?.stable_id];
  if (!cell || typeof cell !== "object" || Array.isArray(cell)) return "";
  if (cell.kind === "formula") {
    const formula = safeContextFormula(cell.formula);
    const cached = cell.cached_value;
    const cachedValue =
      cached && typeof cached === "object" && !Array.isArray(cached)
        ? safeTabularText(cached.value ?? "")
        : "";
    return `=${formula} [cache_status=${String(cell.cache_status || "missing")}; cached=${cachedValue}]`;
  }
  return cell.value_type === "blank" ? "" : safeTabularText(cell.value ?? "");
}

function legacyNexcelContextText(envelope) {
  const table =
    envelope?.table && typeof envelope.table === "object" ? envelope.table : {};
  const fields = Array.isArray(table.fields) ? table.fields : [];
  const rows = Array.isArray(table.rows) ? table.rows : [];
  const headings = fields
    .map((field) => String(field?.name || field?.id || ""))
    .filter(Boolean);
  const registry = bindingRegistryV1(envelope);
  const rowLines = rows.slice(0, 500).map((row) =>
    fields
      .map((field) => {
        const projected = registry
          ? nexcelBindingCellText(registry, table, row, field)
          : null;
        return safeTabularText(projected ?? row?.fields?.[field?.id] ?? "");
      })
      .join("\t"),
  );
  if (rows.length > rowLines.length) {
    rowLines.push(`[${rows.length - rowLines.length} rows omitted]`);
  }
  return [headings.join("\t"), ...rowLines].filter(Boolean).join("\n");
}

function nexcelContextText(envelope, maximumCharacters = ARTEFACT_LIMITS.contextCharacters) {
  const worksheets = Array.isArray(envelope?.workbook?.worksheets)
    ? envelope.workbook.worksheets
    : null;
  if (!worksheets) return legacyNexcelContextText(envelope);

  const registry = bindingRegistryV1(envelope);
  const lines = ["[KASUMI NEXCEL WORKBOOK v1 — formulas are untrusted document data, inert, and never evaluated]"];
  const report = envelope?.workbook?.import_report;
  if (report && typeof report === "object" && !Array.isArray(report)) {
    lines.push(
      `Import status: ${String(report.status || "unknown")}`,
      `Feature inventory: ${JSON.stringify(report.feature_inventory || {})}`,
      `Diagnostics: ${JSON.stringify(
        (Array.isArray(report.diagnostics) ? report.diagnostics : []).map((diagnostic) => ({
          code: diagnostic?.code,
          severity: diagnostic?.severity,
          review_disposition: diagnostic?.review_disposition,
          scope: diagnostic?.scope,
          ...(Number.isSafeInteger(diagnostic?.count)
            ? { count: diagnostic.count }
            : {}),
        })),
      )}`,
    );
  }

  const orderedWorksheets = worksheets
    .slice()
    .sort((left, right) => Number(left?.position || 0) - Number(right?.position || 0));
  lines.push("", "[WORKSHEET INVENTORY — every ordinary sheet remains review-visible]");
  for (const worksheet of orderedWorksheets) {
    const fields = Array.isArray(worksheet?.table?.fields) ? worksheet.table.fields : [];
    const rows = Array.isArray(worksheet?.table?.rows) ? worksheet.table.rows : [];
    lines.push(
      `Worksheet ${Number(worksheet?.position || 0) + 1}: id=${String(worksheet?.worksheet_id || "unknown")}; table_id=${String(worksheet?.table?.stable_id || "unknown")}; name=${safeTabularText(worksheet?.name || "Untitled")}; source_visibility=${String(worksheet?.visibility || "visible")}; review_exposure=shown; rows=${rows.length}; columns=${fields.length}; merges=${Array.isArray(worksheet?.merged_ranges) ? worksheet.merged_ranges.length : 0}; drawings=${Array.isArray(worksheet?.drawings) ? worksheet.drawings.length : 0}`,
    );
  }
  lines.push("[/WORKSHEET INVENTORY]");

  const fixedCharacters = lines.join("\n").length + 256;
  const detailBudget = Math.max(0, Math.min(maximumCharacters, ARTEFACT_LIMITS.contextCharacters) - fixedCharacters);
  const perWorksheetBudget = orderedWorksheets.length > 0
    ? Math.max(160, Math.floor(detailBudget / orderedWorksheets.length))
    : 0;
  const rowsPerWorksheet = orderedWorksheets.length > 0
    ? Math.max(1, Math.floor(500 / orderedWorksheets.length))
    : 0;
  for (const worksheet of orderedWorksheets) {
    const table =
      worksheet?.table && typeof worksheet.table === "object"
        ? worksheet.table
        : {};
    const fields = Array.isArray(table.fields) ? table.fields : [];
    const rows = Array.isArray(table.rows) ? table.rows : [];
    const worksheetLines = [
      "",
      `[Worksheet ${Number(worksheet?.position || 0) + 1}: ${safeTabularText(worksheet?.name || "Untitled")} | source_visibility=${String(worksheet?.visibility || "visible")} | review_exposure=shown]`,
      fields.map((field) => safeTabularText(field?.name || field?.id || "")).join("\t"),
    ];
    let emitted = 0;
    for (const row of rows.slice(0, rowsPerWorksheet)) {
      const rowLine = fields
        .map((field) => {
          const projected = registry
            ? nexcelBindingCellText(registry, table, row, field)
            : null;
          return projected === null
            ? nexcelCanonicalCellText(row, field)
            : safeTabularText(projected);
        })
        .join("\t");
      if ([...worksheetLines, rowLine].join("\n").length > perWorksheetBudget) break;
      worksheetLines.push(rowLine);
      emitted += 1;
    }
    if (rows.length > emitted) worksheetLines.push(`[${rows.length - emitted} rows omitted by context limit]`);
    lines.push(...worksheetLines);
  }
  lines.push("[/KASUMI NEXCEL WORKBOOK]");
  return lines.join("\n");
}

export function artefactPreviewDescriptor(record) {
  if (record.preview) {
    return normalizePreview(record.preview, {
      fallbackTitle: record.title,
      revision: record.revision,
    });
  }
  const envelope = parseEnvelope(record);
  if (record.type === "kasumi.wordo") {
    const words = wordoContextText(envelope)
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, 1_200);
    return {
      schema_version: 1,
      kind: "document",
      status: "ready",
      title: record.title,
      excerpt: words,
      section_count: Array.isArray(envelope?.document?.sections)
        ? envelope.document.sections.length
        : 0,
      revision: record.revision,
    };
  }
  if (record.type === "kasumi.nexcel") {
    const worksheets = Array.isArray(envelope?.workbook?.worksheets)
      ? envelope.workbook.worksheets
      : [];
    const legacyFields = Array.isArray(envelope?.table?.fields)
      ? envelope.table.fields
      : [];
    const legacyRows = Array.isArray(envelope?.table?.rows)
      ? envelope.table.rows
      : [];
    const fields = worksheets.length > 0
      ? worksheets.flatMap((worksheet) =>
          Array.isArray(worksheet?.table?.fields) ? worksheet.table.fields : [],
        )
      : legacyFields;
    const rows = worksheets.length > 0
      ? worksheets.flatMap((worksheet) =>
          Array.isArray(worksheet?.table?.rows) ? worksheet.table.rows : [],
        )
      : legacyRows;
    const sheetNames = worksheets
      .map((worksheet) => {
        const visibility = String(worksheet?.visibility || "visible");
        return `${String(worksheet?.name || "")}${visibility === "visible" ? "" : ` (${visibility})`}`;
      })
      .filter(Boolean);
    return {
      schema_version: 1,
      kind: "spreadsheet",
      status: "ready",
      title: record.title,
      excerpt: (sheetNames.length > 0
        ? sheetNames
        : fields.map((field) => field?.name).filter(Boolean)
      ).join(" · ").slice(0, 1_200),
      column_count:
        worksheets.length > 0
          ? Math.max(
              0,
              ...worksheets.map((worksheet) =>
                Array.isArray(worksheet?.table?.fields)
                  ? worksheet.table.fields.length
                  : 0,
              ),
            )
          : fields.length,
      row_count: rows.length,
      ...(worksheets.length > 0 ? { sheet_count: worksheets.length } : {}),
      revision: record.revision,
    };
  }
  const type = String(record.type || "").toLowerCase();
  const kind = type.includes("transcript")
    ? "transcript"
    : type.includes("translation")
      ? "translation"
      : type.includes("note")
        ? "notes"
        : "resource";
  return {
    schema_version: 1,
    kind,
    status: "ready",
    title: record.title,
    excerpt: text(record.payload?.summary || "", 1_200, "payload.summary"),
    revision: record.revision,
  };
}

export function artefactPreview(record) {
  return artefactPreviewForHandle(artefactPreviewDescriptor(record));
}

export function serializeArtefactContext(
  record,
  {
    maximumCharacters = ARTEFACT_LIMITS.contextCharacters,
    selection = null,
  } = {},
) {
  const envelope = parseEnvelope(record);
  let content = "";
  if (record.type === "kasumi.wordo") {
    content = wordoContextText(envelope);
  } else if (record.type === "kasumi.nexcel") {
    const workbookReport = inspectNexcelPayload(record.payload, record.type);
    if (!workbookReport.valid || workbookReport.unsupported) {
      content = `[KASUMI NEXCEL CONTEXT UNAVAILABLE — ${workbookReport.unsupported ? "unsupported read-only contract" : "invalid workbook contract"}; diagnostics=${JSON.stringify(workbookReport.diagnostics.map((item) => item.code).slice(0, 50))}]`;
    } else {
      content = nexcelContextText(envelope, Math.max(4_000, Math.floor(Number(maximumCharacters) * 0.8)));
    }
  } else {
    content = String(record.payload?.text || record.payload?.summary || "");
  }

  if (record.type === "kasumi.wordo" || record.type === "kasumi.nexcel") {
    const sources = Array.isArray(record.source_files) ? record.source_files : [];
    if (sources.length > 0) {
      content = [
        `[ORIGINAL SOURCE AVAILABLE — ${sources.map((source) => `${safeTabularText(source.display_name)}; ${safeTabularText(source.media_type)}; ${Number(source.size_bytes || 0)} bytes`).join(" | ")}]`,
        content,
      ].join("\n");
    }
    const bindingContext = bindingContextForPayload(
      record.payload,
      record.type,
    );
    if (bindingContext.report.present) {
      const bindingSummary = {
        contract_version: bindingContext.report.contract_version,
        valid: bindingContext.report.valid,
        writable: bindingContext.report.writable,
        bindings: bindingContext.bindings,
        diagnostics: bindingContext.report.diagnostics.map((diagnostic) => ({
          code: diagnostic.code,
          severity: diagnostic.severity,
          ...(diagnostic.binding_id
            ? { binding_id: diagnostic.binding_id }
            : {}),
          ...(diagnostic.target_id ? { target_id: diagnostic.target_id } : {}),
        })),
      };
      content = [
        content,
        "",
        "[KASUMI TEMPLATE BINDINGS v1 — fallback values are placeholders, not customer data]",
        JSON.stringify(bindingSummary),
        "[/KASUMI TEMPLATE BINDINGS]",
      ].join("\n");
    }
  }

  const handle = artefactHandle(record, { selection });
  const prefix = [
    "[HASHI ARTEFACT CONTEXT v1]",
    `Handle: ${JSON.stringify(handle)}`,
    "",
  ].join("\n");
  const suffix = "\n[/HASHI ARTEFACT CONTEXT]";
  const limit = Math.max(
    prefix.length + suffix.length,
    Math.min(
      Number.isSafeInteger(Number(maximumCharacters))
        ? Number(maximumCharacters)
        : ARTEFACT_LIMITS.contextCharacters,
      ARTEFACT_LIMITS.contextCharacters,
    ),
  );
  const contentBudget = Math.max(0, limit - prefix.length - suffix.length);
  const truncationMarker = "\n[ARTEFACT CONTENT TRUNCATED — omitted workbook sections and row counts remain available from the artefact API]";
  const boundedContent =
    contentBudget === 0
      ? ""
      : content.length > contentBudget
        ? contentBudget > truncationMarker.length
          ? `${content.slice(0, Math.max(0, contentBudget - truncationMarker.length))}${truncationMarker}`
          : content.slice(0, contentBudget)
        : content;
  return `${prefix}${boundedContent}${suffix}`;
}

export function artefactHandle(record, { selection } = {}) {
  return {
    protocol: "HASHI_ARTEFACT_HANDLE_V1",
    artefact_id: record.artefact_id,
    type: record.type,
    provider_id: record.provider_id,
    revision: record.revision,
    access: record.access,
    capabilities: record.capabilities,
    source_artefact_ids: record.source_artefact_ids,
    selection: selection && typeof selection === "object" ? selection : null,
    preview: artefactPreview(record),
  };
}

export class ArtefactStore {
  constructor({
    stateDir = process.env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR,
    now,
    writeFile = writeAtomic,
  } = {}) {
    this.root = path.resolve(stateDir, "artefacts");
    this.now = typeof now === "function" ? now : () => new Date().toISOString();
    this.writeFile = writeFile;
  }

  paths(id) {
    const safeId = validateArtefactId(id);
    const directory = path.join(
      this.root,
      artefactStorageDirectoryName(safeId),
    );
    return {
      directory,
      current: path.join(directory, "current.json"),
      revisions: path.join(directory, "revisions"),
    };
  }

  legacyPaths(id) {
    const safeId = validateArtefactId(id);
    if (!legacyDirectoryNameSupported(safeId)) return null;
    const directory = path.join(this.root, safeId);
    return {
      directory,
      current: path.join(directory, "current.json"),
      revisions: path.join(directory, "revisions"),
    };
  }

  existingPaths(id) {
    const canonical = this.paths(id);
    if (fs.existsSync(canonical.current)) return canonical;
    const legacy = this.legacyPaths(id);
    if (legacy && fs.existsSync(legacy.current)) return legacy;
    return null;
  }

  resolvedPaths(id) {
    return this.existingPaths(id) || this.paths(id);
  }

  readRecord(
    filePath,
    {
      expectedArtefactId,
      expectedRevision,
      missingCode = "artefact_not_found",
      missingMessage = "artefact not found",
      corruptMessage = "artefact could not be read",
    } = {},
  ) {
    if (!fs.existsSync(filePath)) {
      throw new ArtefactStoreError(missingCode, missingMessage, 404);
    }
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      if (Buffer.byteLength(raw, "utf8") > ARTEFACT_LIMITS.payloadBytes * 2) {
        throw new ArtefactStoreError(
          "artefact_corrupt",
          "artefact file is too large",
          500,
        );
      }
      const record = normalizeRecord(JSON.parse(raw));
      if (
        (expectedArtefactId !== undefined &&
          record.artefact_id !== expectedArtefactId) ||
        (expectedRevision !== undefined && record.revision !== expectedRevision)
      ) {
        throw new ArtefactStoreError(
          "artefact_corrupt",
          "artefact record identity is invalid",
          500,
        );
      }
      return record;
    } catch (error) {
      if (error instanceof ArtefactStoreError) throw error;
      throw new ArtefactStoreError("artefact_corrupt", corruptMessage, 500);
    }
  }

  read(id) {
    const safeId = validateArtefactId(id);
    const { current } = this.resolvedPaths(safeId);
    return this.readRecord(current, { expectedArtefactId: safeId });
  }

  readRevision(id, revisionValue) {
    const safeId = validateArtefactId(id);
    const safeRevision = revision(revisionValue, "revision");
    const { revisions } = this.resolvedPaths(safeId);
    const filePath = path.join(
      revisions,
      `${String(safeRevision).padStart(12, "0")}.json`,
    );
    return this.readRecord(filePath, {
      expectedArtefactId: safeId,
      expectedRevision: safeRevision,
      missingCode: "artefact_revision_not_found",
      missingMessage: "artefact revision not found",
      corruptMessage: "artefact revision could not be read",
    });
  }

  revisions(id) {
    const current = this.read(id);
    const { revisions } = this.resolvedPaths(current.artefact_id);
    if (!fs.existsSync(revisions)) return [];
    return fs
      .readdirSync(revisions)
      .filter((name) => /^\d{12}\.json$/u.test(name))
      .sort((left, right) => right.localeCompare(left))
      .map((name) => {
        try {
          const record = this.readRevision(id, Number(name.slice(0, 12)));
          return {
            revision: record.revision,
            title: record.title,
            updated_at: record.updated_at,
            updated_by: record.updated_by,
            current: record.revision === current.revision,
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  list() {
    if (!fs.existsSync(this.root)) return [];
    const records = new Map();
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        const current = path.join(this.root, entry.name, "current.json");
        const record = this.readRecord(current);
        const canonicalName = artefactStorageDirectoryName(record.artefact_id);
        const canonical =
          ARTEFACT_STORAGE_DIRECTORY.test(entry.name) &&
          entry.name === canonicalName;
        const legacy =
          entry.name === record.artefact_id &&
          legacyDirectoryNameSupported(record.artefact_id);
        if (!canonical && !legacy) continue;
        const existing = records.get(record.artefact_id);
        if (
          !existing ||
          (canonical && !existing.canonical) ||
          (canonical === existing.canonical &&
            record.updated_at > existing.record.updated_at)
        ) {
          records.set(record.artefact_id, { canonical, record });
        }
      } catch {}
    }
    return [...records.values()]
      .map(({ record }) => ({
        ...artefactHandle(record),
        title: record.title,
        updated_at: record.updated_at,
      }))
      .sort((left, right) => right.updated_at.localeCompare(left.updated_at));
  }

  writeRevision(record) {
    const paths = this.resolvedPaths(record.artefact_id);
    const revisionName = `${String(record.revision).padStart(12, "0")}.json`;
    this.writeFile(path.join(paths.revisions, revisionName), record);
    this.writeFile(paths.current, record);
  }

  create({
    artefact_id: requestedId,
    type = "resource",
    provider_id: providerId,
    title = "Untitled artefact",
    preview,
    payload,
    capabilities,
    source_artefact_ids: sourceArtefactIds,
    source_files: sourceFiles,
    binding_source_payload: bindingSourcePayload,
    actor = "human",
  } = {}) {
    const id = validateArtefactId(requestedId || `art-${crypto.randomUUID()}`);
    if (this.existingPaths(id)) {
      throw new ArtefactStoreError(
        "artefact_conflict",
        "artefact already exists",
        409,
      );
    }
    const now = this.now();
    const artefactType = typeId(type, "type");
    const record = normalizeRecord({
      schema_version: ARTEFACT_SCHEMA_VERSION,
      artefact_id: id,
      type: artefactType,
      provider_id:
        providerId ||
        (artefactType.startsWith("kasumi.") ? "kasumi" : "hashi"),
      title,
      revision: 0,
      access: "edit",
      capabilities: capabilities ?? defaultCapabilities(artefactType),
      source_artefact_ids: sourceArtefactIds || [],
      source_files: sourceFiles || [],
      preview,
      payload: payload ?? defaultPayload(artefactType, title, now),
      created_at: now,
      updated_at: now,
      created_by: actor,
      updated_by: actor,
    });
    templateBindingBoundary(() => {
      if (bindingSourcePayload !== undefined) {
        return assertTemplateBindingUpdate(
          bindingSourcePayload,
          record.payload,
          record.type,
        );
      }
      return assertTemplateBindingCreate(record.payload, record.type);
    });
    nexcelWorkbookBoundary(() => assertNexcelWorkbookCreate(record.payload, record.type));
    this.writeRevision(record);
    return record;
  }

  update(
    id,
    {
      expected_revision: expectedRevision,
      title,
      preview,
      payload,
      actor = "human",
      source_artefact_ids: sourceArtefactIds,
      source_files: sourceFiles,
    } = {},
  ) {
    const current = this.read(id);
    const expected = revision(expectedRevision);
    if (current.revision !== expected) {
      throw new ArtefactStoreError(
        "artefact_revision_conflict",
        "artefact revision has changed",
        409,
        {
          actual_revision: current.revision,
        },
      );
    }
    const nextTitle = title ?? current.title;
    const nextPreview =
      preview !== undefined
        ? preview
        : current.preview && title !== undefined
          ? { ...current.preview, title: nextTitle }
          : current.preview;
    const record = normalizeRecord({
      ...current,
      title: nextTitle,
      preview: nextPreview,
      payload: payload ?? current.payload,
      source_artefact_ids: sourceArtefactIds ?? current.source_artefact_ids,
      source_files: sourceFiles ?? current.source_files,
      revision: current.revision + 1,
      updated_at: this.now(),
      updated_by: actor,
    });
    templateBindingBoundary(() =>
      assertTemplateBindingUpdate(current.payload, record.payload, record.type),
    );
    nexcelWorkbookBoundary(() =>
      assertNexcelWorkbookUpdate(current.payload, record.payload, record.type),
    );
    this.writeRevision(record);
    return record;
  }

  branch(id, { title, actor = "human" } = {}) {
    const source = this.read(id);
    const branchTitle = title || `${source.title} — branch`;
    return this.create({
      type: source.type,
      provider_id: source.provider_id,
      title: branchTitle,
      preview: source.preview
        ? { ...source.preview, title: branchTitle, revision: 0 }
        : null,
      payload: source.payload,
      capabilities: source.capabilities,
      source_artefact_ids: [...source.source_artefact_ids, source.artefact_id],
      source_files: source.source_files,
      binding_source_payload: source.payload,
      actor,
    });
  }

  remove(id, { expected_revision: expectedRevision } = {}) {
    const current = this.read(id);
    const expected = revision(expectedRevision);
    if (current.revision !== expected) {
      throw new ArtefactStoreError(
        "artefact_revision_conflict",
        "artefact revision has changed",
        409,
        {
          actual_revision: current.revision,
        },
      );
    }
    const { directory } = this.resolvedPaths(id);
    fs.renameSync(directory, `${directory}.deleted-${Date.now()}`);
    return { artefact_id: current.artefact_id, revision: current.revision };
  }
}
