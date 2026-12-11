import assert from 'node:assert/strict';
import test from 'node:test';

import {
  NEXCEL_LAYOUT_EXTENSION_KEY,
  cssPixelsToExcelCharacterWidth,
  cssPixelsToPoints,
  excelCharacterWidthToCssPixels,
  excelStoredWidthToCssPixels,
  hydrateNexcelRuntimeDimensions,
  inferMaximumDigitWidth,
  pointsToCssPixels,
  resolveNexcelMaximumDigitWidth,
  sheetJsColumnToCharacterWidth,
  sheetJsRowToPoints,
} from './nexcel_workbook_dimensions.js';

test('Excel character widths use the OOXML MDW conversion and round trip within one pixel', () => {
  assert.equal(excelCharacterWidthToCssPixels(8, 7), 61);
  assert.equal(excelCharacterWidthToCssPixels(8.43, 7), 64);
  assert.equal(cssPixelsToExcelCharacterWidth(64, 7), 8.43);
  for (const width of [0, 1.14, 8, 8.43, 22.71, 44.86]) {
    const pixels = excelCharacterWidthToCssPixels(width, 7);
    assert.notEqual(pixels, undefined);
    const reopenedWidth = cssPixelsToExcelCharacterWidth(pixels, 7);
    const reopenedPixels = excelCharacterWidthToCssPixels(reopenedWidth, 7);
    assert.ok(Math.abs(reopenedPixels - pixels) <= 1);
  }
});

test('SheetJS dimensions normalize wch, pixels, raw width and row pixel fallback', () => {
  assert.equal(sheetJsColumnToCharacterWidth({ wch: 22, wpx: 137, width: 22.83203125, MDW: 6 }), 22);
  assert.equal(sheetJsColumnToCharacterWidth({ wpx: 137, MDW: 6 }), 22);
  assert.equal(excelStoredWidthToCssPixels(22.83203125, 6), 137);
  assert.equal(sheetJsColumnToCharacterWidth({ width: 22.83203125, MDW: 6 }), 22);
  assert.equal(sheetJsRowToPoints({ hpt: 18, hpx: 24 }), 18);
  assert.equal(sheetJsRowToPoints({ hpx: 24 }), 18);
});

test('point and CSS pixel conversions preserve canonical row heights', () => {
  assert.equal(pointsToCssPixels(15), 20);
  assert.equal(pointsToCssPixels(18), 24);
  assert.equal(pointsToCssPixels(45), 60);
  assert.equal(cssPixelsToPoints(20), 15);
  assert.equal(cssPixelsToPoints(24), 18);
  assert.equal(cssPixelsToPoints(60), 45);
});

test('invalid dimensions never reach the runtime maps', () => {
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, -1, 2_001, 'not-a-number']) {
    assert.equal(excelCharacterWidthToCssPixels(value, 7), undefined);
    assert.equal(pointsToCssPixels(value), undefined);
  }
  assert.equal(excelCharacterWidthToCssPixels(8.43, 0), undefined);
  assert.equal(cssPixelsToExcelCharacterWidth(Number.POSITIVE_INFINITY, 7), undefined);
  assert.equal(cssPixelsToPoints(-1), undefined);
});

test('MDW resolution prefers a valid extension, then confident inference, then 7px fallback', () => {
  const inferredWidths = [61, 64, 72, 83, 95, 104, 117, 129, 143, 156, 168]
    .map((pixels) => cssPixelsToExcelCharacterWidth(pixels, 7));
  assert.equal(inferMaximumDigitWidth(inferredWidths), 7);
  const inferredWorkbook = {
    worksheets: [{ table: { fields: inferredWidths.map((width, index) => ({ id: index + 1, width })) } }],
    extensions: {},
  };
  assert.deepEqual(resolveNexcelMaximumDigitWidth(inferredWorkbook), {
    maximumDigitWidthPx: 7,
    source: 'inferred',
  });
  assert.deepEqual(resolveNexcelMaximumDigitWidth({
    ...inferredWorkbook,
    extensions: { [NEXCEL_LAYOUT_EXTENSION_KEY]: { maximum_digit_width_px: 6 } },
  }), { maximumDigitWidthPx: 6, source: 'extension' });
  assert.deepEqual(resolveNexcelMaximumDigitWidth({
    ...inferredWorkbook,
    extensions: { 'org.former.kasumi.nexcel.layout': { maximum_digit_width_px: 8 } },
  }), { maximumDigitWidthPx: 8, source: 'extension' });
  assert.deepEqual(resolveNexcelMaximumDigitWidth({ worksheets: [], extensions: {} }), {
    maximumDigitWidthPx: 7,
    source: 'fallback',
  });
});

test('worksheet hydration uses explicit dimensions, keeps missing fallbacks absent and exposes zero-sized hidden content', () => {
  const workbook = {
    worksheets: [],
    extensions: { [NEXCEL_LAYOUT_EXTENSION_KEY]: { maximum_digit_width_px: 7 } },
  };
  const hydrated = hydrateNexcelRuntimeDimensions({
    fields: [
      { id: 1, width: 8.43 },
      { id: 2 },
      { id: 3, width: 0, hidden: true },
      { id: 4, width: 0 },
    ],
    rows: [
      { id: 1, height: 18 },
      { id: 2 },
      { id: 3, height: 0, hidden: true },
      { id: 4, height: 0 },
    ],
  }, workbook);
  assert.deepEqual(hydrated.colWidths, { 1: 64, 3: 40, 4: 1 });
  assert.deepEqual(hydrated.rowHeights, { 1: 24, 3: 20, 4: 1 });
  assert.equal(hydrated.maximumDigitWidthPx, 7);
  assert.equal(hydrated.maximumDigitWidthSource, 'extension');
});
