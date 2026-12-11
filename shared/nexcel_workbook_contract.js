/**
 * Canonical runtime boundary for the Kasumi Nexcel Workbook Contract v1.
 *
 * The normative schema and contract documentation live under
 * kasumi/contracts/nexcel-workbook/v1.  This dependency-free module is shared
 * by Kasumi and the Workbench server so the persistence boundary does not grow
 * a second, competing workbook schema.
 */

export const NEXCEL_WORKBOOK_CONTRACT_VERSION = "1.0.0";

export const NEXCEL_WORKBOOK_LIMITS = Object.freeze({
  payloadBytes: 64 * 1024 * 1024,
  worksheets: 256,
  fieldsPerWorksheet: 16_384,
  rowsPerWorksheet: 1_048_576,
  cells: 1_000_000,
  formulas: 250_000,
  merges: 100_000,
  drawings: 25_000,
  styles: 25_000,
  diagnostics: 500,
  nameCharacters: 240,
  formulaCharacters: 32_768,
  textCharacters: 1_048_576,
  extensionBytes: 1_048_576,
});

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const IDS = Object.freeze({
  wbk: new RegExp(`^wbk_${UUID}$`, "u"),
  wks: new RegExp(`^wks_${UUID}$`, "u"),
  tbl: new RegExp(`^tbl_${UUID}$`, "u"),
  row: new RegExp(`^row_${UUID}$`, "u"),
  fld: new RegExp(`^fld_${UUID}$`, "u"),
  mrg: new RegExp(`^mrg_${UUID}$`, "u"),
  drw: new RegExp(`^drw_${UUID}$`, "u"),
  sty: new RegExp(`^sty_${UUID}$`, "u"),
  diag: new RegExp(`^diag_${UUID}$`, "u"),
});
const MIME_TYPES = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel.sheet.macroEnabled.12",
  "application/vnd.ms-excel",
]);
const WORKBOOK_KEYS = new Set([
  "contract_version",
  "workbook_id",
  "active_worksheet_id",
  "source_format",
  "calculation",
  "styles",
  "worksheets",
  "import_report",
  "extensions",
]);
const WORKSHEET_KEYS = new Set([
  "worksheet_id",
  "source_sheet_id",
  "name",
  "position",
  "kind",
  "visibility",
  "review_exposure",
  "table",
  "merged_ranges",
  "drawings",
  "diagnostic_ids",
  "extensions",
]);
const TABLE_KEYS = new Set(["stable_id", "model", "fields", "rows", "extensions"]);
const FIELD_KEYS = new Set([
  "id",
  "stable_id",
  "name",
  "type",
  "order",
  "primary",
  "readOnly",
  "source_column",
  "numberDecimalPlaces",
  "numberNegative",
  "dateFormat",
  "dateIncludeTime",
  "selectOptions",
  "width",
  "hidden",
  "style_ref",
  "extensions",
]);
const ROW_KEYS = new Set([
  "id",
  "stable_id",
  "source_row",
  "order",
  "generated_by_target_id",
  "height",
  "hidden",
  "cells",
  "extensions",
]);
const CELL_KEYS = new Set([
  "kind",
  "address",
  "value_type",
  "value",
  "formula",
  "cached_value",
  "cache_status",
  "style_ref",
  "extensions",
]);
const MERGE_KEYS = new Set(["range_id", "source_a1", "start", "end"]);
const ENDPOINT_KEYS = new Set(["row_id", "field_id"]);
const DRAWING_KEYS = new Set(["drawing_id", "kind", "anchor", "fidelity", "relationship_type"]);
const STYLE_KEYS = new Set(["style_id", "number_format", "horizontal_alignment", "vertical_alignment", "font", "fill", "border", "wrap_text"]);
const FONT_KEYS = new Set(["name", "size", "bold", "italic", "underline", "strike", "color"]);
const FILL_KEYS = new Set(["pattern", "foreground", "background"]);
const BORDER_KEYS = new Set(["left", "right", "top", "bottom", "diagonal"]);
const BORDER_SIDE_KEYS = new Set(["style", "color"]);
const VALUE_TYPES = new Set(["text", "number", "date", "boolean", "error", "blank"]);
const VISIBILITIES = new Set(["visible", "hidden", "very_hidden"]);
const CACHE_STATUSES = new Set(["source_cached", "missing", "stale", "invalidated"]);
const FORBIDDEN_ACTIVE_KEYS = new Set([
  "vba",
  "vbaproject",
  "macro",
  "script",
  "executable",
  "activex",
  "ole",
  "embeddedobject",
  "command",
  "password",
  "credential",
  "secret",
  "token",
]);

function isObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function pointerSegment(value) {
  return String(value).replaceAll("~", "~0").replaceAll("/", "~1");
}

function makeCollector() {
  const report = {
    diagnostics: [],
    truncated: false,
    add(code, severity, message, jsonPointer = "") {
      if (report.diagnostics.length >= NEXCEL_WORKBOOK_LIMITS.diagnostics) {
        report.truncated = true;
        return;
      }
      report.diagnostics.push({
        code,
        severity,
        message,
        ...(jsonPointer ? { json_pointer: jsonPointer } : {}),
      });
    },
  };
  return report;
}

function unknownKeys(value, allowed, pointer, report) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      report.add(
        "nexcel.schema.unknown_property",
        "error",
        `Unknown core property: ${key}`,
        `${pointer}/${pointerSegment(key)}`,
      );
    }
  }
}

function required(value, keys, pointer, report) {
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) {
      report.add(
        "nexcel.schema.required",
        "error",
        `Required property is missing: ${key}`,
        pointer,
      );
    }
  }
}

function validId(value, prefix, pointer, report) {
  if (typeof value !== "string" || !IDS[prefix].test(value)) {
    report.add(
      "nexcel.schema.invalid_id",
      "error",
      `Expected ${prefix}_ followed by a lowercase UUID.`,
      pointer,
    );
    return false;
  }
  return true;
}

function safeInteger(value, minimum, maximum, pointer, report) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    report.add(
      "nexcel.schema.invalid_integer",
      "error",
      "Integer is outside the workbook contract.",
      pointer,
    );
    return false;
  }
  return true;
}

function finiteNumber(value, minimum, maximum, pointer, report) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum) {
    report.add("nexcel.schema.invalid_number", "error", "Number is outside the workbook contract.", pointer);
    return false;
  }
  return true;
}

function booleanValue(value, pointer, report) {
  if (typeof value !== "boolean") report.add("nexcel.schema.invalid_boolean", "error", "Expected a boolean.", pointer);
}

