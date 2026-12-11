/**
 * Canonical dimension conversions for the Kasumi Nexcel Workbook Contract v1.
 *
 * Workbook fields retain Excel/SheetJS `wch` values and rows retain points.
 * The editor consumes unscaled CSS pixels and applies zoom only while rendering.
 */

export const NEXCEL_LAYOUT_EXTENSION_KEY = "org.hashi.kasumi.nexcel.layout";
export const DEFAULT_MAXIMUM_DIGIT_WIDTH_PX = 7;
export const SOURCE_HIDDEN_COLUMN_REVIEW_FLOOR_PX = 40;
export const SOURCE_HIDDEN_ROW_REVIEW_FLOOR_PX = 20;

const NEXCEL_LAYOUT_EXTENSION_PATTERN =
  /^org\.[A-Za-z][A-Za-z0-9-]{0,63}\.kasumi\.nexcel\.layout$/u;

const MINIMUM_DIGIT_WIDTH_PX = 1;
const MAXIMUM_DIGIT_WIDTH_PX = 15;
const MAXIMUM_CANONICAL_DIMENSION = 2_000;
const MINIMUM_VIRTUALIZER_DIMENSION_PX = 1;

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function normalizeMaximumDigitWidth(value) {
  const candidate = Number(value);
  return Number.isInteger(candidate)
    && candidate >= MINIMUM_DIGIT_WIDTH_PX
    && candidate <= MAXIMUM_DIGIT_WIDTH_PX
    ? candidate
    : undefined;
}

function canonicalDimension(value) {
  const candidate = Number(value);
  return Number.isFinite(candidate)
    && candidate >= 0
    && candidate <= MAXIMUM_CANONICAL_DIMENSION
    ? candidate
    : undefined;
}

function pixelDimension(value) {
  const candidate = Number(value);
  return Number.isFinite(candidate) && candidate >= 0 ? candidate : undefined;
}

/** Convert canonical Excel character width (`wch`) to unscaled CSS pixels. */
export function excelCharacterWidthToCssPixels(width, maximumDigitWidthPx = DEFAULT_MAXIMUM_DIGIT_WIDTH_PX) {
  const wch = canonicalDimension(width);
  const mdw = normalizeMaximumDigitWidth(maximumDigitWidthPx);
  if (wch === undefined || mdw === undefined) return undefined;
  if (wch === 0) return 0;
  const outerWidth = Math.trunc(((wch * mdw + 5) / mdw) * 256) / 256;
  return Math.trunc(((256 * outerWidth + Math.trunc(128 / mdw)) / 256) * mdw);
}

/** Convert a SheetJS raw/OOXML stored width to unscaled CSS pixels. */
export function excelStoredWidthToCssPixels(width, maximumDigitWidthPx = DEFAULT_MAXIMUM_DIGIT_WIDTH_PX) {
  const storedWidth = canonicalDimension(width);
  const mdw = normalizeMaximumDigitWidth(maximumDigitWidthPx);
  if (storedWidth === undefined || mdw === undefined) return undefined;
  if (storedWidth === 0) return 0;
  return Math.trunc(((256 * storedWidth + Math.trunc(128 / mdw)) / 256) * mdw);
}

/** Convert unscaled CSS pixels back to canonical Excel character width (`wch`). */
export function cssPixelsToExcelCharacterWidth(pixels, maximumDigitWidthPx = DEFAULT_MAXIMUM_DIGIT_WIDTH_PX) {
  const cssPixels = pixelDimension(pixels);
  const mdw = normalizeMaximumDigitWidth(maximumDigitWidthPx);
  if (cssPixels === undefined || mdw === undefined) return undefined;
  if (cssPixels === 0) return 0;
  const width = Math.max(0, Math.trunc((((cssPixels - 5) / mdw) * 100) + 0.5) / 100);
  return width <= MAXIMUM_CANONICAL_DIMENSION ? width : undefined;
}

/** Normalize a SheetJS column record to canonical `wch`. */
export function sheetJsColumnToCharacterWidth(column, fallbackMdw = DEFAULT_MAXIMUM_DIGIT_WIDTH_PX) {
  if (!isRecord(column)) return undefined;
  const explicitWch = canonicalDimension(column.wch);
  if (explicitWch !== undefined) return explicitWch;
  const mdw = normalizeMaximumDigitWidth(column.MDW)
    ?? normalizeMaximumDigitWidth(fallbackMdw)
    ?? DEFAULT_MAXIMUM_DIGIT_WIDTH_PX;
  const explicitPixels = pixelDimension(column.wpx);
  if (explicitPixels !== undefined) return cssPixelsToExcelCharacterWidth(explicitPixels, mdw);
  const storedPixels = excelStoredWidthToCssPixels(column.width, mdw);
  return storedPixels === undefined
    ? undefined
    : cssPixelsToExcelCharacterWidth(storedPixels, mdw);
}

export function pointsToCssPixels(points) {
  const value = canonicalDimension(points);
  return value === undefined ? undefined : value * 96 / 72;
}

