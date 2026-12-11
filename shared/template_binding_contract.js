import crypto from "node:crypto";

export const TEMPLATE_BINDING_CONTRACT_VERSION = "1.0.0";
export const TEMPLATE_BINDING_LIMITS = Object.freeze({
  registryBytes: 8 * 1024 * 1024,
  bindings: 2_000,
  targets: 10_000,
  targetsPerBinding: 1_000,
  keyCharacters: 128,
  labelCharacters: 200,
  descriptionCharacters: 2_000,
  scalarTextCharacters: 256 * 1024,
  listItems: 10_000,
  structuredRows: 10_000,
  structuredCells: 100_000,
  extensionDepth: 8,
  diagnostics: 200,
});

const UUID_V4 =
  "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const IDS = Object.freeze({
  tbr: new RegExp(`^tbr_${UUID_V4}$`, "u"),
  bnd: new RegExp(`^bnd_${UUID_V4}$`, "u"),
  tgt: new RegExp(`^tgt_${UUID_V4}$`, "u"),
  wbn: new RegExp(`^wbn_${UUID_V4}$`, "u"),
  tbl: new RegExp(`^tbl_${UUID_V4}$`, "u"),
  row: new RegExp(`^row_${UUID_V4}$`, "u"),
  fld: new RegExp(`^fld_${UUID_V4}$`, "u"),
});
const KEY = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){0,7}$/u;
const SEMANTIC_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/u;
const PROVIDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u;
const EXTENSION_KEY = /^[a-z][a-z0-9_-]{0,31}(?:\.[a-z][a-z0-9_-]{0,31})+$/u;
const EXTENDED_TYPE = /^x-[a-z][a-z0-9_-]{0,31}\.[a-z][a-z0-9_-]{0,39}$/u;
const ISO_DATE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u;
const ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const CORE_TYPES = new Set([
  "text",
  "number",
  "date",
  "boolean",
  "email",
  "choice",
  "record",
]);
const CARDINALITIES = new Set(["scalar", "list", "table", "repeating"]);
const SURFACES = new Set(["wordo", "nexcel"]);
const RESERVED = new Set(["__proto__", "prototype", "constructor"]);
const FORBIDDEN_EXTENSION_AUTHORITY = new Set([
  "apikey",
  "callback",
  "code",
  "command",
  "credential",
  "credentials",
  "endpoint",
  "executable",
  "expression",
  "fetch",
  "formula",
  "macro",
  "network",
  "password",
  "regex",
  "regexp",
  "script",
  "secret",
  "token",
  "uri",
  "url",
]);
const REGISTRY_KEYS = new Set([
  "contract_version",
  "registry_id",
  "bindings",
  "targets",
  "extensions",
]);
const BINDING_KEYS = new Set([
  "binding_id",
  "key",
  "label",
  "description",
  "value_type",
  "cardinality",
  "required",
  "default_value",
  "fallback_value",
  "formatting",
  "constraints",
  "source_ref",
  "value_state",
  "extensions",
]);
const TARGET_KEYS = new Set([
  "target_id",
  "binding_id",
  "surface",
  "locator",
  "formatting",
  "extensions",
]);
const CONSTRAINT_KEYS = new Set([
  "min_length",
  "max_length",
  "minimum",
  "maximum",
  "min_items",
  "max_items",
  "min_rows",
  "max_rows",
  "choices",
  "fields",
]);
const FORMATTING_KEYS = new Set([
  "locale",
  "date_style",
  "number_style",
  "currency",
  "precision",
  "prefix",
  "suffix",
]);

function plainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function pointerSegment(value) {
  return String(value).replaceAll("~", "~0").replaceAll("/", "~1");
}

function collector() {
  const output = {
    diagnostics: [],
    truncated: false,
    add(code, severity, message, jsonPointer, identifiers = {}) {
      if (output.diagnostics.length >= TEMPLATE_BINDING_LIMITS.diagnostics) {
        output.truncated = true;
        return;
      }
      output.diagnostics.push({
        code,
        severity,
        message,
        ...(jsonPointer ? { json_pointer: jsonPointer } : {}),
        ...identifiers,
      });
    },
  };
  return output;
}

function unknownProperties(value, allowed, pointer, report) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      report.add(
        "binding.schema_invalid",
        "error",
        `Unknown property: ${key}`,
        `${pointer}/${pointerSegment(key)}`,
      );
    }
  }
}

function required(value, names, pointer, report) {
  for (const name of names) {
    if (!Object.hasOwn(value, name)) {
      report.add(
        "binding.schema_invalid",
        "error",
        `Required property is missing: ${name}`,
        pointer,
      );
    }
  }
}

function boundedString(
  value,
  maximum,
  pointer,
  report,
  { minimum = 0, pattern } = {},
) {
  if (typeof value !== "string") {
    report.add(
      "binding.schema_invalid",
      "error",
      "Expected a string.",
      pointer,
    );
    return false;
  }
  if (
    value.length < minimum ||
    value.length > maximum ||
    (pattern && !pattern.test(value))
  ) {
    report.add(
      "binding.schema_invalid",
      "error",
      "String value is outside the contract.",
      pointer,
    );
    return false;
  }
  return true;
}

function id(value, prefix, pointer, report) {
  if (typeof value !== "string" || !IDS[prefix].test(value)) {
    report.add(
      "binding.schema_invalid",
      "error",
      `Expected ${prefix}_ followed by a lowercase UUID v4.`,
      pointer,
    );
    return false;
  }
  return true;
}

function integer(value, minimum, maximum, pointer, report) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    report.add(
      "binding.schema_invalid",
      "error",
      "Expected an integer within the contract limits.",
      pointer,
    );
    return false;
  }
  return true;
}

function jsonData(
  value,
  pointer,
  report,
  depth = 0,
  seen = new Set(),
  inertExtension = false,
) {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return true;
  if (typeof value === "number") {
    if (Number.isFinite(value)) return true;
    report.add(
      "binding.schema_invalid",
      "error",
      "JSON numbers must be finite.",
      pointer,
    );
    return false;
  }
  if (depth > TEMPLATE_BINDING_LIMITS.extensionDepth) {
    report.add(
      "binding.limit_exceeded",
      "error",
      "JSON value exceeds the nesting limit.",
      pointer,
    );
    return false;
  }
  if (!value || typeof value !== "object") {
    report.add(
      "binding.schema_invalid",
      "error",
      "Value is not JSON data.",
      pointer,
    );
    return false;
  }
  if (seen.has(value)) {
    report.add(
      "binding.schema_invalid",
      "error",
      "Cyclic values are not permitted.",
      pointer,
    );
    return false;
  }
  seen.add(value);
  let valid = true;
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      if (
        !jsonData(
          item,
          `${pointer}/${index}`,
          report,
          depth + 1,
          seen,
          inertExtension,
        )
      )
        valid = false;
    });
  } else if (plainObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (RESERVED.has(key)) {
        report.add(
          "binding.schema_invalid",
          "error",
          "Prototype-polluting keys are not permitted.",
          `${pointer}/${pointerSegment(key)}`,
        );
        valid = false;
      }
      if (
        inertExtension &&
        FORBIDDEN_EXTENSION_AUTHORITY.has(
          key.toLowerCase().replace(/[-_]/gu, ""),
        )
      ) {
        report.add(
          "binding.extension_authority_forbidden",
          "error",
          "Extensions cannot declare executable, network, or credential authority.",
          `${pointer}/${pointerSegment(key)}`,
        );
        valid = false;
      }
      if (
        !jsonData(
          item,
          `${pointer}/${pointerSegment(key)}`,
          report,
          depth + 1,
          seen,
          inertExtension,
        )
      )
        valid = false;
    }
  } else {
    report.add(
      "binding.schema_invalid",
      "error",
      "Expected a plain JSON object.",
      pointer,
    );
    valid = false;
  }
  seen.delete(value);
  return valid;
}

