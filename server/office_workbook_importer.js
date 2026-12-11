import * as XLSX from 'xlsx';

import {
  NEXCEL_WORKBOOK_CONTRACT_VERSION,
  NEXCEL_WORKBOOK_LIMITS,
  deterministicNexcelId,
  validateNexcelEnvelope,
} from '../shared/nexcel_workbook_contract.js';
import {
  NEXCEL_LAYOUT_EXTENSION_KEY,
  normalizeMaximumDigitWidth,
  sheetJsColumnToCharacterWidth,
  sheetJsRowToPoints,
} from '../shared/nexcel_workbook_dimensions.js';
import { OfficePackageError } from './office_package_inspector.js';

const MAX_PROJECTED_ROWS = 100_000;
const MAX_PROJECTED_COLUMNS = 16_384;
const MAX_PROJECTED_CELLS = 1_000_000;
const ACTIVE_FORMULA = /(?:\b(?:WEBSERVICE|FILTERXML|RTD|DDE|HYPERLINK|CALL|REGISTER\.ID)\s*\(|\[[^\]]+\]|(?:https?|ftp):\/\/|\\\\|['"][^'"\r\n]+['"]\s*\|\s*['"])/iu;

function statusForDiagnostics(diagnostics) {
  if (diagnostics.some((item) => item.severity === 'error')) return 'blocked';
  if (diagnostics.some((item) => item.review_disposition === 'required')) return 'review_required';
  return 'ready';
}

function columnName(index) {
  let value = index + 1;
  let output = '';
  while (value > 0) {
    value -= 1;
    output = String.fromCharCode(65 + (value % 26)) + output;
    value = Math.floor(value / 26);
  }
  return output;
}

function typedValue(value, type, formatted) {
  if (value === undefined || value === null) return { value_type: 'blank' };
  if (value instanceof Date && !Number.isNaN(value.getTime())) return { value_type: 'date', value: value.toISOString() };
  if (type === 'n' && typeof value === 'number' && Number.isFinite(value)) return { value_type: 'number', value };
  if (type === 'b' || typeof value === 'boolean') return { value_type: 'boolean', value: Boolean(value) };
  if (type === 'd') {
    const parsed = value instanceof Date ? value : new Date(value);
    return Number.isNaN(parsed.getTime())
      ? { value_type: 'text', value: String(formatted ?? value) }
      : { value_type: 'date', value: parsed.toISOString() };
  }
  if (type === 'e') return { value_type: 'error', value: String(formatted ?? value) };
  return { value_type: 'text', value: String(value) };
}

function fieldTypeForCells(cells) {
  if (cells.some((cell) => cell?.f)) return 'formula';
  const types = new Set(cells.map((cell) => cell?.t).filter(Boolean));
  if (types.size === 1 && types.has('n')) return 'number';
  if (types.size === 1 && types.has('b')) return 'boolean';
  if (types.size === 1 && types.has('d')) return 'date';
  return 'text';
}

function normalizedColor(value) {
  const rgb = typeof value === 'string' ? value : value?.rgb;
  if (typeof rgb !== 'string') return undefined;
  const normalized = rgb.replace(/^#/u, '').toUpperCase();
  return /^(?:[0-9A-F]{6}|[0-9A-F]{8})$/u.test(normalized) ? `#${normalized}` : undefined;
}

function normalizedFont(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const font = {};
  if (typeof value.name === 'string' && value.name) font.name = value.name.slice(0, 120);
  if (typeof value.sz === 'number' && Number.isFinite(value.sz) && value.sz >= 1 && value.sz <= 409) font.size = value.sz;
  if (value.bold === true || value.b === true) font.bold = true;
  if (value.italic === true || value.i === true) font.italic = true;
  if (value.underline === true || value.u === true) font.underline = true;
  if (value.strike === true) font.strike = true;
  const color = normalizedColor(value.color);
  if (color) font.color = color;
  return Object.keys(font).length > 0 ? font : undefined;
}

function normalizedFill(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const fill = {};
  const pattern = value.patternType ?? value.pattern;
  if (typeof pattern === 'string' && pattern && pattern !== 'none') fill.pattern = pattern.slice(0, 40);
  const foreground = normalizedColor(value.fgColor ?? value.foreground);
  const background = normalizedColor(value.bgColor ?? value.background);
  if (foreground) fill.foreground = foreground;
  if (background) fill.background = background;
  return Object.keys(fill).length > 0 ? fill : undefined;
}

function normalizedBorder(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const border = {};
  for (const side of ['left', 'right', 'top', 'bottom', 'diagonal']) {
    const source = value[side];
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    const normalized = {};
    if (typeof source.style === 'string' && source.style) normalized.style = source.style.slice(0, 40);
    const color = normalizedColor(source.color);
    if (color) normalized.color = color;
    if (Object.keys(normalized).length > 0) border[side] = normalized;
  }
  return Object.keys(border).length > 0 ? border : undefined;
}

function safeStyle(cell, digest, styles, styleKeys) {
  if (!cell || typeof cell !== 'object') return { styleRef: undefined, unsupported: false };
  const source = cell.s && typeof cell.s === 'object' && !Array.isArray(cell.s) ? cell.s : {};
  const style = {};
  if (typeof cell.z === 'string' && cell.z && cell.z !== 'General') style.number_format = cell.z.slice(0, 240);
  const alignment = source.alignment && typeof source.alignment === 'object' ? source.alignment : source;
  const horizontal = String(alignment.horizontal ?? '').replaceAll('-', '_').toLowerCase();
  const vertical = String(alignment.vertical ?? '').replaceAll('-', '_').toLowerCase();
  if (['general', 'left', 'center', 'right', 'fill', 'justify', 'center_continuous', 'distributed'].includes(horizontal)) style.horizontal_alignment = horizontal;
  if (['top', 'center', 'bottom', 'justify', 'distributed'].includes(vertical)) style.vertical_alignment = vertical;
  if (alignment.wrapText === true || alignment.wrap_text === true) style.wrap_text = true;
  const font = normalizedFont(source.font);
  const fill = normalizedFill(source.fill ?? source);
  const border = normalizedBorder(source.border);
  if (font) style.font = font;
  if (fill) style.fill = fill;
  if (border) style.border = border;
  const recognized = new Set(['alignment', 'horizontal', 'vertical', 'wrapText', 'wrap_text', 'font', 'fill', 'border', 'patternType', 'pattern', 'fgColor', 'bgColor', 'foreground', 'background']);
  const unsupported = Object.keys(source).some((key) => !recognized.has(key));
  if (Object.keys(style).length === 0) return { styleRef: undefined, unsupported };
  const normalized = JSON.stringify(style);
  if (!styleKeys.has(normalized)) {
    if (styles.length >= NEXCEL_WORKBOOK_LIMITS.styles) throw new OfficePackageError('office_import_style_limit_exceeded', 'Workbook contains too many distinct styles.', 413);
    const styleId = deterministicNexcelId('sty', `${digest}:${normalized}`);
    styleKeys.set(normalized, styleId);
    styles.push({ style_id: styleId, ...style });
  }
  return { styleRef: styleKeys.get(normalized), unsupported };
}

function collectBounds(worksheet, drawingAnchors) {
  let minRow = Number.POSITIVE_INFINITY;
  let maxRow = -1;
  let minCol = Number.POSITIVE_INFINITY;
  let maxCol = -1;
  let populatedCells = 0;
  for (const key of Object.keys(worksheet)) {
    if (key.startsWith('!')) continue;
    let address;
    try { address = XLSX.utils.decode_cell(key); } catch { continue; }
    if (!Number.isSafeInteger(address.r) || !Number.isSafeInteger(address.c)) continue;
    minRow = Math.min(minRow, address.r);
    maxRow = Math.max(maxRow, address.r);
    minCol = Math.min(minCol, address.c);
    maxCol = Math.max(maxCol, address.c);
    populatedCells += 1;
  }
  for (const merge of worksheet['!merges'] || []) {
    minRow = Math.min(minRow, merge.s.r);
    maxRow = Math.max(maxRow, merge.e.r);
    minCol = Math.min(minCol, merge.s.c);
    maxCol = Math.max(maxCol, merge.e.c);
  }
  for (const drawing of drawingAnchors || []) {
    if (Number.isSafeInteger(drawing?.from?.row) && Number.isSafeInteger(drawing?.from?.col)) {
      minRow = Math.min(minRow, drawing.from.row);
      maxRow = Math.max(maxRow, drawing.to?.row ?? drawing.from.row);
      minCol = Math.min(minCol, drawing.from.col);
      maxCol = Math.max(maxCol, drawing.to?.col ?? drawing.from.col);
    }
  }
  if (maxRow < 0 || maxCol < 0) return { minRow: 0, maxRow: -1, minCol: 0, maxCol: -1, populatedCells: 0 };
  return { minRow: Math.max(0, minRow), maxRow, minCol: Math.max(0, minCol), maxCol, populatedCells };
}

function makeDiagnostic(digest, ordinal, code, severity, reviewDisposition, scope, count) {
  return {
    diagnostic_id: deterministicNexcelId('diag', `${digest}:import:${ordinal}:${code}`),
    code,
    severity,
    review_disposition: reviewDisposition,
    scope,
    ...(Number.isSafeInteger(count) ? { count } : {}),
  };
}

function asBuffer(input) {
  return Buffer.isBuffer(input) ? input : Buffer.from(input || []);
}

export function importOfficeWorkbook(input, inspection, { now = () => new Date().toISOString() } = {}) {
  const bytes = asBuffer(input);
  let source;
  try {
    source = XLSX.read(bytes, {
      type: 'buffer',
      cellFormula: true,
      cellDates: true,
      cellNF: true,
      cellStyles: true,
      bookVBA: false,
      WTF: false,
    });
  } catch {
    throw new OfficePackageError('office_import_parse_failed', 'Workbook values could not be parsed safely.', 422);
  }
  const parserSheetNames = Array.isArray(source.SheetNames) ? source.SheetNames : [];
  const sourceNames = inspection.sheets.map((sheet) => sheet.name);
  if (new Set(sourceNames).size !== sourceNames.length || sourceNames.some((name) => !parserSheetNames.includes(name) || !source.Sheets[name])) {
    throw new OfficePackageError('office_import_sheet_inventory_mismatch', 'Workbook sheet inventory is inconsistent.', 422);
  }
  const digest = inspection.sha256;
  const workbookId = deterministicNexcelId('wbk', digest);
  const styles = [];
  const styleKeys = new Map();
  const diagnostics = inspection.diagnostics.slice(0, NEXCEL_WORKBOOK_LIMITS.diagnostics - 1).map((item) => ({ ...item, scope: { ...item.scope } }));
  let diagnosticsTruncated = inspection.diagnostics.length >= NEXCEL_WORKBOOK_LIMITS.diagnostics;
  const featureInventory = { ...inspection.featureInventory };
  let formulaCount = 0;
  let mergeCount = 0;
  let activeFormulaCount = 0;
  let cachedFormulaCount = 0;
  let missingFormulaCacheCount = 0;
  let styledCellCount = 0;
  let unsupportedStyleCount = 0;
  let rowDimensionCount = 0;
  let columnDimensionCount = 0;
  let totalProjectedCells = 0;
  let detectedMaximumDigitWidth;
  let dimensionColumnObserved = false;
  let consistentMaximumDigitWidth = true;

  const worksheets = sourceNames.map((name, position) => {
    const sourceSheet = source.Sheets[name];
    if (!sourceSheet || typeof sourceSheet !== 'object') throw new OfficePackageError('office_import_parse_failed', 'Workbook worksheet could not be parsed.', 422);
    const inventorySheet = inspection.sheets[position];
    if (inventorySheet.name !== name) throw new OfficePackageError('office_import_sheet_inventory_mismatch', 'Workbook sheet order or names are inconsistent.', 422);
    const worksheetId = deterministicNexcelId('wks', `${digest}:sheet:${position}:${inventorySheet.sourceSheetId ?? name}`);
    const tableId = deterministicNexcelId('tbl', `${digest}:table:${position}`);
    const bounds = collectBounds(sourceSheet, inventorySheet.drawingAnchors);
    const rowSpan = bounds.maxRow >= bounds.minRow ? bounds.maxRow - bounds.minRow + 1 : 0;
    const columnSpan = bounds.maxCol >= bounds.minCol ? bounds.maxCol - bounds.minCol + 1 : 0;
    const projectedGridCells = rowSpan * columnSpan;
    if (rowSpan > MAX_PROJECTED_ROWS || columnSpan > MAX_PROJECTED_COLUMNS || bounds.populatedCells > MAX_PROJECTED_CELLS || projectedGridCells > MAX_PROJECTED_CELLS) {
      throw new OfficePackageError('office_import_workbook_limit_exceeded', 'Workbook grid is outside the safe import bounds.', 413);
    }
    totalProjectedCells += projectedGridCells;
    if (totalProjectedCells > MAX_PROJECTED_CELLS) throw new OfficePackageError('office_import_workbook_limit_exceeded', 'Workbook projected grid contains too many cells.', 413);
    const sourceCellsByColumn = new Map();
    for (const key of Object.keys(sourceSheet)) {
      if (key.startsWith('!')) continue;
      let address;
      try { address = XLSX.utils.decode_cell(key); } catch { continue; }
      const list = sourceCellsByColumn.get(address.c) || [];
      list.push(sourceSheet[key]);
      sourceCellsByColumn.set(address.c, list);
    }
    const fields = [];
    const fieldByColumn = new Map();
    for (let column = bounds.minCol; column <= bounds.maxCol; column += 1) {
      const stableId = deterministicNexcelId('fld', `${digest}:sheet:${position}:column:${column}`);
      const field = {
        id: column - bounds.minCol + 1,
        stable_id: stableId,
        name: columnName(column),
        type: fieldTypeForCells(sourceCellsByColumn.get(column) || []),
        order: column - bounds.minCol + 1,
        primary: column === bounds.minCol,
        readOnly: false,
        source_column: column + 1,
      };
      const sourceColumn = sourceSheet['!cols']?.[column];
      const width = sheetJsColumnToCharacterWidth(sourceColumn);
      if (Number.isFinite(width) && width >= 0 && width <= 2_000) {
        field.width = width;
        columnDimensionCount += 1;
        dimensionColumnObserved = true;
        const maximumDigitWidth = normalizeMaximumDigitWidth(sourceColumn?.MDW);
        if (maximumDigitWidth === undefined) consistentMaximumDigitWidth = false;
        else if (detectedMaximumDigitWidth === undefined) detectedMaximumDigitWidth = maximumDigitWidth;
        else if (detectedMaximumDigitWidth !== maximumDigitWidth) consistentMaximumDigitWidth = false;
      }
      if (sourceColumn?.hidden === true) {
        field.hidden = true;
        if (field.width === undefined) columnDimensionCount += 1;
      }
      fields.push(field);
      fieldByColumn.set(column, field);
    }
    const rows = [];
    const rowBySource = new Map();
    for (let sourceRow = bounds.minRow; sourceRow <= bounds.maxRow; sourceRow += 1) {
      const stableId = deterministicNexcelId('row', `${digest}:sheet:${position}:row:${sourceRow}`);
      const row = {
        id: sourceRow - bounds.minRow + 1,
        stable_id: stableId,
        source_row: sourceRow + 1,
        order: `${String(sourceRow + 1).padStart(7, '0')}.00000`,
        cells: {},
      };
      const sourceRowDimension = sourceSheet['!rows']?.[sourceRow];
      const height = sheetJsRowToPoints(sourceRowDimension);
      if (Number.isFinite(height) && height >= 0 && height <= 2_000) {
        row.height = height;
        rowDimensionCount += 1;
      }
      if (sourceRowDimension?.hidden === true) {
        row.hidden = true;
        if (row.height === undefined) rowDimensionCount += 1;
      }
      rows.push(row);
      rowBySource.set(sourceRow, row);
    }
    for (const [column, field] of fieldByColumn.entries()) {
      for (let sourceRow = bounds.minRow; sourceRow <= bounds.maxRow; sourceRow += 1) {
        const address = XLSX.utils.encode_cell({ r: sourceRow, c: column });
        const sourceCell = sourceSheet[address];
        if (!sourceCell) continue;
        const { styleRef, unsupported } = safeStyle(sourceCell, digest, styles, styleKeys);
        if (styleRef) styledCellCount += 1;
        if (unsupported) unsupportedStyleCount += 1;
        if (typeof sourceCell.f === 'string' && sourceCell.f.length > 0) {
          formulaCount += 1;
          const cached = sourceCell.v === undefined || sourceCell.v === null
            ? undefined
            : typedValue(sourceCell.v, sourceCell.t, sourceCell.w);
          if (cached) cachedFormulaCount += 1;
          else missingFormulaCacheCount += 1;
          if (ACTIVE_FORMULA.test(sourceCell.f)) activeFormulaCount += 1;
          rowBySource.get(sourceRow).cells[field.stable_id] = {
            kind: 'formula',
            address,
            formula: sourceCell.f,
            ...(cached ? { cached_value: cached } : {}),
            cache_status: cached ? 'source_cached' : 'missing',
            ...(styleRef ? { style_ref: styleRef } : {}),
          };
        } else {
          rowBySource.get(sourceRow).cells[field.stable_id] = {
            kind: 'literal',
            address,
            ...typedValue(sourceCell.v, sourceCell.t, sourceCell.w),
            ...(styleRef ? { style_ref: styleRef } : {}),
          };
        }
      }
    }
    const mergedRanges = (sourceSheet['!merges'] || []).map((merge, mergeIndex) => {
      const startRow = rowBySource.get(merge.s.r);
      const endRow = rowBySource.get(merge.e.r);
      const startField = fieldByColumn.get(merge.s.c);
      const endField = fieldByColumn.get(merge.e.c);
      if (!startRow || !endRow || !startField || !endField) throw new OfficePackageError('office_import_merge_invalid', 'Merged range points outside the imported grid.', 422);
      return {
        range_id: deterministicNexcelId('mrg', `${digest}:sheet:${position}:merge:${mergeIndex}`),
        source_a1: XLSX.utils.encode_range(merge),
        start: { row_id: startRow.stable_id, field_id: startField.stable_id },
        end: { row_id: endRow.stable_id, field_id: endField.stable_id },
      };
    });
    mergeCount += mergedRanges.length;
    const drawings = (inventorySheet.drawingAnchors || []).map((drawing, drawingIndex) => {
      const fromRow = rowBySource.get(drawing.from.row);
      const fromField = fieldByColumn.get(drawing.from.col);
      if (!fromRow || !fromField) throw new OfficePackageError('office_import_drawing_anchor_invalid', 'Drawing anchor points outside the imported grid.', 422);
      const toRow = rowBySource.get(drawing.to?.row);
      const toField = fieldByColumn.get(drawing.to?.col);
      return {
        drawing_id: deterministicNexcelId('drw', `${digest}:sheet:${position}:drawing:${drawingIndex}`),
        kind: ['image', 'chart', 'shape'].includes(drawing.kind) ? drawing.kind : 'drawing',
        anchor: {
          from: { row_id: fromRow.stable_id, field_id: fromField.stable_id },
          ...(toRow && toField ? { to: { row_id: toRow.stable_id, field_id: toField.stable_id } } : {}),
        },
        fidelity: 'inventory_only',
      };
    });
    const sheetDiagnosticIds = diagnostics
      .filter((item) => item.scope?.source_sheet_id === inventorySheet.sourceSheetId)
      .map((item) => item.diagnostic_id);
    return {
      worksheet_id: worksheetId,
      source_sheet_id: inventorySheet.sourceSheetId ?? position + 1,
      name: name.slice(0, 240),
      position,
      kind: 'worksheet',
      visibility: inventorySheet.visibility,
      review_exposure: 'shown',
      table: { stable_id: tableId, model: 'worksheet_grid', fields, rows },
      merged_ranges: mergedRanges,
      drawings,
      diagnostic_ids: sheetDiagnosticIds,
    };
  });

  const addDiagnostic = (code, severity, disposition, scope, count) => {
    if (diagnostics.length >= NEXCEL_WORKBOOK_LIMITS.diagnostics - 1) {
      diagnosticsTruncated = true;
      return;
    }
    const item = makeDiagnostic(digest, diagnostics.length, code, severity, disposition, scope, count);
    diagnostics.push(item);
    if (scope?.worksheet_id) {
      const worksheet = worksheets.find((candidate) => candidate.worksheet_id === scope.worksheet_id);
      if (worksheet) worksheet.diagnostic_ids.push(item.diagnostic_id);
    }
  };
  if (cachedFormulaCount > 0) addDiagnostic('nexcel.import.cached_formula_preserved', 'info', 'none', { kind: 'workbook' }, cachedFormulaCount);
  if (missingFormulaCacheCount > 0) addDiagnostic('nexcel.import.formula_cache_missing', 'warning', 'recommended', { kind: 'workbook' }, missingFormulaCacheCount);
  if (activeFormulaCount > 0) addDiagnostic('nexcel.import.active_formula_reference', 'warning', 'required', { kind: 'workbook' }, activeFormulaCount);
  if (mergeCount > 0) addDiagnostic('nexcel.import.merged_range_preserved', 'info', 'none', { kind: 'workbook' }, mergeCount);
  if (unsupportedStyleCount > 0) addDiagnostic('nexcel.import.style_fidelity_partial', 'warning', 'required', { kind: 'workbook' }, unsupportedStyleCount);
  if (diagnosticsTruncated) diagnostics.push(makeDiagnostic(digest, diagnostics.length, 'nexcel.import.diagnostics_truncated', 'warning', 'required', { kind: 'workbook' }));
  featureInventory.formula_count = formulaCount;
  featureInventory.merged_range_count = mergeCount;
  featureInventory.drawing_count = worksheets.reduce((count, worksheet) => count + worksheet.drawings.length, 0);
  featureInventory.active_formula_reference_count = activeFormulaCount;
  featureInventory.styled_cell_count = styledCellCount;
  featureInventory.unsupported_style_count = unsupportedStyleCount;
  featureInventory.row_dimension_count = rowDimensionCount;
  featureInventory.column_dimension_count = columnDimensionCount;
  const activeSourceName = parserSheetNames[inspection.activeSourcePosition];
  const activeWorksheet = worksheets.find((worksheet) => worksheet.name === activeSourceName) || worksheets[0];
  const envelope = {
    envelope_version: 2,
    kasumi_type: 'nexcel',
    kasumi_version: '1.5.0-alpha.1',
    updated_at: now(),
    workbook: {
      contract_version: NEXCEL_WORKBOOK_CONTRACT_VERSION,
      workbook_id: workbookId,
      active_worksheet_id: activeWorksheet.worksheet_id,
      source_format: inspection.mediaType,
      calculation: {
        mode: 'cached_values_only',
        date_system: source.Workbook?.WBProps?.date1904 ? '1904' : '1900',
        calculation_chain_present: Boolean(featureInventory.calculation_chain_present),
      },
      styles,
      worksheets,
      import_report: {
        diagnostic_version: '1.0.0',
        status: statusForDiagnostics(diagnostics),
        source_sha256: `sha256:${digest}`,
        source_available: true,
        feature_inventory: featureInventory,
        diagnostics,
        diagnostics_truncated: diagnosticsTruncated,
      },
      extensions: dimensionColumnObserved
        && consistentMaximumDigitWidth
        && detectedMaximumDigitWidth !== undefined
        ? {
            [NEXCEL_LAYOUT_EXTENSION_KEY]: {
              maximum_digit_width_px: detectedMaximumDigitWidth,
            },
          }
        : {},
    },
  };
  const report = validateNexcelEnvelope(envelope);
  if (!report.valid || !report.writable) {
    throw new OfficePackageError('office_import_contract_invalid', 'Imported workbook failed the canonical contract.', 422, {
      diagnostics: report.diagnostics.slice(0, 50).map((item) => ({ code: item.code, json_pointer: item.json_pointer })),
      diagnostics_truncated: report.truncated,
    });
  }
  return envelope;
}