export function cssPixelsToPoints(pixels) {
  const value = pixelDimension(pixels);
  if (value === undefined) return undefined;
  const points = Math.round((value * 72 / 96) * 100) / 100;
  return points <= MAXIMUM_CANONICAL_DIMENSION ? points : undefined;
}

export function sheetJsRowToPoints(row) {
  if (!isRecord(row)) return undefined;
  const explicitPoints = canonicalDimension(row.hpt);
  if (explicitPoints !== undefined) return explicitPoints;
  const pixels = pixelDimension(row.hpx);
  return pixels === undefined ? undefined : cssPixelsToPoints(pixels);
}

function workbookCharacterWidths(workbook) {
  if (!isRecord(workbook) || !Array.isArray(workbook.worksheets)) return [];
  const widths = [];
  for (const worksheet of workbook.worksheets) {
    const fields = isRecord(worksheet) && isRecord(worksheet.table) && Array.isArray(worksheet.table.fields)
      ? worksheet.table.fields
      : [];
    for (const field of fields) {
      const width = isRecord(field) ? canonicalDimension(field.width) : undefined;
      if (width !== undefined && width > 0) widths.push(width);
    }
  }
  return widths;
}

export function inferMaximumDigitWidth(widths) {
  if (!Array.isArray(widths)) return undefined;
  const samples = widths
    .map(canonicalDimension)
    .filter((value) => value !== undefined && value > 0 && Math.abs(value - Math.round(value)) > 1e-9);
  if (samples.length < 8) return undefined;
  const candidates = [];
  for (let mdw = MINIMUM_DIGIT_WIDTH_PX; mdw <= MAXIMUM_DIGIT_WIDTH_PX; mdw += 1) {
    const error = samples.reduce(
      (total, width) => total + Math.abs(width * mdw - Math.round(width * mdw)),
      0,
    ) / samples.length;
    candidates.push({ mdw, error });
  }
  candidates.sort((left, right) => left.error - right.error || left.mdw - right.mdw);
  const [best, second] = candidates;
  if (!best || !second || best.error > 0.025) return undefined;
  const uniquelyBetter = best.error === 0
    ? second.error > 0
    : second.error >= best.error * 1.8;
  return uniquelyBetter ? best.mdw : undefined;
}

export function resolveNexcelMaximumDigitWidth(workbook) {
  const extensions = isRecord(workbook) && isRecord(workbook.extensions)
    ? workbook.extensions
    : null;
  const canonicalExtension = extensions?.[NEXCEL_LAYOUT_EXTENSION_KEY];
  const compatibleKeys = canonicalExtension === undefined && extensions
    ? Object.keys(extensions)
      .filter((key) => NEXCEL_LAYOUT_EXTENSION_PATTERN.test(key))
      .sort()
    : [];
  const extension = canonicalExtension ?? (
    compatibleKeys.length === 1 ? extensions[compatibleKeys[0]] : undefined
  );
  const extensionMdw = isRecord(extension)
    ? normalizeMaximumDigitWidth(extension.maximum_digit_width_px)
    : undefined;
  if (extensionMdw !== undefined) {
    return { maximumDigitWidthPx: extensionMdw, source: "extension" };
  }
  const inferred = inferMaximumDigitWidth(workbookCharacterWidths(workbook));
  if (inferred !== undefined) {
    return { maximumDigitWidthPx: inferred, source: "inferred" };
  }
  return { maximumDigitWidthPx: DEFAULT_MAXIMUM_DIGIT_WIDTH_PX, source: "fallback" };
}

/** Build per-worksheet base-pixel maps without mutating canonical data. */
export function hydrateNexcelRuntimeDimensions(table, workbook) {
  const { maximumDigitWidthPx, source } = resolveNexcelMaximumDigitWidth(workbook);
  const colWidths = {};
  const rowHeights = {};
  const fields = isRecord(table) && Array.isArray(table.fields) ? table.fields : [];
  const rows = isRecord(table) && Array.isArray(table.rows) ? table.rows : [];

  for (const field of fields) {
    if (!isRecord(field) || !Number.isSafeInteger(field.id)) continue;
    const width = excelCharacterWidthToCssPixels(field.width, maximumDigitWidthPx);
    if (width === undefined) continue;
    colWidths[field.id] = field.hidden === true && width === 0
      ? SOURCE_HIDDEN_COLUMN_REVIEW_FLOOR_PX
      : Math.max(MINIMUM_VIRTUALIZER_DIMENSION_PX, width);
  }
  for (const row of rows) {
    if (!isRecord(row) || !Number.isSafeInteger(row.id)) continue;
    const height = pointsToCssPixels(row.height);
    if (height === undefined) continue;
    rowHeights[row.id] = row.hidden === true && height === 0
      ? SOURCE_HIDDEN_ROW_REVIEW_FLOOR_PX
      : Math.max(MINIMUM_VIRTUALIZER_DIMENSION_PX, height);
  }

  return { colWidths, rowHeights, maximumDigitWidthPx, maximumDigitWidthSource: source };
}