function extensions(value, pointer, report) {
  if (!plainObject(value)) {
    report.add(
      "binding.schema_invalid",
      "error",
      "extensions must be an object.",
      pointer,
    );
    return;
  }
  if (Object.keys(value).length > 64) {
    report.add(
      "binding.limit_exceeded",
      "error",
      "extensions contains too many properties.",
      pointer,
    );
  }
  for (const [key, item] of Object.entries(value)) {
    if (
      key.length > 96 ||
      !EXTENSION_KEY.test(key) ||
      key.split(".").some((segment) => RESERVED.has(segment)) ||
      key
        .split(".")
        .some((segment) =>
          FORBIDDEN_EXTENSION_AUTHORITY.has(
            segment.toLowerCase().replace(/[-_]/gu, ""),
          ),
        )
    ) {
      report.add(
        "binding.schema_invalid",
        "error",
        "Extension keys must be safe, namespaced identifiers.",
        `${pointer}/${pointerSegment(key)}`,
      );
    }
    jsonData(
      item,
      `${pointer}/${pointerSegment(key)}`,
      report,
      0,
      new Set(),
      true,
    );
  }
}

function formatting(value, pointer, report) {
  if (!plainObject(value)) {
    report.add(
      "binding.schema_invalid",
      "error",
      "formatting must be an object.",
      pointer,
    );
    return;
  }
  unknownProperties(value, FORMATTING_KEYS, pointer, report);
  if (value.locale !== undefined)
    boundedString(value.locale, 35, `${pointer}/locale`, report, {
      minimum: 2,
      pattern: /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/u,
    });
  if (
    value.date_style !== undefined &&
    !["iso", "short", "medium", "long"].includes(value.date_style)
  )
    report.add(
      "binding.schema_invalid",
      "error",
      "Unsupported date style.",
      `${pointer}/date_style`,
    );
  if (
    value.number_style !== undefined &&
    !["decimal", "currency", "percent"].includes(value.number_style)
  )
    report.add(
      "binding.schema_invalid",
      "error",
      "Unsupported number style.",
      `${pointer}/number_style`,
    );
  if (value.currency !== undefined)
    boundedString(value.currency, 3, `${pointer}/currency`, report, {
      minimum: 3,
      pattern: /^[A-Z]{3}$/u,
    });
  if (value.precision !== undefined)
    integer(value.precision, 0, 20, `${pointer}/precision`, report);
  if (value.prefix !== undefined)
    boundedString(value.prefix, 100, `${pointer}/prefix`, report);
  if (value.suffix !== undefined)
    boundedString(value.suffix, 100, `${pointer}/suffix`, report);
  if (value.number_style === "currency" && value.currency === undefined)
    report.add(
      "binding.schema_invalid",
      "error",
      "Currency formatting requires a currency code.",
      pointer,
    );
}

function bindingKey(value, pointer, report) {
  if (
    !boundedString(
      value,
      TEMPLATE_BINDING_LIMITS.keyCharacters,
      pointer,
      report,
      { minimum: 1, pattern: KEY },
    )
  )
    return false;
  if (value.split(".").some((segment) => RESERVED.has(segment))) {
    report.add(
      "binding.schema_invalid",
      "error",
      "Binding keys cannot contain prototype-reserved segments.",
      pointer,
    );
    return false;
  }
  return true;
}

function valueType(value, pointer, report) {
  if (typeof value !== "string" || value.length > 80) {
    report.add(
      "binding.schema_invalid",
      "error",
      "value_type must be a bounded string.",
      pointer,
    );
    return false;
  }
  if (CORE_TYPES.has(value)) return true;
  if (EXTENDED_TYPE.test(value)) {
    report.add(
      "binding.value_type_unsupported",
      "warning",
      "Namespaced value type is preserved but not populated by this runtime.",
      pointer,
    );
    return true;
  }
  report.add(
    "binding.value_type_unsupported",
    "error",
    "Unsupported binding value type.",
    pointer,
  );
  return false;
}

function constraints(value, pointer, report, depth = 0) {
  if (!plainObject(value)) {
    report.add(
      "binding.schema_invalid",
      "error",
      "constraints must be an object.",
      pointer,
    );
    return;
  }
  if (depth > 2) {
    report.add(
      "binding.limit_exceeded",
      "error",
      "Record constraints are nested too deeply.",
      pointer,
    );
    return;
  }
  unknownProperties(value, CONSTRAINT_KEYS, pointer, report);
  const integers = [
    ["min_length", TEMPLATE_BINDING_LIMITS.scalarTextCharacters],
    ["max_length", TEMPLATE_BINDING_LIMITS.scalarTextCharacters],
    ["min_items", TEMPLATE_BINDING_LIMITS.listItems],
    ["max_items", TEMPLATE_BINDING_LIMITS.listItems],
    ["min_rows", TEMPLATE_BINDING_LIMITS.structuredRows],
    ["max_rows", TEMPLATE_BINDING_LIMITS.structuredRows],
  ];
  integers.forEach(([field, maximum]) => {
    if (value[field] !== undefined)
      integer(value[field], 0, maximum, `${pointer}/${field}`, report);
  });
  for (const field of ["minimum", "maximum"]) {
    if (
      value[field] !== undefined &&
      (typeof value[field] !== "number" || !Number.isFinite(value[field]))
    )
      report.add(
        "binding.schema_invalid",
        "error",
        `${field} must be finite.`,
        `${pointer}/${field}`,
      );
  }
  for (const [minimum, maximum] of [
    ["min_length", "max_length"],
    ["min_items", "max_items"],
    ["min_rows", "max_rows"],
    ["minimum", "maximum"],
  ]) {
    if (
      typeof value[minimum] === "number" &&
      typeof value[maximum] === "number" &&
      value[minimum] > value[maximum]
    )
      report.add(
        "binding.schema_invalid",
        "error",
        `${minimum} cannot exceed ${maximum}.`,
        pointer,
      );
  }
  if (value.choices !== undefined) {
    if (!Array.isArray(value.choices)) {
      report.add(
        "binding.schema_invalid",
        "error",
        "choices must be an array.",
        `${pointer}/choices`,
      );
    } else {
      if (value.choices.length > 1_000)
        report.add(
          "binding.limit_exceeded",
          "error",
          "Too many choices.",
          `${pointer}/choices`,
        );
      const seen = new Set();
      value.choices.forEach((choice, index) => {
        const choicePointer = `${pointer}/choices/${index}`;
        if (!plainObject(choice)) {
          report.add(
            "binding.schema_invalid",
            "error",
            "Choice must be an object.",
            choicePointer,
          );
          return;
        }
        unknownProperties(
          choice,
          new Set(["value", "label"]),
          choicePointer,
          report,
        );
        required(choice, ["value", "label"], choicePointer, report);
        if (
          boundedString(choice.value, 512, `${choicePointer}/value`, report, {
            minimum: 1,
          })
        ) {
          if (seen.has(choice.value))
            report.add(
              "binding.id_duplicate",
              "error",
              "Choice values must be unique.",
              `${choicePointer}/value`,
            );
          seen.add(choice.value);
        }
        boundedString(
          choice.label,
          TEMPLATE_BINDING_LIMITS.labelCharacters,
          `${choicePointer}/label`,
          report,
          { minimum: 1 },
        );
      });
    }
  }
  if (value.fields !== undefined) {
    if (!Array.isArray(value.fields)) {
      report.add(
        "binding.schema_invalid",
        "error",
        "fields must be an array.",
        `${pointer}/fields`,
      );
    } else {
      if (value.fields.length > 256)
        report.add(
          "binding.limit_exceeded",
          "error",
          "Too many record fields.",
          `${pointer}/fields`,
        );
      const seen = new Set();
      value.fields.forEach((field, index) => {
        const fieldPointer = `${pointer}/fields/${index}`;
        if (!plainObject(field)) {
          report.add(
            "binding.schema_invalid",
            "error",
            "Record field must be an object.",
            fieldPointer,
          );
          return;
        }
        unknownProperties(
          field,
          new Set(["key", "label", "value_type", "required", "constraints"]),
          fieldPointer,
          report,
        );
        required(
          field,
          ["key", "label", "value_type", "required"],
          fieldPointer,
          report,
        );
        if (bindingKey(field.key, `${fieldPointer}/key`, report)) {
          if (seen.has(field.key))
            report.add(
              "binding.key_duplicate",
              "error",
              "Record field keys must be unique.",
              `${fieldPointer}/key`,
            );
          seen.add(field.key);
        }
        boundedString(
          field.label,
          TEMPLATE_BINDING_LIMITS.labelCharacters,
          `${fieldPointer}/label`,
          report,
          { minimum: 1 },
        );
        valueType(field.value_type, `${fieldPointer}/value_type`, report);
        if (typeof field.required !== "boolean")
          report.add(
            "binding.schema_invalid",
            "error",
            "required must be boolean.",
            `${fieldPointer}/required`,
          );
        if (field.constraints !== undefined)
          constraints(
            field.constraints,
            `${fieldPointer}/constraints`,
            report,
            depth + 1,
          );
      });
    }
  }
}