function boundedString(value, maximum, pointer, report, minimum = 0) {
  if (typeof value !== "string" || value.length < minimum || value.length > maximum) {
    report.add(
      "nexcel.schema.invalid_string",
      "error",
      "String is outside the workbook contract.",
      pointer,
    );
    return false;
  }
  return true;
}

function finiteScalar(value, valueType, pointer, report) {
  if (valueType === "blank") {
    if (value !== undefined && value !== null) {
      report.add("nexcel.cell.value_invalid", "error", "Blank cells cannot carry a value.", pointer);
      return false;
    }
    return true;
  }
  if (valueType === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      report.add("nexcel.cell.value_invalid", "error", "Expected a finite number.", pointer);
      return false;
    }
    return true;
  }
  if (valueType === "boolean") {
    if (typeof value !== "boolean") {
      report.add("nexcel.cell.value_invalid", "error", "Expected a boolean.", pointer);
      return false;
    }
    return true;
  }
  if (valueType === "date") {
    if (typeof value !== "string" || value.length > 80 || Number.isNaN(Date.parse(value))) {
      report.add("nexcel.cell.value_invalid", "error", "Expected an ISO-compatible date.", pointer);
      return false;
    }
    return true;
  }
  if (typeof value !== "string" || value.length > NEXCEL_WORKBOOK_LIMITS.textCharacters) {
    report.add("nexcel.cell.value_invalid", "error", "Expected bounded text.", pointer);
    return false;
  }
  return true;
}

function validateExtensionValue(value, pointer, report, depth = 0, seen = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) report.add("nexcel.extension.invalid", "error", "Non-finite number.", pointer);
    return;
  }
  if (depth > 8 || !value || typeof value !== "object" || seen.has(value)) {
    report.add("nexcel.extension.invalid", "error", "Extension value is not bounded JSON data.", pointer);
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, index) => validateExtensionValue(item, `${pointer}/${index}`, report, depth + 1, seen));
  } else if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      const normalized = key.toLowerCase().replaceAll(/[-_]/gu, "");
      if (FORBIDDEN_ACTIVE_KEYS.has(normalized)) {
        report.add(
          "nexcel.extension.active_authority_forbidden",
          "error",
          "Extensions cannot carry active-content or credential authority.",
          `${pointer}/${pointerSegment(key)}`,
        );
      }
      validateExtensionValue(item, `${pointer}/${pointerSegment(key)}`, report, depth + 1, seen);
    }
  } else {
    report.add("nexcel.extension.invalid", "error", "Expected a plain JSON object.", pointer);
  }
  seen.delete(value);
}

function validateExtensions(value, pointer, report) {
  if (!isObject(value)) {
    report.add("nexcel.extension.invalid", "error", "extensions must be an object.", pointer);
    return;
  }
  let encoded = "";
  try {
    encoded = JSON.stringify(value);
  } catch {
    report.add("nexcel.extension.invalid", "error", "extensions must be JSON serializable.", pointer);
    return;
  }
  if (new TextEncoder().encode(encoded).length > NEXCEL_WORKBOOK_LIMITS.extensionBytes) {
    report.add("nexcel.limit_exceeded", "error", "extensions exceed the byte limit.", pointer);
  }
  validateExtensionValue(value, pointer, report);
}

function validateTypedValue(value, pointer, report) {
  if (!isObject(value)) {
    report.add("nexcel.cell.value_invalid", "error", "Cached value must be an object.", pointer);
    return;
  }
  unknownKeys(value, new Set(["value_type", "value"]), pointer, report);
  required(value, ["value_type"], pointer, report);
  if (!VALUE_TYPES.has(value.value_type)) {
    report.add("nexcel.cell.value_invalid", "error", "Unsupported value_type.", `${pointer}/value_type`);
    return;
  }
  finiteScalar(value.value, value.value_type, `${pointer}/value`, report);
}

function validateColor(value, pointer, report) {
  if (typeof value !== "string" || !/^#[0-9A-F]{6}(?:[0-9A-F]{2})?$/u.test(value)) {
    report.add("nexcel.style.color_invalid", "error", "Style colours must be normalized uppercase RGB or ARGB values.", pointer);
  }
}

function validateStyleObject(style, pointer, report) {
  if (!isObject(style)) {
    report.add("nexcel.style.invalid", "error", "Style must be an object.", pointer);
    return false;
  }
  unknownKeys(style, STYLE_KEYS, pointer, report);
  required(style, ["style_id"], pointer, report);
  if (style.number_format !== undefined) boundedString(style.number_format, 240, `${pointer}/number_format`, report, 1);
  if (style.horizontal_alignment !== undefined && !["general", "left", "center", "right", "fill", "justify", "center_continuous", "distributed"].includes(style.horizontal_alignment)) {
    report.add("nexcel.style.alignment_invalid", "error", "Horizontal alignment is invalid.", `${pointer}/horizontal_alignment`);
  }
  if (style.vertical_alignment !== undefined && !["top", "center", "bottom", "justify", "distributed"].includes(style.vertical_alignment)) {
    report.add("nexcel.style.alignment_invalid", "error", "Vertical alignment is invalid.", `${pointer}/vertical_alignment`);
  }
  if (style.wrap_text !== undefined) booleanValue(style.wrap_text, `${pointer}/wrap_text`, report);
  if (style.font !== undefined) {
    if (!isObject(style.font)) report.add("nexcel.style.font_invalid", "error", "Font must be an object.", `${pointer}/font`);
    else {
      unknownKeys(style.font, FONT_KEYS, `${pointer}/font`, report);
      if (style.font.name !== undefined) boundedString(style.font.name, 120, `${pointer}/font/name`, report, 1);
      if (style.font.size !== undefined) finiteNumber(style.font.size, 1, 409, `${pointer}/font/size`, report);
      for (const key of ["bold", "italic", "underline", "strike"]) if (style.font[key] !== undefined) booleanValue(style.font[key], `${pointer}/font/${key}`, report);
      if (style.font.color !== undefined) validateColor(style.font.color, `${pointer}/font/color`, report);
    }
  }
  if (style.fill !== undefined) {
    if (!isObject(style.fill)) report.add("nexcel.style.fill_invalid", "error", "Fill must be an object.", `${pointer}/fill`);
    else {
      unknownKeys(style.fill, FILL_KEYS, `${pointer}/fill`, report);
      if (style.fill.pattern !== undefined) boundedString(style.fill.pattern, 40, `${pointer}/fill/pattern`, report, 1);
      if (style.fill.foreground !== undefined) validateColor(style.fill.foreground, `${pointer}/fill/foreground`, report);
      if (style.fill.background !== undefined) validateColor(style.fill.background, `${pointer}/fill/background`, report);
    }
  }
  if (style.border !== undefined) {
    if (!isObject(style.border)) report.add("nexcel.style.border_invalid", "error", "Border must be an object.", `${pointer}/border`);
    else {
      unknownKeys(style.border, BORDER_KEYS, `${pointer}/border`, report);
      for (const [side, definition] of Object.entries(style.border)) {
        if (!isObject(definition)) report.add("nexcel.style.border_invalid", "error", "Border side must be an object.", `${pointer}/border/${side}`);
        else {
          unknownKeys(definition, BORDER_SIDE_KEYS, `${pointer}/border/${side}`, report);
          if (definition.style !== undefined) boundedString(definition.style, 40, `${pointer}/border/${side}/style`, report, 1);
          if (definition.color !== undefined) validateColor(definition.color, `${pointer}/border/${side}/color`, report);
        }
      }
    }
  }
  return true;
}

function validateCell(cell, pointer, fieldId, expectedAddress, styleIds, counters, report) {
  if (!isObject(cell)) {
    report.add("nexcel.cell.invalid", "error", "Cell must be an object.", pointer);
    return;
  }
  counters.cells += 1;
  unknownKeys(cell, CELL_KEYS, pointer, report);
  required(cell, ["kind", "address"], pointer, report);
  if (typeof cell.address !== "string" || !/^[A-Z]{1,3}[1-9][0-9]{0,6}$/u.test(cell.address)) {
    report.add("nexcel.cell.address_invalid", "error", "Cell address is invalid.", `${pointer}/address`);
  } else if (expectedAddress && cell.address !== expectedAddress) {
    report.add("nexcel.cell.address_mismatch", "error", "Cell address does not match its stable row and field endpoints.", `${pointer}/address`);
  }
  if (cell.style_ref !== undefined && !styleIds.has(cell.style_ref)) {
    report.add("nexcel.reference.dangling_style", "error", "Cell style_ref does not exist.", `${pointer}/style_ref`);
  }
  if (cell.extensions !== undefined) validateExtensions(cell.extensions, `${pointer}/extensions`, report);
  if (cell.kind === "literal") {
    if (!VALUE_TYPES.has(cell.value_type)) {
      report.add("nexcel.cell.value_invalid", "error", "Literal value_type is invalid.", `${pointer}/value_type`);
    } else {
      finiteScalar(cell.value, cell.value_type, `${pointer}/value`, report);
    }
    if (cell.formula !== undefined || cell.cached_value !== undefined || cell.cache_status !== undefined) {
      report.add("nexcel.cell.union_invalid", "error", "Literal cells cannot carry formula state.", pointer);
    }
  } else if (cell.kind === "formula") {
    counters.formulas += 1;
    if (!boundedString(cell.formula, NEXCEL_WORKBOOK_LIMITS.formulaCharacters, `${pointer}/formula`, report, 1)) return;
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(cell.formula)) {
      report.add("nexcel.formula.control_character", "error", "Formula contains a control character.", `${pointer}/formula`);
    }
    if (!CACHE_STATUSES.has(cell.cache_status)) {
      report.add("nexcel.cell.cache_status_invalid", "error", "Formula cache_status is invalid.", `${pointer}/cache_status`);
    }
    if (cell.cached_value !== undefined) validateTypedValue(cell.cached_value, `${pointer}/cached_value`, report);
    if (cell.value !== undefined || cell.value_type !== undefined) {
      report.add("nexcel.cell.union_invalid", "error", "Formula cells use cached_value, not literal value fields.", pointer);
    }
  } else {
    report.add("nexcel.cell.kind_invalid", "error", "Cell kind must be literal or formula.", `${pointer}/kind`);
  }
  if (!IDS.fld.test(fieldId)) {
    report.add("nexcel.schema.invalid_id", "error", "Cell key must be a field stable ID.", pointer);
  }
}

function endpoint(value, pointer, rowIds, fieldIds, report, danglingCode = "nexcel.reference.dangling_merge") {
  if (!isObject(value)) {
    report.add("nexcel.merge.endpoint_invalid", "error", "Merge endpoint must be an object.", pointer);
    return false;
  }
  unknownKeys(value, ENDPOINT_KEYS, pointer, report);
  required(value, ["row_id", "field_id"], pointer, report);
  const exists = rowIds.has(value.row_id) && fieldIds.has(value.field_id);
  if (!exists) report.add(danglingCode, "error", "Stable endpoint does not exist.", pointer);
  return exists;
}