function realDate(value) {
  if (typeof value !== "string" || !ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

function scalarValue(value, type, rules, pointer, report) {
  let valid = true;
  if (["text", "email", "choice", "date"].includes(type)) {
    if (typeof value !== "string") {
      report.add(
        "binding.value_invalid",
        "error",
        `Expected a ${type} string.`,
        pointer,
      );
      return false;
    }
    if (value.length > TEMPLATE_BINDING_LIMITS.scalarTextCharacters) {
      report.add(
        "binding.limit_exceeded",
        "error",
        "Text value exceeds the binding limit.",
        pointer,
      );
      valid = false;
    }
    if (
      typeof rules?.min_length === "number" &&
      value.length < rules.min_length
    ) {
      report.add(
        "binding.value_invalid",
        "error",
        "Value is shorter than min_length.",
        pointer,
      );
      valid = false;
    }
    if (
      typeof rules?.max_length === "number" &&
      value.length > rules.max_length
    ) {
      report.add(
        "binding.value_invalid",
        "error",
        "Value is longer than max_length.",
        pointer,
      );
      valid = false;
    }
    if (type === "email" && (value.length > 320 || !EMAIL.test(value))) {
      report.add(
        "binding.value_invalid",
        "error",
        "Email value is invalid.",
        pointer,
      );
      valid = false;
    }
    if (type === "date" && !realDate(value)) {
      report.add(
        "binding.value_invalid",
        "error",
        "Date must be a real YYYY-MM-DD calendar date.",
        pointer,
      );
      valid = false;
    }
    if (
      type === "choice" &&
      Array.isArray(rules?.choices) &&
      rules.choices.length > 0 &&
      !rules.choices.some((choice) => choice?.value === value)
    ) {
      report.add(
        "binding.value_invalid",
        "error",
        "Choice value is not declared.",
        pointer,
      );
      valid = false;
    }
    return valid;
  }
  if (type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      report.add(
        "binding.value_invalid",
        "error",
        "Expected a finite number; strings are not coerced.",
        pointer,
      );
      return false;
    }
    if (typeof rules?.minimum === "number" && value < rules.minimum) {
      report.add(
        "binding.value_invalid",
        "error",
        "Number is below minimum.",
        pointer,
      );
      valid = false;
    }
    if (typeof rules?.maximum === "number" && value > rules.maximum) {
      report.add(
        "binding.value_invalid",
        "error",
        "Number exceeds maximum.",
        pointer,
      );
      valid = false;
    }
    return valid;
  }
  if (type === "boolean") {
    if (typeof value !== "boolean") {
      report.add(
        "binding.value_invalid",
        "error",
        "Expected a JSON boolean.",
        pointer,
      );
      return false;
    }
    return true;
  }
  if (type === "record") {
    report.add(
      "binding.value_invalid",
      "error",
      "record is only valid for table/repeating cardinality.",
      pointer,
    );
    return false;
  }
  return jsonData(value, pointer, report);
}

function structuredValue(value, rules, pointer, report) {
  if (!Array.isArray(value)) {
    report.add(
      "binding.value_invalid",
      "error",
      "Structured values must be an array of stable rows.",
      pointer,
    );
    return false;
  }
  let valid = true;
  if (value.length > TEMPLATE_BINDING_LIMITS.structuredRows) {
    report.add(
      "binding.limit_exceeded",
      "error",
      "Structured value contains too many rows.",
      pointer,
    );
    valid = false;
  }
  if (typeof rules?.min_rows === "number" && value.length < rules.min_rows) {
    report.add(
      "binding.value_invalid",
      "error",
      "Structured value has fewer than min_rows.",
      pointer,
    );
    valid = false;
  }
  if (typeof rules?.max_rows === "number" && value.length > rules.max_rows) {
    report.add(
      "binding.value_invalid",
      "error",
      "Structured value has more than max_rows.",
      pointer,
    );
    valid = false;
  }
  const fields = new Map(
    (rules?.fields || []).map((field) => [field.key, field]),
  );
  const rowIds = new Set();
  let cellCount = 0;
  value.forEach((row, rowIndex) => {
    const rowPointer = `${pointer}/${rowIndex}`;
    if (!plainObject(row)) {
      report.add(
        "binding.value_invalid",
        "error",
        "Structured row must be an object.",
        rowPointer,
      );
      valid = false;
      return;
    }
    unknownProperties(row, new Set(["row_id", "fields"]), rowPointer, report);
    if (!id(row.row_id, "row", `${rowPointer}/row_id`, report)) valid = false;
    if (typeof row.row_id === "string") {
      if (rowIds.has(row.row_id)) {
        report.add(
          "binding.id_duplicate",
          "error",
          "Structured row IDs must be unique.",
          `${rowPointer}/row_id`,
        );
        valid = false;
      }
      rowIds.add(row.row_id);
    }
    if (!plainObject(row.fields)) {
      report.add(
        "binding.value_invalid",
        "error",
        "Structured row fields must be an object.",
        `${rowPointer}/fields`,
      );
      valid = false;
      return;
    }
    cellCount += Object.keys(row.fields).length;
    for (const [key, fieldValue] of Object.entries(row.fields)) {
      const definition = fields.get(key);
      if (!definition) {
        report.add(
          "binding.value_invalid",
          "error",
          `Structured field is not declared: ${key}`,
          `${rowPointer}/fields/${pointerSegment(key)}`,
        );
        valid = false;
      } else if (
        !scalarValue(
          fieldValue,
          definition.value_type,
          definition.constraints,
          `${rowPointer}/fields/${pointerSegment(key)}`,
          report,
        )
      ) {
        valid = false;
      }
    }
    for (const definition of fields.values()) {
      if (definition.required && !Object.hasOwn(row.fields, definition.key)) {
        report.add(
          "binding.value_invalid",
          "error",
          `Required structured field is missing: ${definition.key}`,
          `${rowPointer}/fields`,
        );
        valid = false;
      }
    }
  });
  if (cellCount > TEMPLATE_BINDING_LIMITS.structuredCells) {
    report.add(
      "binding.limit_exceeded",
      "error",
      "Structured value contains too many cells.",
      pointer,
    );
    valid = false;
  }
  return valid;
}

function bindingValue(value, type, cardinality, rules, pointer, report) {
  if (cardinality === "scalar")
    return scalarValue(value, type, rules, pointer, report);
  if (cardinality === "list") {
    if (!Array.isArray(value)) {
      report.add(
        "binding.value_invalid",
        "error",
        "List values must be arrays.",
        pointer,
      );
      return false;
    }
    let valid = true;
    if (value.length > TEMPLATE_BINDING_LIMITS.listItems) {
      report.add(
        "binding.limit_exceeded",
        "error",
        "List contains too many items.",
        pointer,
      );
      valid = false;
    }
    if (
      typeof rules?.min_items === "number" &&
      value.length < rules.min_items
    ) {
      report.add(
        "binding.value_invalid",
        "error",
        "List has fewer than min_items.",
        pointer,
      );
      valid = false;
    }
    if (
      typeof rules?.max_items === "number" &&
      value.length > rules.max_items
    ) {
      report.add(
        "binding.value_invalid",
        "error",
        "List has more than max_items.",
        pointer,
      );
      valid = false;
    }
    value.forEach((item, index) => {
      if (!scalarValue(item, type, rules, `${pointer}/${index}`, report))
        valid = false;
    });
    return valid;
  }
  if (cardinality === "table" || cardinality === "repeating") {
    if (type !== "record") {
      report.add(
        "binding.value_invalid",
        "error",
        "table/repeating requires value_type record.",
        pointer,
      );
      return false;
    }
    return structuredValue(value, rules, pointer, report);
  }
  report.add(
    "binding.schema_invalid",
    "error",
    "Unsupported cardinality.",
    pointer,
  );
  return false;
}

function sourceRef(value, pointer, report) {
  if (!plainObject(value)) {
    report.add(
      "binding.source_ref_invalid",
      "error",
      "source_ref must be an object.",
      pointer,
    );
    return;
  }
  unknownProperties(
    value,
    new Set(["provider", "object_id", "field_id", "path"]),
    pointer,
    report,
  );
  required(value, ["provider"], pointer, report);
  boundedString(value.provider, 80, `${pointer}/provider`, report, {
    minimum: 1,
    pattern: PROVIDER,
  });
  for (const key of ["object_id", "field_id"]) {
    if (value[key] !== undefined)
      boundedString(value[key], 160, `${pointer}/${key}`, report, {
        minimum: 1,
        pattern: SEMANTIC_ID,
      });
  }
  if (
    value.path !== undefined &&
    boundedString(value.path, 512, `${pointer}/path`, report, { minimum: 1 })
  ) {
    if (/[:][/][/]|[\u0000-\u001f]/u.test(value.path))
      report.add(
        "binding.source_ref_invalid",
        "error",
        "source_ref.path cannot contain a URL or control characters.",
        `${pointer}/path`,
      );
  }
}

function valueState(value, definition, pointer, report) {
  if (!plainObject(value)) {
    report.add(
      "binding.schema_invalid",
      "error",
      "value_state must be an object.",
      pointer,
    );
    return;
  }
  if (value.status === "empty") {
    unknownProperties(value, new Set(["status"]), pointer, report);
    return;
  }
  if (!["filled", "defaulted"].includes(value.status)) {
    report.add(
      "binding.schema_invalid",
      "error",
      "value_state.status is invalid.",
      `${pointer}/status`,
    );
    return;
  }
  unknownProperties(
    value,
    new Set(["status", "value", "updated_at", "updated_by"]),
    pointer,
    report,
  );
  required(value, ["value", "updated_at", "updated_by"], pointer, report);
  if (
    typeof value.updated_at !== "string" ||
    value.updated_at.length > 80 ||
    !ISO_DATE_TIME.test(value.updated_at) ||
    Number.isNaN(Date.parse(value.updated_at))
  )
    report.add(
      "binding.schema_invalid",
      "error",
      "updated_at must be an ISO date-time.",
      `${pointer}/updated_at`,
    );
  boundedString(value.updated_by, 160, `${pointer}/updated_by`, report, {
    minimum: 1,
  });
  bindingValue(
    value.value,
    definition.value_type,
    definition.cardinality,
    plainObject(definition.constraints) ? definition.constraints : undefined,
    `${pointer}/value`,
    report,
  );
}

function definition(value, index, report) {
  const pointer = `/bindings/${index}`;
  if (!plainObject(value)) {
    report.add(
      "binding.schema_invalid",
      "error",
      "Binding definition must be an object.",
      pointer,
    );
    return;
  }
  unknownProperties(value, BINDING_KEYS, pointer, report);
  required(
    value,
    [
      "binding_id",
      "key",
      "label",
      "value_type",
      "cardinality",
      "required",
      "value_state",
    ],
    pointer,
    report,
  );
  id(value.binding_id, "bnd", `${pointer}/binding_id`, report);
  bindingKey(value.key, `${pointer}/key`, report);
  boundedString(
    value.label,
    TEMPLATE_BINDING_LIMITS.labelCharacters,
    `${pointer}/label`,
    report,
    { minimum: 1 },
  );
  if (value.description !== undefined)
    boundedString(
      value.description,
      TEMPLATE_BINDING_LIMITS.descriptionCharacters,
      `${pointer}/description`,
      report,
    );
  valueType(value.value_type, `${pointer}/value_type`, report);
  if (!CARDINALITIES.has(value.cardinality))
    report.add(
      "binding.schema_invalid",
      "error",
      "Unsupported cardinality.",
      `${pointer}/cardinality`,
    );
  if (typeof value.required !== "boolean")
    report.add(
      "binding.schema_invalid",
      "error",
      "required must be boolean.",
      `${pointer}/required`,
    );
  if (
    ["table", "repeating"].includes(value.cardinality) &&
    value.value_type !== "record"
  )
    report.add(
      "binding.value_invalid",
      "error",
      "table/repeating requires record.",
      pointer,
    );
  if (
    ["scalar", "list"].includes(value.cardinality) &&
    value.value_type === "record"
  )
    report.add(
      "binding.value_invalid",
      "error",
      "record requires table/repeating.",
      pointer,
    );
  if (value.formatting !== undefined)
    formatting(value.formatting, `${pointer}/formatting`, report);
  if (value.constraints !== undefined)
    constraints(value.constraints, `${pointer}/constraints`, report);
  if (value.source_ref !== undefined)
    sourceRef(value.source_ref, `${pointer}/source_ref`, report);
  if (value.extensions !== undefined)
    extensions(value.extensions, `${pointer}/extensions`, report);
  const rules = plainObject(value.constraints) ? value.constraints : undefined;
  if (Object.hasOwn(value, "default_value"))
    bindingValue(
      value.default_value,
      value.value_type,
      value.cardinality,
      rules,
      `${pointer}/default_value`,
      report,
    );
  if (Object.hasOwn(value, "fallback_value"))
    bindingValue(
      value.fallback_value,
      value.value_type,
      value.cardinality,
      rules,
      `${pointer}/fallback_value`,
      report,
    );
  valueState(value.value_state, value, `${pointer}/value_state`, report);
  if (
    value.required === true &&
    plainObject(value.value_state) &&
    value.value_state.status === "empty"
  )
    report.add(
      "binding.required_empty",
      "warning",
      "Required binding is currently empty.",
      `${pointer}/value_state`,
      {
        binding_id:
          typeof value.binding_id === "string" ? value.binding_id : undefined,
      },
    );
}

function uniqueIdArray(value, prefix, maximum, pointer, report, minimum = 0) {
  if (!Array.isArray(value)) {
    report.add(
      "binding.schema_invalid",
      "error",
      "Expected an array.",
      pointer,
    );
    return [];
  }
  if (value.length < minimum || value.length > maximum)
    report.add(
      "binding.limit_exceeded",
      "error",
      "Array length is outside the contract limits.",
      pointer,
    );
  const seen = new Set();
  value.forEach((item, index) => {
    if (id(item, prefix, `${pointer}/${index}`, report)) {
      if (seen.has(item))
        report.add(
          "binding.id_duplicate",
          "error",
          "Locator members must be unique.",
          `${pointer}/${index}`,
        );
      seen.add(item);
    }
  });
  return value;
}

function wordoLocator(value, pointer, report) {
  if (!plainObject(value)) {
    report.add(
      "binding.schema_invalid",
      "error",
      "Wordo locator must be an object.",
      pointer,
    );
    return;
  }
  if (["inline_node", "block_node"].includes(value.kind)) {
    unknownProperties(
      value,
      new Set(["kind", "section_id", "node_id"]),
      pointer,
      report,
    );
    required(value, ["section_id", "node_id"], pointer, report);
    boundedString(value.section_id, 160, `${pointer}/section_id`, report, {
      minimum: 1,
      pattern: SEMANTIC_ID,
    });
    id(value.node_id, "wbn", `${pointer}/node_id`, report);
    return;
  }
  if (value.kind === "range") {
    unknownProperties(
      value,
      new Set([
        "kind",
        "section_id",
        "block_id",
        "start_anchor_id",
        "end_anchor_id",
      ]),
      pointer,
      report,
    );
    required(
      value,
      ["section_id", "block_id", "start_anchor_id", "end_anchor_id"],
      pointer,
      report,
    );
    boundedString(value.section_id, 160, `${pointer}/section_id`, report, {
      minimum: 1,
      pattern: SEMANTIC_ID,
    });
    boundedString(value.block_id, 160, `${pointer}/block_id`, report, {
      minimum: 1,
      pattern: SEMANTIC_ID,
    });
    id(value.start_anchor_id, "wbn", `${pointer}/start_anchor_id`, report);
    id(value.end_anchor_id, "wbn", `${pointer}/end_anchor_id`, report);
    if (value.start_anchor_id === value.end_anchor_id)
      report.add(
        "binding.target_ambiguous",
        "error",
        "Range anchors must have distinct identities.",
        pointer,
      );
    return;
  }
  report.add(
    "binding.schema_invalid",
    "error",
    "Unsupported Wordo locator kind.",
    `${pointer}/kind`,
  );
}

function nexcelLocator(value, pointer, report) {
  if (!plainObject(value)) {
    report.add(
      "binding.schema_invalid",
      "error",
      "Nexcel locator must be an object.",
      pointer,
    );
    return;
  }
  if (!["cell", "field", "range", "table"].includes(value.kind)) {
    report.add(
      "binding.schema_invalid",
      "error",
      "Unsupported Nexcel locator kind.",
      `${pointer}/kind`,
    );
    return;
  }
  const allowed =
    value.kind === "cell"
      ? new Set(["kind", "table_id", "row_id", "field_id"])
      : value.kind === "field"
        ? new Set(["kind", "table_id", "field_id", "row_ids"])
        : value.kind === "range"
          ? new Set(["kind", "table_id", "row_ids", "field_ids"])
          : new Set(["kind", "table_id"]);
  unknownProperties(value, allowed, pointer, report);
  required(value, ["table_id"], pointer, report);
  id(value.table_id, "tbl", `${pointer}/table_id`, report);
  if (value.kind === "cell") {
    required(value, ["row_id", "field_id"], pointer, report);
    id(value.row_id, "row", `${pointer}/row_id`, report);
    id(value.field_id, "fld", `${pointer}/field_id`, report);
  } else if (value.kind === "field") {
    required(value, ["field_id"], pointer, report);
    id(value.field_id, "fld", `${pointer}/field_id`, report);
    if (value.row_ids !== undefined)
      uniqueIdArray(
        value.row_ids,
        "row",
        TEMPLATE_BINDING_LIMITS.structuredRows,
        `${pointer}/row_ids`,
        report,
      );
  } else if (value.kind === "range") {
    required(value, ["row_ids", "field_ids"], pointer, report);
    uniqueIdArray(
      value.row_ids,
      "row",
      TEMPLATE_BINDING_LIMITS.structuredRows,
      `${pointer}/row_ids`,
      report,
      1,
    );
    uniqueIdArray(
      value.field_ids,
      "fld",
      256,
      `${pointer}/field_ids`,
      report,
      1,
    );
  }
}

function target(value, index, expectedSurface, report) {
  const pointer = `/targets/${index}`;
  if (!plainObject(value)) {
    report.add(
      "binding.schema_invalid",
      "error",
      "Binding target must be an object.",
      pointer,
    );
    return;
  }
  unknownProperties(value, TARGET_KEYS, pointer, report);
  required(
    value,
    ["target_id", "binding_id", "surface", "locator"],
    pointer,
    report,
  );
  id(value.target_id, "tgt", `${pointer}/target_id`, report);
  id(value.binding_id, "bnd", `${pointer}/binding_id`, report);
  if (!SURFACES.has(value.surface))
    report.add(
      "binding.schema_invalid",
      "error",
      "surface must be wordo or nexcel.",
      `${pointer}/surface`,
    );
  if (expectedSurface && value.surface !== expectedSurface)
    report.add(
      "binding.target_surface_mismatch",
      "error",
      "Target surface does not match the artefact.",
      `${pointer}/surface`,
      { target_id: value.target_id, surface: value.surface },
    );
  if (value.surface === "wordo")
    wordoLocator(value.locator, `${pointer}/locator`, report);
  if (value.surface === "nexcel")
    nexcelLocator(value.locator, `${pointer}/locator`, report);
  if (value.formatting !== undefined)
    formatting(value.formatting, `${pointer}/formatting`, report);
  if (value.extensions !== undefined)
    extensions(value.extensions, `${pointer}/extensions`, report);
}

function cardinalitySupportsTarget(cardinality, targetValue) {
  if (targetValue.surface === "wordo") {
    if (targetValue.locator?.kind === "block_node")
      return ["table", "repeating"].includes(cardinality);
    return ["scalar", "list"].includes(cardinality);
  }
  if (targetValue.locator?.kind === "table")
    return ["table", "repeating"].includes(cardinality);
  return true;
}

function stableJsonValue(value) {
  if (Array.isArray(value)) return `[${value.map(stableJsonValue).join(",")}]`;
  if (plainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJsonValue(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function wordoIndex(document) {
  const sections = new Map();
  if (!plainObject(document) || !Array.isArray(document.sections))
    return { sections };
  document.sections.forEach((section) => {
    if (!plainObject(section) || typeof section.sectionId !== "string") return;
    const entry = {
      blockIds: new Set(),
      nodeIds: new Set(),
      anchors: new Map(),
    };
    let documentOrder = 0;
    const walk = (node, currentBlockId = "") => {
      if (!plainObject(node)) return;
      const attrs = plainObject(node.attrs) ? node.attrs : {};
      const type = typeof node.type === "string" ? node.type : "";
      let blockId = currentBlockId;
      if (
        ["paragraph", "heading", "code_block"].includes(type) &&
        typeof attrs.id === "string" &&
        attrs.id.length > 0
      ) {
        blockId = attrs.id;
        entry.blockIds.add(attrs.id);
      }
      if (
        ["template_binding_inline", "template_binding_block"].includes(type) &&
        typeof attrs.id === "string"
      )
        entry.nodeIds.add(attrs.id);
      if (
        type === "template_binding_anchor" &&
        typeof attrs.id === "string" &&
        ["start", "end"].includes(attrs.edge)
      ) {
        entry.nodeIds.add(attrs.id);
        const previous = entry.anchors.get(attrs.id);
        entry.anchors.set(attrs.id, {
          blockId,
          edge: attrs.edge,
          targetId: attrs.targetId,
          order: documentOrder,
          ...(previous ? { ambiguous: true } : {}),
        });
      }
      documentOrder += 1;
      if (Array.isArray(node.content))
        node.content.forEach((child) => walk(child, blockId));
    };
    walk(section.pmDocJson);
    sections.set(section.sectionId, entry);
  });
  return { sections };
}

function nexcelIndex(value) {
  const tables = new Map();
  const candidates = plainObject(value?.workbook) && Array.isArray(value.workbook.worksheets)
    ? value.workbook.worksheets.map((worksheet) => worksheet?.table)
    : plainObject(value?.table)
      ? [value.table]
      : plainObject(value)
        ? [value]
        : [];
  for (const table of candidates) {
    if (!plainObject(table) || typeof table.stable_id !== "string") continue;
    tables.set(table.stable_id, {
      tableId: table.stable_id,
      rowIds: new Set(
        Array.isArray(table.rows)
          ? table.rows.map((row) => row?.stable_id).filter((item) => typeof item === "string")
          : [],
      ),
      fieldIds: new Set(
        Array.isArray(table.fields)
          ? table.fields.map((field) => field?.stable_id).filter((item) => typeof item === "string")
          : [],
      ),
    });
  }
  const first = tables.values().next().value || { tableId: "", rowIds: new Set(), fieldIds: new Set() };
  return { ...first, tables };
}

function locatorDiagnostic(
  targetValue,
  index,
  locatorIndex,
  report,
  severity = "warning",
) {
  if (!locatorIndex || !plainObject(targetValue?.locator)) return;
  const pointer = `/targets/${index}/locator`;
  const identifiers = {
    target_id: targetValue.target_id,
    binding_id: targetValue.binding_id,
    surface: targetValue.surface,
  };
  const locator = targetValue.locator;
  if (targetValue.surface === "wordo") {
    const section = locatorIndex.wordo?.sections?.get(locator.section_id);
    if (!section) {
      report.add(
        "binding.target_orphaned",
        severity,
        "Wordo target section no longer exists.",
        pointer,
        identifiers,
      );
      return;
    }
    if (["inline_node", "block_node"].includes(locator.kind)) {
      if (!section.nodeIds.has(locator.node_id))
        report.add(
          "binding.target_orphaned",
          severity,
          "Wordo binding node no longer exists.",
          pointer,
          identifiers,
        );
      return;
    }
    if (!section.blockIds.has(locator.block_id)) {
      report.add(
        "binding.target_orphaned",
        severity,
        "Wordo range block no longer exists.",
        pointer,
        identifiers,
      );
      return;
    }
    const start = section.anchors.get(locator.start_anchor_id);
    const end = section.anchors.get(locator.end_anchor_id);
    if (!start || !end)
      report.add(
        "binding.target_orphaned",
        severity,
        "Wordo range anchor no longer exists.",
        pointer,
        identifiers,
      );
    else if (
      start.blockId !== locator.block_id ||
      end.blockId !== locator.block_id ||
      start.edge !== "start" ||
      end.edge !== "end" ||
      start.targetId !== targetValue.target_id ||
      end.targetId !== targetValue.target_id ||
      start.order >= end.order ||
      start.ambiguous ||
      end.ambiguous
    )
      report.add(
        "binding.target_ambiguous",
        severity,
        "Wordo range anchors are ambiguous.",
        pointer,
        identifiers,
      );
    return;
  }
  if (targetValue.surface !== "nexcel") return;
  const workbookSurface = locatorIndex.nexcel;
  const surface = workbookSurface?.tables?.get(locator.table_id)
    || (workbookSurface?.tableId === locator.table_id ? workbookSurface : null);
  if (!surface) {
    report.add(
      "binding.target_orphaned",
      severity,
      "Nexcel target table no longer exists.",
      pointer,
      identifiers,
    );
    return;
  }
  const rows =
    locator.kind === "cell"
      ? [locator.row_id]
      : locator.kind === "field"
        ? locator.row_ids || []
        : locator.kind === "range"
          ? locator.row_ids
          : [];
  const fields =
    locator.kind === "cell"
      ? [locator.field_id]
      : locator.kind === "field"
        ? [locator.field_id]
        : locator.kind === "range"
          ? locator.field_ids
          : [];
  if (
    rows.some((rowId) => !surface.rowIds.has(rowId)) ||
    fields.some((fieldId) => !surface.fieldIds.has(fieldId))
  )
    report.add(
      "binding.target_orphaned",
      severity,
      "Nexcel target references a deleted row or field.",
      pointer,
      identifiers,
    );
}

function nexcelOverlapDiagnostics(targets, locatorIndex, report) {
  const workbookSurface = locatorIndex?.nexcel;
  if (!workbookSurface) return;
  const occupied = new Map();
  const reportedPairs = new Set();
  let expandedCells = 0;
  for (const [index, targetValue] of targets.entries()) {
    if (
      !plainObject(targetValue) ||
      targetValue.surface !== "nexcel" ||
      !plainObject(targetValue.locator)
    )
      continue;
    const locator = targetValue.locator;
    const surface = workbookSurface.tables?.get(locator.table_id)
      || (workbookSurface.tableId === locator.table_id ? workbookSurface : null);
    if (!surface) continue;
    const rows =
      locator.kind === "cell"
        ? [locator.row_id]
        : locator.kind === "field"
          ? Array.isArray(locator.row_ids)
            ? locator.row_ids
            : [...surface.rowIds]
          : locator.kind === "range"
            ? locator.row_ids
            : locator.kind === "table"
              ? [...surface.rowIds]
              : [];
    const fields =
      locator.kind === "cell"
        ? [locator.field_id]
        : locator.kind === "field"
          ? [locator.field_id]
          : locator.kind === "range"
            ? locator.field_ids
            : locator.kind === "table"
              ? [...surface.fieldIds]
              : [];
    if (!Array.isArray(rows) || !Array.isArray(fields)) continue;
    for (const rowId of rows) {
      if (typeof rowId !== "string" || !surface.rowIds.has(rowId)) continue;
      for (const fieldId of fields) {
        if (typeof fieldId !== "string" || !surface.fieldIds.has(fieldId))
          continue;
        expandedCells += 1;
        if (expandedCells > TEMPLATE_BINDING_LIMITS.structuredCells) {
          report.add(
            "binding.limit_exceeded",
            "error",
            "Nexcel target overlap validation exceeds the structured-cell limit.",
            "/targets",
          );
          return;
        }
        const cellKey = `${rowId}\u0000${fieldId}`;
        const targetId =
          typeof targetValue.target_id === "string"
            ? targetValue.target_id
            : `target-${index}`;
        const bindingId =
          typeof targetValue.binding_id === "string"
            ? targetValue.binding_id
            : "";
        const previous = occupied.get(cellKey);
        if (!previous) {
          occupied.set(cellKey, { targetId, bindingId });
          continue;
        }
        if (previous.targetId === targetId) continue;
        const pair = [previous.targetId, targetId].sort().join("\u0000");
        if (reportedPairs.has(pair)) continue;
        reportedPairs.add(pair);
        report.add(
          "binding.target_ambiguous",
          "error",
          "Two Nexcel targets overlap the same stable cell.",
          `/targets/${index}/locator`,
          { target_id: targetId, binding_id: bindingId, surface: "nexcel" },
        );
      }
    }
  }
}

export function buildTemplateBindingLocatorIndex(envelope, surface) {
  if (surface === "wordo") return { wordo: wordoIndex(envelope?.document) };
  if (surface === "nexcel") return { nexcel: nexcelIndex(envelope) };
  return {};
}

export function validateTemplateBindingRegistry(
  input,
  { expectedSurface, locatorIndex, orphanSeverity = "warning" } = {},
) {
  const report = collector();
  let encoded = "";
  try {
    encoded = JSON.stringify(input);
  } catch {
    report.add(
      "binding.schema_invalid",
      "error",
      "Registry must be JSON serializable.",
      "",
    );
  }
  if (
    Buffer.byteLength(encoded, "utf8") > TEMPLATE_BINDING_LIMITS.registryBytes
  )
    report.add(
      "binding.limit_exceeded",
      "error",
      "Template binding registry exceeds 8 MiB.",
      "",
    );
  if (!plainObject(input)) {
    report.add(
      "binding.schema_invalid",
      "error",
      "template_bindings must be an object.",
      "",
    );
    return {
      valid: false,
      writable: false,
      diagnostics: report.diagnostics,
      truncated: report.truncated,
    };
  }
  const version =
    typeof input.contract_version === "string"
      ? input.contract_version
      : undefined;
  if (!version || !/^\d+\.\d+\.\d+$/u.test(version)) {
    report.add(
      "binding.schema_invalid",
      "error",
      "contract_version must be semantic version text.",
      "/contract_version",
    );
  } else if (version !== TEMPLATE_BINDING_CONTRACT_VERSION) {
    const major = Number(version.split(".")[0]);
    report.add(
      "binding.contract_version_unsupported",
      major === 1 ? "warning" : "error",
      major === 1
        ? "Newer 1.x registry is preserved read-only."
        : "Unknown contract major is preserved read-only.",
      "/contract_version",
    );
    return {
      contract_version: version,
      valid:
        major === 1 &&
        !report.diagnostics.some(
          (diagnostic) => diagnostic.severity === "error",
        ),
      writable: false,
      diagnostics: report.diagnostics,
      truncated: report.truncated,
    };
  }
  unknownProperties(input, REGISTRY_KEYS, "", report);
  required(
    input,
    ["contract_version", "registry_id", "bindings", "targets"],
    "",
    report,
  );
  id(input.registry_id, "tbr", "/registry_id", report);
  if (input.extensions !== undefined)
    extensions(input.extensions, "/extensions", report);
  if (!Array.isArray(input.bindings))
    report.add(
      "binding.schema_invalid",
      "error",
      "bindings must be an array.",
      "/bindings",
    );
  if (!Array.isArray(input.targets))
    report.add(
      "binding.schema_invalid",
      "error",
      "targets must be an array.",
      "/targets",
    );
  const bindings = Array.isArray(input.bindings) ? input.bindings : [];
  const targets = Array.isArray(input.targets) ? input.targets : [];
  if (bindings.length > TEMPLATE_BINDING_LIMITS.bindings)
    report.add(
      "binding.limit_exceeded",
      "error",
      "Too many bindings.",
      "/bindings",
    );
  if (targets.length > TEMPLATE_BINDING_LIMITS.targets)
    report.add(
      "binding.limit_exceeded",
      "error",
      "Too many targets.",
      "/targets",
    );

  const bindingIds = new Set();
  const keys = new Set();
  bindings.forEach((item, index) => {
    const diagnosticStart = report.diagnostics.length;
    definition(item, index, report);
    if (!plainObject(item)) return;
    if (typeof item.binding_id === "string") {
      report.diagnostics.slice(diagnosticStart).forEach((diagnostic) => {
        diagnostic.binding_id ??= item.binding_id;
      });
    }
    if (typeof item.binding_id === "string") {
      if (bindingIds.has(item.binding_id))
        report.add(
          "binding.id_duplicate",
          "error",
          "binding_id must be unique.",
          `/bindings/${index}/binding_id`,
          { binding_id: item.binding_id },
        );
      bindingIds.add(item.binding_id);
    }
    if (typeof item.key === "string") {
      if (keys.has(item.key))
        report.add(
          "binding.key_duplicate",
          "error",
          "Binding key must be unique.",
          `/bindings/${index}/key`,
          { binding_id: item.binding_id },
        );
      keys.add(item.key);
    }
  });
  const targetIds = new Set();
  const locatorSignatures = new Set();
  const targetCounts = new Map();
  targets.forEach((item, index) => {
    const diagnosticStart = report.diagnostics.length;
    target(item, index, expectedSurface, report);
    if (!plainObject(item)) return;
    report.diagnostics.slice(diagnosticStart).forEach((diagnostic) => {
      if (typeof item.target_id === "string")
        diagnostic.target_id ??= item.target_id;
      if (typeof item.binding_id === "string")
        diagnostic.binding_id ??= item.binding_id;
      if (item.surface === "wordo" || item.surface === "nexcel") {
        diagnostic.surface ??= item.surface;
      }
    });
    if (typeof item.target_id === "string") {
      if (targetIds.has(item.target_id))
        report.add(
          "binding.id_duplicate",
          "error",
          "target_id must be unique.",
          `/targets/${index}/target_id`,
          { target_id: item.target_id },
        );
      targetIds.add(item.target_id);
    }
    let signature = "";
    try {
      signature = `${item.surface}:${stableJsonValue(item.locator)}`;
    } catch {
      signature = `${item.surface}:invalid`;
    }
    if (locatorSignatures.has(signature))
      report.add(
        "binding.target_duplicate",
        "error",
        "Targets cannot share one locator.",
        `/targets/${index}/locator`,
        { target_id: item.target_id },
      );
    locatorSignatures.add(signature);
    if (typeof item.binding_id === "string") {
      if (!bindingIds.has(item.binding_id))
        report.add(
          "binding.target_missing_binding",
          "error",
          "Target references a missing binding.",
          `/targets/${index}/binding_id`,
          { binding_id: item.binding_id, target_id: item.target_id },
        );
      const linkedDefinition = bindings.find(
        (candidate) =>
          plainObject(candidate) && candidate.binding_id === item.binding_id,
      );
      if (
        linkedDefinition &&
        CARDINALITIES.has(linkedDefinition.cardinality) &&
        ["wordo", "nexcel"].includes(item.surface) &&
        plainObject(item.locator) &&
        !cardinalitySupportsTarget(linkedDefinition.cardinality, item)
      ) {
        report.add(
          "binding.target_cardinality_mismatch",
          "error",
          "Binding cardinality is incompatible with this target locator.",
          `/targets/${index}/locator`,
          {
            binding_id: item.binding_id,
            target_id: item.target_id,
            surface: item.surface,
          },
        );
      }
      const count = (targetCounts.get(item.binding_id) || 0) + 1;
      targetCounts.set(item.binding_id, count);
      if (count > TEMPLATE_BINDING_LIMITS.targetsPerBinding)
        report.add(
          "binding.limit_exceeded",
          "error",
          "Binding has too many targets.",
          `/targets/${index}/binding_id`,
          { binding_id: item.binding_id },
        );
    }
    locatorDiagnostic(item, index, locatorIndex, report, orphanSeverity);
    report.diagnostics.slice(diagnosticStart).forEach((diagnostic) => {
      if (typeof item.target_id === "string")
        diagnostic.target_id ??= item.target_id;
      if (typeof item.binding_id === "string")
        diagnostic.binding_id ??= item.binding_id;
      if (item.surface === "wordo" || item.surface === "nexcel")
        diagnostic.surface ??= item.surface;
    });
  });
  nexcelOverlapDiagnostics(targets, locatorIndex, report);
  bindings.forEach((item, index) => {
    if (
      plainObject(item) &&
      typeof item.binding_id === "string" &&
      !targetCounts.has(item.binding_id)
    )
      report.add(
        "binding.definition_unused",
        "warning",
        "Binding definition has no target.",
        `/bindings/${index}`,
        { binding_id: item.binding_id },
      );
  });
  const valid = !report.diagnostics.some(
    (diagnostic) => diagnostic.severity === "error",
  );
  return {
    contract_version: version,
    valid,
    writable: valid && version === TEMPLATE_BINDING_CONTRACT_VERSION,
    diagnostics: report.diagnostics,
    truncated: report.truncated,
  };
}

function parseEnvelopeContent(content) {
  if (typeof content !== "string") {
    return {
      envelope: null,
      error: "Kasumi payload content must be a JSON string.",
    };
  }
  try {
    const envelope = JSON.parse(content);
    if (!plainObject(envelope))
      return {
        envelope: null,
        error: "Kasumi envelope must be a JSON object.",
      };
    return { envelope, error: null };
  } catch {
    return {
      envelope: null,
      error: "Kasumi payload content is malformed JSON.",
    };
  }
}

export function validateKasumiBindingEnvelope(
  content,
  artefactType,
  { strictLocators = false } = {},
) {
  const parsed = parseEnvelopeContent(content);
  if (!parsed.envelope) {
    return {
      present: false,
      valid: false,
      writable: false,
      diagnostics: [
        {
          code: "binding.envelope_invalid",
          severity: "error",
          message: parsed.error,
          json_pointer: "",
        },
      ],
      truncated: false,
    };
  }
  const expectedSurface =
    artefactType === "kasumi.wordo"
      ? "wordo"
      : artefactType === "kasumi.nexcel"
        ? "nexcel"
        : null;
  if (!expectedSurface) {
    return {
      present: false,
      valid: true,
      writable: true,
      diagnostics: [],
      truncated: false,
      envelope: parsed.envelope,
    };
  }
  if (!Object.hasOwn(parsed.envelope, "template_bindings")) {
    return {
      present: false,
      valid: true,
      writable: true,
      diagnostics: [],
      truncated: false,
      envelope: parsed.envelope,
    };
  }
  const diagnostics = [];
  const supportedEnvelope = expectedSurface === "nexcel"
    ? [1, 2].includes(parsed.envelope.envelope_version)
    : parsed.envelope.envelope_version === 1;
  if (!supportedEnvelope)
    diagnostics.push({
      code: "binding.envelope_invalid",
      severity: "error",
      message: expectedSurface === "nexcel"
        ? "Nexcel envelope_version must be 1 or 2."
        : "Kasumi envelope_version must be 1.",
      json_pointer: "/envelope_version",
    });
  if (parsed.envelope.kasumi_type !== expectedSurface)
    diagnostics.push({
      code: "binding.target_surface_mismatch",
      severity: "error",
      message: "Kasumi envelope type does not match the artefact type.",
      json_pointer: "/kasumi_type",
    });
  const locatorIndex = buildTemplateBindingLocatorIndex(
    parsed.envelope,
    expectedSurface,
  );
  const report = validateTemplateBindingRegistry(
    parsed.envelope.template_bindings,
    {
      expectedSurface,
      locatorIndex,
      orphanSeverity: strictLocators ? "error" : "warning",
    },
  );
  const combined = [...diagnostics, ...report.diagnostics].slice(
    0,
    TEMPLATE_BINDING_LIMITS.diagnostics,
  );
  return {
    ...report,
    present: true,
    valid: diagnostics.length === 0 && report.valid,
    diagnostics: combined,
    truncated:
      report.truncated ||
      diagnostics.length + report.diagnostics.length >
        TEMPLATE_BINDING_LIMITS.diagnostics,
    envelope: parsed.envelope,
  };
}

export function createTemplateBindingId(prefix) {
  if (!Object.hasOwn(IDS, prefix))
    throw new TypeError("Unsupported template binding ID prefix.");
  return `${prefix}_${crypto.randomUUID().toLowerCase()}`;
}

export function serializeBindingContext(
  registry,
  report = validateTemplateBindingRegistry(registry),
) {
  if (
    !plainObject(registry) ||
    !Array.isArray(registry.bindings) ||
    !Array.isArray(registry.targets)
  )
    return [];
  return registry.bindings.filter(plainObject).map((binding) => {
    const targets = registry.targets.filter(
      (targetValue) =>
        plainObject(targetValue) &&
        targetValue.binding_id === binding.binding_id,
    );
    const targetIds = targets
      .map((targetValue) => targetValue.target_id)
      .filter((value) => typeof value === "string");
    const related = report.diagnostics.filter(
      (diagnostic) =>
        diagnostic.binding_id === binding.binding_id ||
        targetIds.includes(diagnostic.target_id),
    );
    const state = plainObject(binding.value_state)
      ? binding.value_state
      : { status: "empty" };
    const effectiveStatus = related.some(
      (diagnostic) => diagnostic.code === "binding.target_orphaned",
    )
      ? "orphaned"
      : related.some(
            (diagnostic) =>
              diagnostic.code === "binding.value_type_unsupported",
          )
        ? "unsupported"
        : related.some((diagnostic) => diagnostic.severity === "error")
          ? "invalid"
          : state.status;
    return {
      binding_id: binding.binding_id,
      key: binding.key,
      label: binding.label,
      value_type: binding.value_type,
      cardinality: binding.cardinality,
      required: binding.required,
      status: effectiveStatus,
      ...(state.status === "filled" || state.status === "defaulted"
        ? { value: state.value }
        : {}),
      ...(Object.hasOwn(binding, "fallback_value")
        ? { fallback_value: binding.fallback_value }
        : {}),
      is_placeholder: state.status === "empty",
      target_ids: targetIds,
      diagnostic_codes: [
        ...new Set(related.map((diagnostic) => diagnostic.code)),
      ],
    };
  });
}