function validateWorksheet(value, index, state, counters, report) {
  const pointer = `/workbook/worksheets/${index}`;
  if (!isObject(value)) {
    report.add("nexcel.worksheet.invalid", "error", "Worksheet must be an object.", pointer);
    return;
  }
  unknownKeys(value, WORKSHEET_KEYS, pointer, report);
  required(value, ["worksheet_id", "name", "position", "kind", "visibility", "review_exposure", "table", "merged_ranges", "drawings", "diagnostic_ids"], pointer, report);
  if (validId(value.worksheet_id, "wks", `${pointer}/worksheet_id`, report)) {
    if (state.allIds.has(value.worksheet_id)) report.add("nexcel.identity.duplicate", "error", "Duplicate worksheet ID.", `${pointer}/worksheet_id`);
    state.allIds.add(value.worksheet_id);
    state.worksheetIds.add(value.worksheet_id);
  }
  boundedString(value.name, NEXCEL_WORKBOOK_LIMITS.nameCharacters, `${pointer}/name`, report, 1);
  if (safeInteger(value.position, 0, NEXCEL_WORKBOOK_LIMITS.worksheets - 1, `${pointer}/position`, report)) {
    if (state.positions.has(value.position)) report.add("nexcel.worksheet.position_duplicate", "error", "Worksheet positions must be unique.", `${pointer}/position`);
    state.positions.add(value.position);
  }
  if (value.kind !== "worksheet") report.add("nexcel.worksheet.kind_unsupported", "error", "Only inert worksheet projections are supported.", `${pointer}/kind`);
  if (!VISIBILITIES.has(value.visibility)) report.add("nexcel.worksheet.visibility_invalid", "error", "Worksheet visibility is invalid.", `${pointer}/visibility`);
  if (value.review_exposure !== "shown") report.add("nexcel.worksheet.review_hidden", "error", "All imported worksheets must remain exposed for review.", `${pointer}/review_exposure`);
  if (value.extensions !== undefined) validateExtensions(value.extensions, `${pointer}/extensions`, report);

  const table = value.table;
  if (!isObject(table)) {
    report.add("nexcel.table.invalid", "error", "Worksheet table must be an object.", `${pointer}/table`);
    return;
  }
  unknownKeys(table, TABLE_KEYS, `${pointer}/table`, report);
  required(table, ["stable_id", "model", "fields", "rows"], `${pointer}/table`, report);
  if (validId(table.stable_id, "tbl", `${pointer}/table/stable_id`, report)) {
    if (state.allIds.has(table.stable_id)) report.add("nexcel.identity.duplicate", "error", "Duplicate table ID.", `${pointer}/table/stable_id`);
    state.allIds.add(table.stable_id);
    state.tableIds.add(table.stable_id);
  }
  if (table.model !== "worksheet_grid") report.add("nexcel.table.model_invalid", "error", "Table model must be worksheet_grid.", `${pointer}/table/model`);
  if (table.extensions !== undefined) validateExtensions(table.extensions, `${pointer}/table/extensions`, report);
  if (!Array.isArray(table.fields) || table.fields.length > NEXCEL_WORKBOOK_LIMITS.fieldsPerWorksheet) {
    report.add("nexcel.limit_exceeded", "error", "Worksheet fields exceed the contract.", `${pointer}/table/fields`);
    return;
  }
  if (!Array.isArray(table.rows) || table.rows.length > NEXCEL_WORKBOOK_LIMITS.rowsPerWorksheet) {
    report.add("nexcel.limit_exceeded", "error", "Worksheet rows exceed the contract.", `${pointer}/table/rows`);
    return;
  }
  const fieldIds = new Set();
  const fieldSourceColumns = new Map();
  const fieldNumericIds = new Set();
  for (const [fieldIndex, field] of table.fields.entries()) {
    const fieldPointer = `${pointer}/table/fields/${fieldIndex}`;
    if (!isObject(field)) {
      report.add("nexcel.field.invalid", "error", "Field must be an object.", fieldPointer);
      continue;
    }
    unknownKeys(field, FIELD_KEYS, fieldPointer, report);
    required(field, ["id", "stable_id", "name", "type", "order", "primary", "readOnly", "source_column"], fieldPointer, report);
    safeInteger(field.id, 1, NEXCEL_WORKBOOK_LIMITS.fieldsPerWorksheet, `${fieldPointer}/id`, report);
    safeInteger(field.source_column, 1, NEXCEL_WORKBOOK_LIMITS.fieldsPerWorksheet, `${fieldPointer}/source_column`, report);
    boundedString(field.name, NEXCEL_WORKBOOK_LIMITS.nameCharacters, `${fieldPointer}/name`, report);
    boundedString(field.type, 80, `${fieldPointer}/type`, report, 1);
    safeInteger(field.order, 0, NEXCEL_WORKBOOK_LIMITS.fieldsPerWorksheet, `${fieldPointer}/order`, report);
    booleanValue(field.primary, `${fieldPointer}/primary`, report);
    booleanValue(field.readOnly, `${fieldPointer}/readOnly`, report);
    if (field.width !== undefined) finiteNumber(field.width, 0, 2_000, `${fieldPointer}/width`, report);
    if (field.hidden !== undefined) booleanValue(field.hidden, `${fieldPointer}/hidden`, report);
    if (fieldNumericIds.has(field.id)) report.add("nexcel.identity.duplicate", "error", "Duplicate numeric field ID.", `${fieldPointer}/id`);
    fieldNumericIds.add(field.id);
    if (validId(field.stable_id, "fld", `${fieldPointer}/stable_id`, report)) {
      if (state.allIds.has(field.stable_id)) report.add("nexcel.identity.duplicate", "error", "Duplicate field ID.", `${fieldPointer}/stable_id`);
      state.allIds.add(field.stable_id);
      fieldIds.add(field.stable_id);
      if (Number.isSafeInteger(field.source_column)) fieldSourceColumns.set(field.stable_id, field.source_column);
    }
    if (field.style_ref !== undefined && !state.styleIds.has(field.style_ref)) report.add("nexcel.reference.dangling_style", "error", "Field style_ref does not exist.", `${fieldPointer}/style_ref`);
    if (field.extensions !== undefined) validateExtensions(field.extensions, `${fieldPointer}/extensions`, report);
  }
  const rowIds = new Set();
  const rowNumericIds = new Set();
  for (const [rowIndex, row] of table.rows.entries()) {
    const rowPointer = `${pointer}/table/rows/${rowIndex}`;
    if (!isObject(row)) {
      report.add("nexcel.row.invalid", "error", "Row must be an object.", rowPointer);
      continue;
    }
    unknownKeys(row, ROW_KEYS, rowPointer, report);
    required(row, ["id", "stable_id", "source_row", "order", "cells"], rowPointer, report);
    safeInteger(row.id, 1, NEXCEL_WORKBOOK_LIMITS.rowsPerWorksheet, `${rowPointer}/id`, report);
    safeInteger(row.source_row, 1, NEXCEL_WORKBOOK_LIMITS.rowsPerWorksheet, `${rowPointer}/source_row`, report);
    boundedString(row.order, 80, `${rowPointer}/order`, report, 1);
    if (row.height !== undefined) finiteNumber(row.height, 0, 2_000, `${rowPointer}/height`, report);
    if (row.hidden !== undefined) booleanValue(row.hidden, `${rowPointer}/hidden`, report);
    if (rowNumericIds.has(row.id)) report.add("nexcel.identity.duplicate", "error", "Duplicate numeric row ID.", `${rowPointer}/id`);
    rowNumericIds.add(row.id);
    if (validId(row.stable_id, "row", `${rowPointer}/stable_id`, report)) {
      if (state.allIds.has(row.stable_id)) report.add("nexcel.identity.duplicate", "error", "Duplicate row ID.", `${rowPointer}/stable_id`);
      state.allIds.add(row.stable_id);
      rowIds.add(row.stable_id);
    }
    if (!isObject(row.cells)) {
      report.add("nexcel.row.cells_invalid", "error", "Row cells must be a sparse object.", `${rowPointer}/cells`);
    } else {
      for (const [fieldId, cell] of Object.entries(row.cells)) {
        if (!fieldIds.has(fieldId)) report.add("nexcel.reference.dangling_cell", "error", "Cell field does not exist.", `${rowPointer}/cells/${pointerSegment(fieldId)}`);
        const sourceColumn = fieldSourceColumns.get(fieldId);
        const expectedAddress = Number.isSafeInteger(sourceColumn) && Number.isSafeInteger(row.source_row)
          ? `${columnName(sourceColumn)}${row.source_row}`
          : null;
        validateCell(cell, `${rowPointer}/cells/${pointerSegment(fieldId)}`, fieldId, expectedAddress, state.styleIds, counters, report);
      }
    }
    if (row.extensions !== undefined) validateExtensions(row.extensions, `${rowPointer}/extensions`, report);
  }
  if (!Array.isArray(value.merged_ranges) || value.merged_ranges.length > NEXCEL_WORKBOOK_LIMITS.merges) {
    report.add("nexcel.limit_exceeded", "error", "Merged ranges exceed the contract.", `${pointer}/merged_ranges`);
  } else {
    const mergeIds = new Set();
    const mergeCells = new Set();
    value.merged_ranges.forEach((merge, mergeIndex) => {
      const mergePointer = `${pointer}/merged_ranges/${mergeIndex}`;
      if (!isObject(merge)) {
        report.add("nexcel.merge.invalid", "error", "Merged range must be an object.", mergePointer);
        return;
      }
      unknownKeys(merge, MERGE_KEYS, mergePointer, report);
      required(merge, ["range_id", "source_a1", "start", "end"], mergePointer, report);
      if (validId(merge.range_id, "mrg", `${mergePointer}/range_id`, report)) {
        if (mergeIds.has(merge.range_id) || state.allIds.has(merge.range_id)) report.add("nexcel.identity.duplicate", "error", "Duplicate merge ID.", `${mergePointer}/range_id`);
        mergeIds.add(merge.range_id);
        state.allIds.add(merge.range_id);
      }
      boundedString(merge.source_a1, 80, `${mergePointer}/source_a1`, report, 1);
      const startOk = endpoint(merge.start, `${mergePointer}/start`, rowIds, fieldIds, report);
      const endOk = endpoint(merge.end, `${mergePointer}/end`, rowIds, fieldIds, report);
      if (startOk && endOk) {
        const fieldOrder = table.fields.map((field) => field.stable_id);
        const rowOrder = table.rows.map((row) => row.stable_id);
        const startRow = rowOrder.indexOf(merge.start.row_id);
        const endRow = rowOrder.indexOf(merge.end.row_id);
        const startField = fieldOrder.indexOf(merge.start.field_id);
        const endField = fieldOrder.indexOf(merge.end.field_id);
        if (startRow > endRow || startField > endField || (startRow === endRow && startField === endField)) {
          report.add("nexcel.merge.range_invalid", "error", "Merged range endpoints are invalid.", mergePointer);
        } else {
          let overlap = false;
          for (let r = startRow; r <= endRow && !overlap; r += 1) {
            for (let c = startField; c <= endField; c += 1) {
              const key = `${r}:${c}`;
              if (mergeCells.has(key)) { overlap = true; break; }
            }
          }
          if (overlap) report.add("nexcel.merge.overlap", "error", "Merged ranges cannot overlap.", mergePointer);
          else for (let r = startRow; r <= endRow; r += 1) for (let c = startField; c <= endField; c += 1) mergeCells.add(`${r}:${c}`);
        }
      }
    });
    counters.merges += value.merged_ranges.length;
  }
  if (!Array.isArray(value.drawings) || value.drawings.length > NEXCEL_WORKBOOK_LIMITS.drawings) {
    report.add("nexcel.limit_exceeded", "error", "Drawings exceed the contract.", `${pointer}/drawings`);
  } else {
    value.drawings.forEach((drawing, drawingIndex) => {
      const drawingPointer = `${pointer}/drawings/${drawingIndex}`;
      if (!isObject(drawing)) {
        report.add("nexcel.drawing.invalid", "error", "Drawing inventory item must be an object.", drawingPointer);
        return;
      }
      unknownKeys(drawing, DRAWING_KEYS, drawingPointer, report);
      required(drawing, ["drawing_id", "kind", "anchor", "fidelity"], drawingPointer, report);
      if (validId(drawing.drawing_id, "drw", `${drawingPointer}/drawing_id`, report)) {
        if (state.allIds.has(drawing.drawing_id)) report.add("nexcel.identity.duplicate", "error", "Duplicate drawing ID.", `${drawingPointer}/drawing_id`);
        state.allIds.add(drawing.drawing_id);
      }
      if (!["drawing", "image", "chart", "shape"].includes(drawing.kind)) report.add("nexcel.drawing.kind_invalid", "error", "Drawing kind is invalid.", `${drawingPointer}/kind`);
      if (drawing.fidelity !== "inventory_only") report.add("nexcel.drawing.fidelity_invalid", "error", "Drawings must remain inventory_only.", `${drawingPointer}/fidelity`);
      if (!isObject(drawing.anchor) || !isObject(drawing.anchor.from)) report.add("nexcel.drawing.anchor_invalid", "error", "Drawing anchor is invalid.", `${drawingPointer}/anchor`);
      else {
        unknownKeys(drawing.anchor, new Set(["from", "to"]), `${drawingPointer}/anchor`, report);
        endpoint(drawing.anchor.from, `${drawingPointer}/anchor/from`, rowIds, fieldIds, report, "nexcel.reference.dangling_drawing");
        if (drawing.anchor.to !== undefined) endpoint(drawing.anchor.to, `${drawingPointer}/anchor/to`, rowIds, fieldIds, report, "nexcel.reference.dangling_drawing");
      }
    });
    counters.drawings += value.drawings.length;
  }
  if (!Array.isArray(value.diagnostic_ids) || value.diagnostic_ids.some((item) => typeof item !== "string" || !IDS.diag.test(item))) {
    report.add("nexcel.diagnostic.reference_invalid", "error", "diagnostic_ids must contain bounded IDs.", `${pointer}/diagnostic_ids`);
  } else {
    for (const diagnosticId of value.diagnostic_ids) state.diagnosticRefs.add(diagnosticId);
  }
}

function validateImportReport(value, pointer, report) {
  if (!isObject(value)) {
    report.add("nexcel.import_report.invalid", "error", "import_report must be an object.", pointer);
    return;
  }
  const allowed = new Set(["diagnostic_version", "status", "source_sha256", "feature_inventory", "diagnostics", "diagnostics_truncated", "source_available"]);
  unknownKeys(value, allowed, pointer, report);
  required(value, ["diagnostic_version", "status", "source_sha256", "feature_inventory", "diagnostics", "diagnostics_truncated"], pointer, report);
  if (value.diagnostic_version !== "1.0.0") report.add("nexcel.import_report.version_invalid", "error", "diagnostic_version must be 1.0.0.", `${pointer}/diagnostic_version`);
  if (!["ready", "review_required", "blocked"].includes(value.status)) report.add("nexcel.import_report.status_invalid", "error", "Import status is invalid.", `${pointer}/status`);
  if (typeof value.source_sha256 !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(value.source_sha256)) report.add("nexcel.import_report.digest_invalid", "error", "Source digest is invalid.", `${pointer}/source_sha256`);
  if (!isObject(value.feature_inventory)) report.add("nexcel.import_report.inventory_invalid", "error", "Feature inventory must be an object.", `${pointer}/feature_inventory`);
  else {
    for (const [key, count] of Object.entries(value.feature_inventory)) {
      if (!/^[a-z][a-z0-9_]{0,79}$/u.test(key) || (typeof count !== "boolean" && (!Number.isSafeInteger(count) || count < 0))) report.add("nexcel.import_report.inventory_invalid", "error", "Feature inventory values must be non-negative integers or booleans.", `${pointer}/feature_inventory/${pointerSegment(key)}`);
    }
  }
  if (value.source_available !== undefined && typeof value.source_available !== "boolean") report.add("nexcel.import_report.source_availability_invalid", "error", "source_available must be a boolean.", `${pointer}/source_available`);
  if (typeof value.diagnostics_truncated !== "boolean") report.add("nexcel.import_report.truncation_invalid", "error", "diagnostics_truncated must be a boolean.", `${pointer}/diagnostics_truncated`);
  if (!Array.isArray(value.diagnostics) || value.diagnostics.length > NEXCEL_WORKBOOK_LIMITS.diagnostics) report.add("nexcel.limit_exceeded", "error", "Diagnostics exceed the contract.", `${pointer}/diagnostics`);
  else value.diagnostics.forEach((diagnostic, index) => {
    const diagnosticPointer = `${pointer}/diagnostics/${index}`;
    if (!isObject(diagnostic)) { report.add("nexcel.diagnostic.invalid", "error", "Diagnostic must be an object.", diagnosticPointer); return; }
    const keys = new Set(["diagnostic_id", "code", "severity", "review_disposition", "scope", "count", "remediation_code"]);
    unknownKeys(diagnostic, keys, diagnosticPointer, report);
    required(diagnostic, ["diagnostic_id", "code", "severity", "review_disposition", "scope"], diagnosticPointer, report);
    validId(diagnostic.diagnostic_id, "diag", `${diagnosticPointer}/diagnostic_id`, report);
    if (typeof diagnostic.code !== "string" || !/^nexcel\.[a-z0-9_.]{1,119}$/u.test(diagnostic.code)) report.add("nexcel.diagnostic.code_invalid", "error", "Diagnostic code is invalid.", `${diagnosticPointer}/code`);
    if (!["info", "warning", "error"].includes(diagnostic.severity)) report.add("nexcel.diagnostic.severity_invalid", "error", "Diagnostic severity is invalid.", `${diagnosticPointer}/severity`);
    if (!["none", "recommended", "required"].includes(diagnostic.review_disposition)) report.add("nexcel.diagnostic.disposition_invalid", "error", "Review disposition is invalid.", `${diagnosticPointer}/review_disposition`);
    if (!isObject(diagnostic.scope) || !["workbook", "worksheet", "range", "cell", "source_part"].includes(diagnostic.scope.kind)) report.add("nexcel.diagnostic.scope_invalid", "error", "Diagnostic scope is invalid.", `${diagnosticPointer}/scope`);
    else {
      unknownKeys(diagnostic.scope, new Set(["kind", "worksheet_id", "source_sheet_id", "source_part_category", "source_a1", "address"]), `${diagnosticPointer}/scope`, report);
      if (diagnostic.scope.worksheet_id !== undefined && !IDS.wks.test(diagnostic.scope.worksheet_id)) report.add("nexcel.diagnostic.scope_invalid", "error", "Diagnostic worksheet_id is invalid.", `${diagnosticPointer}/scope/worksheet_id`);
      if (diagnostic.scope.source_part_category !== undefined) boundedString(diagnostic.scope.source_part_category, 120, `${diagnosticPointer}/scope/source_part_category`, report, 1);
      if (diagnostic.scope.source_a1 !== undefined) boundedString(diagnostic.scope.source_a1, 80, `${diagnosticPointer}/scope/source_a1`, report, 1);
      if (diagnostic.scope.address !== undefined && (typeof diagnostic.scope.address !== "string" || !/^[A-Z]{1,3}[1-9][0-9]{0,6}$/u.test(diagnostic.scope.address))) report.add("nexcel.diagnostic.scope_invalid", "error", "Diagnostic cell address is invalid.", `${diagnosticPointer}/scope/address`);
    }
    if (diagnostic.count !== undefined) safeInteger(diagnostic.count, 0, Number.MAX_SAFE_INTEGER, `${diagnosticPointer}/count`, report);
    if (diagnostic.remediation_code !== undefined) boundedString(diagnostic.remediation_code, 120, `${diagnosticPointer}/remediation_code`, report, 1);
  });
  if (Array.isArray(value.diagnostics)) {
    const expectedStatus = value.diagnostics.some((item) => item?.severity === "error")
      ? "blocked"
      : value.diagnostics.some((item) => item?.review_disposition === "required")
        ? "review_required"
        : "ready";
    if (value.status !== expectedStatus) report.add("nexcel.import_report.status_mismatch", "error", "Import status does not match diagnostics.", `${pointer}/status`);
    if (value.diagnostics_truncated === true && !value.diagnostics.some((item) => item?.code === "nexcel.import.diagnostics_truncated")) report.add("nexcel.import_report.truncation_silent", "error", "Truncated diagnostics require an explicit warning.", `${pointer}/diagnostics_truncated`);
  }
}

export function parseNexcelEnvelope(input) {
  if (typeof input !== "string") return isObject(input) ? input : null;
  try {
    const value = JSON.parse(input);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

export function validateNexcelEnvelope(input) {
  const envelope = parseNexcelEnvelope(input);
  const report = makeCollector();
  if (!envelope) {
    report.add("nexcel.envelope.invalid_json", "error", "Nexcel content must be a JSON object.");
    return { valid: false, writable: false, legacy: false, unsupported: false, diagnostics: report.diagnostics, truncated: report.truncated, envelope: null };
  }
  let encoded;
  try { encoded = JSON.stringify(envelope); } catch { encoded = ""; }
  if (new TextEncoder().encode(encoded).length > NEXCEL_WORKBOOK_LIMITS.payloadBytes) report.add("nexcel.limit_exceeded", "error", "Nexcel envelope exceeds the byte limit.");
  const legacyVersion = envelope.envelope_version === undefined
    || envelope.envelope_version === 0
    || envelope.envelope_version === 1;
  if (legacyVersion) {
    if (envelope.kasumi_type !== undefined && envelope.kasumi_type !== "nexcel") {
      report.add("nexcel.envelope.type_mismatch", "error", "kasumi_type must be nexcel when present.", "/kasumi_type");
    }
    if (!isObject(envelope.table) || !Array.isArray(envelope.table.fields) || !Array.isArray(envelope.table.rows)) report.add("nexcel.legacy.invalid", "error", "Legacy Nexcel table is invalid.", "/table");
    return { valid: report.diagnostics.every((item) => item.severity !== "error"), writable: report.diagnostics.every((item) => item.severity !== "error"), legacy: true, unsupported: false, diagnostics: report.diagnostics, truncated: report.truncated, envelope };
  }
  if (envelope.kasumi_type !== "nexcel") report.add("nexcel.envelope.type_mismatch", "error", "kasumi_type must be nexcel.", "/kasumi_type");
  if (envelope.envelope_version !== 2) {
    report.add("nexcel.contract.unsupported_version", "warning", "Unsupported Nexcel envelope version is preserved read-only.", "/envelope_version");
    return { valid: true, writable: false, legacy: false, unsupported: true, diagnostics: report.diagnostics, truncated: report.truncated, envelope };
  }
  if (!isObject(envelope.workbook)) report.add("nexcel.workbook.invalid", "error", "workbook must be an object.", "/workbook");
  else {
    const workbook = envelope.workbook;
    unknownKeys(workbook, WORKBOOK_KEYS, "/workbook", report);
    required(workbook, ["contract_version", "workbook_id", "active_worksheet_id", "calculation", "styles", "worksheets", "import_report", "extensions"], "/workbook", report);
    if (workbook.contract_version !== NEXCEL_WORKBOOK_CONTRACT_VERSION) {
      const major = typeof workbook.contract_version === "string" ? Number(workbook.contract_version.split(".")[0]) : NaN;
      if (major !== 1) {
        report.add("nexcel.contract.unsupported_version", "warning", "Unsupported Workbook Contract major is preserved read-only.", "/workbook/contract_version");
        return { valid: true, writable: false, legacy: false, unsupported: true, diagnostics: report.diagnostics, truncated: report.truncated, envelope };
      }
      report.add("nexcel.contract.unsupported_minor", "warning", "Newer Workbook Contract minor is preserved read-only.", "/workbook/contract_version");
      return { valid: true, writable: false, legacy: false, unsupported: true, diagnostics: report.diagnostics, truncated: report.truncated, envelope };
    }
    validId(workbook.workbook_id, "wbk", "/workbook/workbook_id", report);
    if (workbook.source_format !== undefined && !MIME_TYPES.has(workbook.source_format)) report.add("nexcel.workbook.source_format_invalid", "error", "source_format is invalid.", "/workbook/source_format");
    if (!isObject(workbook.calculation) || workbook.calculation.mode !== "cached_values_only" || !["1900", "1904"].includes(workbook.calculation.date_system)) report.add("nexcel.workbook.calculation_invalid", "error", "Calculation policy must be cached_values_only.", "/workbook/calculation");
    else {
      unknownKeys(workbook.calculation, new Set(["mode", "date_system", "calculation_chain_present"]), "/workbook/calculation", report);
      if (workbook.calculation.calculation_chain_present !== undefined) booleanValue(workbook.calculation.calculation_chain_present, "/workbook/calculation/calculation_chain_present", report);
    }
    if (!Array.isArray(workbook.styles) || workbook.styles.length > NEXCEL_WORKBOOK_LIMITS.styles) report.add("nexcel.limit_exceeded", "error", "Styles exceed the contract.", "/workbook/styles");
    const styleIds = new Set();
    if (Array.isArray(workbook.styles)) workbook.styles.forEach((style, index) => {
      if (!validateStyleObject(style, `/workbook/styles/${index}`, report) || !validId(style.style_id, "sty", `/workbook/styles/${index}/style_id`, report)) return;
      if (styleIds.has(style.style_id)) report.add("nexcel.identity.duplicate", "error", "Duplicate style ID.", `/workbook/styles/${index}/style_id`);
      styleIds.add(style.style_id);
    });
    if (!Array.isArray(workbook.worksheets) || workbook.worksheets.length < 1 || workbook.worksheets.length > NEXCEL_WORKBOOK_LIMITS.worksheets) report.add("nexcel.limit_exceeded", "error", "Workbook worksheet count is outside the contract.", "/workbook/worksheets");
    const state = { allIds: new Set([workbook.workbook_id]), worksheetIds: new Set(), tableIds: new Set(), positions: new Set(), styleIds, diagnosticRefs: new Set() };
    const counters = { cells: 0, formulas: 0, merges: 0, drawings: 0 };
    if (Array.isArray(workbook.worksheets)) workbook.worksheets.forEach((worksheet, index) => validateWorksheet(worksheet, index, state, counters, report));
    if (!state.worksheetIds.has(workbook.active_worksheet_id)) report.add("nexcel.reference.dangling_active_worksheet", "error", "active_worksheet_id does not exist.", "/workbook/active_worksheet_id");
    if (counters.cells > NEXCEL_WORKBOOK_LIMITS.cells || counters.formulas > NEXCEL_WORKBOOK_LIMITS.formulas) report.add("nexcel.limit_exceeded", "error", "Workbook cell or formula count exceeds the contract.", "/workbook/worksheets");
    validateImportReport(workbook.import_report, "/workbook/import_report", report);
    const diagnosticIds = new Set();
    if (Array.isArray(workbook.import_report?.diagnostics)) {
      for (const [index, diagnostic] of workbook.import_report.diagnostics.entries()) {
        if (!isObject(diagnostic) || typeof diagnostic.diagnostic_id !== "string") continue;
        if (diagnosticIds.has(diagnostic.diagnostic_id)) report.add("nexcel.identity.duplicate", "error", "Duplicate diagnostic ID.", `/workbook/import_report/diagnostics/${index}/diagnostic_id`);
        diagnosticIds.add(diagnostic.diagnostic_id);
      }
    }
    for (const diagnosticId of state.diagnosticRefs) {
      if (!diagnosticIds.has(diagnosticId)) report.add("nexcel.reference.dangling_diagnostic", "error", "Worksheet diagnostic reference does not exist.", "/workbook/worksheets");
    }
    validateExtensions(workbook.extensions, "/workbook/extensions", report);
  }
  const valid = report.diagnostics.every((item) => item.severity !== "error");
  return { valid, writable: valid, legacy: false, unsupported: false, diagnostics: report.diagnostics, truncated: report.truncated, envelope };
}

function hashWords(seed) {
  const words = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
  for (let index = 0; index < seed.length; index += 1) {
    const code = seed.charCodeAt(index);
    for (let word = 0; word < words.length; word += 1) {
      words[word] ^= code + word * 131;
      words[word] = Math.imul(words[word], 0x01000193) >>> 0;
      words[word] ^= words[word] >>> 13;
    }
  }
  return words.map((word) => (word >>> 0).toString(16).padStart(8, "0")).join("");
}

export function deterministicNexcelId(prefix, seed) {
  if (!Object.hasOwn(IDS, prefix)) throw new TypeError("Unsupported Nexcel ID prefix.");
  const hex = hashWords(`${prefix}\u0000${seed}`).slice(0, 32).split("");
  hex[12] = "4";
  hex[16] = ["8", "9", "a", "b"][Number.parseInt(hex[16], 16) % 4];
  const uuid = `${hex.slice(0, 8).join("")}-${hex.slice(8, 12).join("")}-${hex.slice(12, 16).join("")}-${hex.slice(16, 20).join("")}-${hex.slice(20).join("")}`;
  return `${prefix}_${uuid}`;
}

function legacyCell(value, address) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return { kind: "literal", address, value_type: "number", value };
  if (typeof value === "boolean") return { kind: "literal", address, value_type: "boolean", value };
  return { kind: "literal", address, value_type: "text", value: String(value) };
}

function columnName(index) {
  let value = index;
  let output = "";
  while (value > 0) { value -= 1; output = String.fromCharCode(65 + (value % 26)) + output; value = Math.floor(value / 26); }
  return output;
}

export function migrateLegacyNexcelEnvelope(input, { artefactId = "legacy" } = {}) {
  const envelope = parseNexcelEnvelope(input);
  const legacyVersion = envelope?.envelope_version === undefined
    || envelope?.envelope_version === 0
    || envelope?.envelope_version === 1;
  if (
    !envelope
    || !legacyVersion
    || (envelope.kasumi_type !== undefined && envelope.kasumi_type !== "nexcel")
    || !isObject(envelope.table)
  ) return envelope;
  const sourceTable = isObject(envelope.table) ? envelope.table : {};
  const sourceFields = Array.isArray(sourceTable.fields) ? sourceTable.fields : [];
  const sourceRows = Array.isArray(sourceTable.rows) ? sourceTable.rows : [];
  const tableId = typeof sourceTable.stable_id === "string" && IDS.tbl.test(sourceTable.stable_id) ? sourceTable.stable_id : deterministicNexcelId("tbl", `${artefactId}:table:0`);
  const fields = sourceFields.map((field, index) => ({
    ...field,
    id: Number.isSafeInteger(field?.id) && field.id > 0 ? field.id : index + 1,
    stable_id: typeof field?.stable_id === "string" && IDS.fld.test(field.stable_id) ? field.stable_id : deterministicNexcelId("fld", `${artefactId}:field:${index}`),
    name: String(field?.name ?? columnName(index + 1)),
    type: String(field?.type || "text"),
    order: Number.isSafeInteger(field?.order) ? field.order : index + 1,
    primary: Boolean(field?.primary ?? index === 0),
    readOnly: Boolean(field?.readOnly),
    source_column: index + 1,
  }));
  const rows = sourceRows.map((row, index) => {
    const rowId = typeof row?.stable_id === "string" && IDS.row.test(row.stable_id) ? row.stable_id : deterministicNexcelId("row", `${artefactId}:row:${index}`);
    const cells = {};
    fields.forEach((field, fieldIndex) => {
      const value = row?.fields?.[field.id];
      const cell = legacyCell(value, `${columnName(fieldIndex + 1)}${index + 1}`);
      if (cell) cells[field.stable_id] = cell;
    });
    return {
      id: Number.isSafeInteger(row?.id) && row.id > 0 ? row.id : index + 1,
      stable_id: rowId,
      source_row: index + 1,
      order: String(row?.order || `${index + 1}.00000`),
      ...(typeof row?.generated_by_target_id === "string" ? { generated_by_target_id: row.generated_by_target_id } : {}),
      cells,
    };
  });
  const worksheetId = deterministicNexcelId("wks", `${artefactId}:worksheet:0`);
  const workbookId = deterministicNexcelId("wbk", `${artefactId}:workbook`);
  const migrated = {
    ...envelope,
    envelope_version: 2,
    kasumi_type: "nexcel",
    workbook: {
      contract_version: NEXCEL_WORKBOOK_CONTRACT_VERSION,
      workbook_id: workbookId,
      active_worksheet_id: worksheetId,
      calculation: { mode: "cached_values_only", date_system: "1900", calculation_chain_present: false },
      styles: [],
      worksheets: [{
        worksheet_id: worksheetId,
        source_sheet_id: 1,
        name: String(envelope?.document?.title || "Sheet1").slice(0, NEXCEL_WORKBOOK_LIMITS.nameCharacters),
        position: 0,
        kind: "worksheet",
        visibility: "visible",
        review_exposure: "shown",
        table: { stable_id: tableId, model: "worksheet_grid", fields, rows },
        merged_ranges: [],
        drawings: [],
        diagnostic_ids: [],
      }],
      import_report: {
        diagnostic_version: "1.0.0",
        status: "ready",
        source_sha256: `sha256:${"0".repeat(64)}`,
        source_available: false,
        feature_inventory: { worksheet_count: 1, hidden_worksheet_count: 0, formula_count: 0, merged_range_count: 0, drawing_count: 0, vba_project_present: false, external_link_count: 0, activex_count: 0, embedded_object_count: 0 },
        diagnostics: [],
        diagnostics_truncated: false,
      },
      extensions: {},
    },
  };
  delete migrated.table;
  return migrated;
}

export function workbookTables(envelope) {
  if (!isObject(envelope)) return [];
  if (envelope.envelope_version === 2 && Array.isArray(envelope.workbook?.worksheets)) return envelope.workbook.worksheets.map((worksheet) => worksheet?.table).filter(isObject);
  return isObject(envelope.table) ? [envelope.table] : [];
}
