import crypto from 'node:crypto';
import path from 'node:path';

import JSZip from 'jszip';
import { SaxesParser } from 'saxes';

import { deterministicNexcelId } from '../shared/nexcel_workbook_contract.js';

export const OFFICE_IMPORT_LIMITS = Object.freeze({
  uploadBytes: 64 * 1024 * 1024,
  zipEntries: 4_096,
  entryExpandedBytes: 32 * 1024 * 1024,
  totalExpandedBytes: 256 * 1024 * 1024,
  compressionRatio: 200,
  xmlBytes: 8 * 1024 * 1024,
  xmlDepth: 128,
  xmlAttributes: 512,
  worksheets: 256,
  diagnostics: 500,
});

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const XLSX_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const XLSM_MEDIA_TYPE = 'application/vnd.ms-excel.sheet.macroEnabled.12';

export class OfficePackageError extends Error {
  constructor(code, message, status = 422, details = {}) {
    super(message);
    this.name = 'OfficePackageError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function fail(code, message, status = 422, details = {}) {
  throw new OfficePackageError(code, message, status, details);
}

function safePackagePath(name) {
  if (
    typeof name !== 'string'
    || name.length === 0
    || name.length > 1_024
    || name.includes('\0')
    || name.includes('\\')
    || name.startsWith('/')
    || /^[A-Za-z]:/u.test(name)
  ) return null;
  const normalized = path.posix.normalize(name);
  if (normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) return null;
  return normalized.replace(/^\.\//u, '');
}

function findEndOfCentralDirectory(bytes) {
  const minimum = Math.max(0, bytes.length - 65_557);
  for (let offset = bytes.length - 22; offset >= minimum; offset -= 1) {
    if (bytes.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
  }
  return -1;
}

export function inspectCentralDirectory(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 22 || bytes.length > OFFICE_IMPORT_LIMITS.uploadBytes) {
    fail('office_import_size_invalid', 'Office source size is outside the supported limit.', 413);
  }
  if (bytes.readUInt32LE(0) !== LOCAL_SIGNATURE) {
    fail('office_import_format_invalid', 'Office source is not an OOXML ZIP package.', 415);
  }
  const eocd = findEndOfCentralDirectory(bytes);
  if (eocd < 0) fail('office_import_corrupt_package', 'Office package central directory is missing.');
  const disk = bytes.readUInt16LE(eocd + 4);
  const centralDisk = bytes.readUInt16LE(eocd + 6);
  const diskEntries = bytes.readUInt16LE(eocd + 8);
  const totalEntries = bytes.readUInt16LE(eocd + 10);
  const centralBytes = bytes.readUInt32LE(eocd + 12);
  const centralOffset = bytes.readUInt32LE(eocd + 16);
  const commentBytes = bytes.readUInt16LE(eocd + 20);
  if (disk !== 0 || centralDisk !== 0 || diskEntries !== totalEntries) {
    fail('office_import_multidisk_unsupported', 'Multi-disk Office packages are not supported.');
  }
  if (totalEntries === 0xffff || centralBytes === 0xffffffff || centralOffset === 0xffffffff) {
    fail('office_import_zip64_unsupported', 'ZIP64 Office packages are outside the supported bounds.', 413);
  }
  if (totalEntries < 1 || totalEntries > OFFICE_IMPORT_LIMITS.zipEntries) {
    fail('office_import_zip_limit_exceeded', 'Office package contains too many entries.', 413);
  }
  if (eocd + 22 + commentBytes > bytes.length || centralOffset + centralBytes > eocd) {
    fail('office_import_corrupt_package', 'Office package directory bounds are invalid.');
  }
  const entries = [];
  const names = new Set();
  let cursor = centralOffset;
  let expandedTotal = 0;
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > eocd || bytes.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
      fail('office_import_corrupt_package', 'Office package entry directory is invalid.');
    }
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const compressedBytes = bytes.readUInt32LE(cursor + 20);
    const expandedBytes = bytes.readUInt32LE(cursor + 24);
    const nameBytes = bytes.readUInt16LE(cursor + 28);
    const extraBytes = bytes.readUInt16LE(cursor + 30);
    const entryCommentBytes = bytes.readUInt16LE(cursor + 32);
    const startDisk = bytes.readUInt16LE(cursor + 34);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const end = cursor + 46 + nameBytes + extraBytes + entryCommentBytes;
    if (end > eocd || nameBytes === 0) fail('office_import_corrupt_package', 'Office package entry bounds are invalid.');
    if ((flags & 0x1) !== 0) fail('office_import_encrypted_package', 'Encrypted Office packages are not supported.', 422);
    if (startDisk !== 0 || compressedBytes === 0xffffffff || expandedBytes === 0xffffffff || localOffset === 0xffffffff) {
      fail('office_import_zip64_unsupported', 'ZIP64 Office entries are outside the supported bounds.', 413);
    }
    if (![0, 8].includes(method)) fail('office_import_compression_unsupported', 'Office package uses an unsupported compression method.');
    if (expandedBytes > OFFICE_IMPORT_LIMITS.entryExpandedBytes) fail('office_import_zip_limit_exceeded', 'An Office package entry is too large.', 413);
    if (expandedBytes > 0 && expandedBytes / Math.max(1, compressedBytes) > OFFICE_IMPORT_LIMITS.compressionRatio) {
      fail('office_import_zip_limit_exceeded', 'Office package compression ratio is unsafe.', 413);
    }
    expandedTotal += expandedBytes;
    if (expandedTotal > OFFICE_IMPORT_LIMITS.totalExpandedBytes) fail('office_import_zip_limit_exceeded', 'Office package expands beyond the supported limit.', 413);
    const rawName = bytes.subarray(cursor + 46, cursor + 46 + nameBytes).toString('utf8');
    const name = safePackagePath(rawName);
    if (!name) fail('office_import_path_invalid', 'Office package contains an unsafe entry path.');
    const canonicalName = name.toLowerCase();
    if (names.has(canonicalName)) fail('office_import_duplicate_entry', 'Office package contains duplicate canonical entry paths.');
    names.add(canonicalName);
    if (localOffset + 30 > centralOffset || bytes.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      fail('office_import_corrupt_package', 'Office package local entry header is invalid.');
    }
    const localFlags = bytes.readUInt16LE(localOffset + 6);
    const localMethod = bytes.readUInt16LE(localOffset + 8);
    const localNameBytes = bytes.readUInt16LE(localOffset + 26);
    const localExtraBytes = bytes.readUInt16LE(localOffset + 28);
    if (localFlags !== flags || localMethod !== method || localNameBytes !== nameBytes) {
      fail('office_import_corrupt_package', 'Office package local and central entry metadata disagree.');
    }
    const localNameStart = localOffset + 30;
    const localNameEnd = localNameStart + localNameBytes;
    if (localNameEnd > centralOffset) fail('office_import_corrupt_package', 'Office package local entry name is out of bounds.');
    const localRawName = bytes.subarray(localNameStart, localNameEnd).toString('utf8');
    if (localRawName !== rawName || safePackagePath(localRawName) !== name) {
      fail('office_import_corrupt_package', 'Office package local and central entry names disagree.');
    }
    const compressedStart = localOffset + 30 + localNameBytes + localExtraBytes;
    if (compressedStart + compressedBytes > centralOffset) fail('office_import_corrupt_package', 'Office package entry data is out of bounds.');
    entries.push({ name, compressedBytes, expandedBytes, method });
    cursor = end;
  }
  if (cursor !== centralOffset + centralBytes) fail('office_import_corrupt_package', 'Office package central directory length is inconsistent.');
  return { entries, expandedTotal };
}

function attribute(node, localName) {
  for (const value of Object.values(node.attributes || {})) {
    if (value?.local === localName || value?.name === localName || value?.name?.endsWith(`:${localName}`)) return value.value;
  }
  return undefined;
}

export function parseXml(xml, handlers = {}) {
  if (Buffer.byteLength(xml, 'utf8') > OFFICE_IMPORT_LIMITS.xmlBytes) fail('office_import_xml_limit_exceeded', 'Office XML part is too large.', 413);
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(xml)) fail('office_import_xml_entity_forbidden', 'Office XML entities and DTDs are forbidden.');
  const parser = new SaxesParser({ xmlns: true, fragment: false });
  let depth = 0;
  parser.on('opentag', (node) => {
    depth += 1;
    if (depth > OFFICE_IMPORT_LIMITS.xmlDepth || Object.keys(node.attributes || {}).length > OFFICE_IMPORT_LIMITS.xmlAttributes) {
      fail('office_import_xml_limit_exceeded', 'Office XML structure exceeds safe limits.', 413);
    }
    handlers.open?.(node, depth);
  });
  parser.on('text', (value) => handlers.text?.(value, depth));
  parser.on('closetag', (node) => {
    handlers.close?.(node, depth);
    depth -= 1;
  });
  parser.on('error', () => fail('office_import_xml_invalid', 'Office XML part is malformed.'));
  try {
    parser.write(xml).close();
  } catch (error) {
    if (error instanceof OfficePackageError) throw error;
    fail('office_import_xml_invalid', 'Office XML part is malformed.');
  }
}

export async function xmlText(zip, name, { required = false } = {}) {
  const entry = zip.file(name);
  if (!entry) {
    if (required) fail('office_import_package_part_missing', 'Office package is missing a required part.');
    return null;
  }
  const xml = await entry.async('string');
  parseXml(xml);
  return xml;
}

export function parseRelationships(xml) {
  const relationships = [];
  parseXml(xml, {
    open(node) {
      if (node.local !== 'Relationship') return;
      const id = attribute(node, 'Id');
      const type = attribute(node, 'Type');
      const target = attribute(node, 'Target');
      if (id && type && target) relationships.push({ id, type, target, external: attribute(node, 'TargetMode') === 'External' });
    },
  });
  return relationships;
}

function parseWorkbookMetadata(xml) {
  const sheets = [];
  let activeTab = 0;
  let definedNameCount = 0;
  let workbookProtectionCount = 0;
  parseXml(xml, {
    open(node) {
      if (node.local === 'workbookView') {
        const parsed = Number.parseInt(attribute(node, 'activeTab') || '0', 10);
        if (Number.isSafeInteger(parsed) && parsed >= 0) activeTab = parsed;
      } else if (node.local === 'definedName') {
        definedNameCount += 1;
      } else if (node.local === 'workbookProtection') {
        workbookProtectionCount += 1;
      } else if (node.local === 'sheet') {
        const name = attribute(node, 'name');
        const sourceSheetId = attribute(node, 'sheetId');
        const relationshipId = attribute(node, 'id');
        const state = attribute(node, 'state') || 'visible';
        if (!['visible', 'hidden', 'veryHidden'].includes(state)) {
          fail('office_import_visibility_invalid', 'Workbook contains an invalid worksheet visibility state.');
        }
        if (name && relationshipId) sheets.push({
          name,
          sourceSheetId: /^\d+$/u.test(sourceSheetId || '') ? Number(sourceSheetId) : sourceSheetId,
          relationshipId,
          visibility: state === 'veryHidden' ? 'very_hidden' : state,
        });
      }
    },
  });
  return { sheets, activeTab, definedNameCount, workbookProtectionCount };
}

function worksheetMarkupInventory(xml) {
  const inventory = { formulaCount: 0, protectionCount: 0 };
  parseXml(xml, {
    open(node) {
      if (node.local === 'f') inventory.formulaCount += 1;
      if (node.local === 'sheetProtection') inventory.protectionCount += 1;
    },
  });
  return inventory;
}

function relationshipPartName(sourcePart) {
  return path.posix.join(path.posix.dirname(sourcePart), '_rels', `${path.posix.basename(sourcePart)}.rels`);
}

function resolvePackageTarget(sourcePart, target) {
  if (typeof target !== 'string' || target.includes('\\') || target.includes('\0')) return null;
  const resolved = target.startsWith('/')
    ? path.posix.normalize(target.slice(1))
    : path.posix.normalize(path.posix.join(path.posix.dirname(sourcePart), target));
  return safePackagePath(resolved);
}

function parseDrawingAnchors(xml) {
  const anchors = [];
  let current = null;
  let coordinate = null;
  let text = '';
  parseXml(xml, {
    open(node) {
      if (['twoCellAnchor', 'oneCellAnchor', 'absoluteAnchor'].includes(node.local)) current = { kind: 'drawing', from: {}, to: {} };
      if (!current) return;
      if (node.local === 'from' || node.local === 'to') coordinate = node.local;
      if (node.local === 'pic') current.kind = 'image';
      else if (node.local === 'graphicFrame') current.kind = 'chart';
      else if (node.local === 'sp' && current.kind === 'drawing') current.kind = 'shape';
      if (coordinate && (node.local === 'row' || node.local === 'col')) text = '';
    },
    text(value) { if (coordinate) text += value; },
    close(node) {
      if (current && coordinate && (node.local === 'row' || node.local === 'col')) {
        const parsed = Number.parseInt(text.trim(), 10);
        if (Number.isSafeInteger(parsed) && parsed >= 0) current[coordinate][node.local] = parsed;
        text = '';
      }
      if (node.local === 'from' || node.local === 'to') coordinate = null;
      if (current && ['twoCellAnchor', 'oneCellAnchor', 'absoluteAnchor'].includes(node.local)) {
        if (Number.isSafeInteger(current.from.row) && Number.isSafeInteger(current.from.col)) anchors.push(current);
        current = null;
      }
    },
  });
  return anchors;
}

function diagnostic(digest, ordinal, code, severity, reviewDisposition, scope = { kind: 'workbook' }, count) {
  return {
    diagnostic_id: deterministicNexcelId('diag', `${digest}:${ordinal}:${code}`),
    code,
    severity,
    review_disposition: reviewDisposition,
    scope,
    ...(Number.isSafeInteger(count) ? { count } : {}),
  };
}

function statusForDiagnostics(diagnostics) {
  if (diagnostics.some((item) => item.severity === 'error')) return 'blocked';
  if (diagnostics.some((item) => item.review_disposition === 'required')) return 'review_required';
  return 'ready';
}

export async function inspectOfficePackage(input, { filename = '', mediaType = '' } = {}) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  const digest = crypto.createHash('sha256').update(bytes).digest('hex');
  const central = inspectCentralDirectory(bytes);
  let zip;
  try {
    zip = await JSZip.loadAsync(bytes, { checkCRC32: true, createFolders: false });
  } catch {
    fail('office_import_corrupt_package', 'Office package could not be integrity-checked.');
  }
  const contentTypes = await xmlText(zip, '[Content_Types].xml', { required: true });
  await xmlText(zip, '_rels/.rels', { required: true });
  const workbookXml = await xmlText(zip, 'xl/workbook.xml', { required: true });
  const workbookRelsXml = await xmlText(zip, 'xl/_rels/workbook.xml.rels', { required: true });
  if (!/spreadsheetml/iu.test(contentTypes) || !/<(?:\w+:)?workbook\b/iu.test(workbookXml)) {
    fail('office_import_format_invalid', 'OOXML package is not a spreadsheet workbook.', 415);
  }
  const names = central.entries.map((entry) => entry.name);
  const lowerNames = names.map((name) => name.toLowerCase());
  const vbaProjectPresent = lowerNames.some((name) => name === 'xl/vbaproject.bin');
  const macroEnabledContent = /macroEnabled\.main\+xml/iu.test(contentTypes);
  const format = vbaProjectPresent || macroEnabledContent ? 'xlsm' : 'xlsx';
  const detectedMediaType = format === 'xlsm' ? XLSM_MEDIA_TYPE : XLSX_MEDIA_TYPE;
  const workbookRels = parseRelationships(workbookRelsXml);
  const relById = new Map(workbookRels.map((item) => [item.id, item]));
  const workbookMetadata = parseWorkbookMetadata(workbookXml);
  const sheets = workbookMetadata.sheets;
  if (sheets.length < 1 || sheets.length > OFFICE_IMPORT_LIMITS.worksheets) fail('office_import_worksheet_limit', 'Workbook sheet count is outside the supported limit.', 413);
  const sheetMetadata = [];
  let macroRelationshipCount = 0;
  let dialogRelationshipCount = 0;
  let unsupportedSheetCount = 0;
  let sheetProtectionCount = 0;
  for (const [sourcePosition, sheet] of sheets.entries()) {
    const relation = relById.get(sheet.relationshipId);
    const relationType = String(relation?.type || '');
    if (/\/(?:xl)?macrosheet$/iu.test(relationType)) {
      macroRelationshipCount += 1;
      continue;
    }
    if (/\/(?:xl)?dialogsheet$/iu.test(relationType)) {
      dialogRelationshipCount += 1;
      continue;
    }
    if (!/\/worksheet$/u.test(relationType)) {
      unsupportedSheetCount += 1;
      continue;
    }
    const sheetPath = relation && !relation.external ? resolvePackageTarget('xl/workbook.xml', relation.target) : null;
    if (!sheetPath || !zip.file(sheetPath)) fail('office_import_package_part_missing', 'Workbook worksheet relationship is invalid.');
    const sheetXml = await xmlText(zip, sheetPath, { required: true });
    const markupInventory = worksheetMarkupInventory(sheetXml);
    sheetProtectionCount += markupInventory.protectionCount;
    const relationshipName = relationshipPartName(sheetPath);
    const relationshipXml = await xmlText(zip, relationshipName);
    const relationships = relationshipXml ? parseRelationships(relationshipXml) : [];
    const drawingAnchors = [];
    for (const relationship of relationships) {
      if (!relationship.external && /\/drawing$/u.test(relationship.type)) {
        const drawingPath = resolvePackageTarget(sheetPath, relationship.target);
        const drawingXml = drawingPath ? await xmlText(zip, drawingPath) : null;
        if (drawingXml) drawingAnchors.push(...parseDrawingAnchors(drawingXml));
      }
    }
    sheetMetadata.push({
      ...sheet,
      position: sheetMetadata.length,
      sourcePosition,
      path: sheetPath,
      drawingAnchors,
      formulaMarkupCount: markupInventory.formulaCount,
    });
  }
  if (sheetMetadata.length < 1) fail('office_import_worksheet_limit', 'Workbook has no supported ordinary worksheets.', 422);
  let externalRelationshipCount = 0;
  for (const name of names.filter((entryName) => entryName.endsWith('.rels'))) {
    const xml = await xmlText(zip, name);
    if (xml) externalRelationshipCount += parseRelationships(xml).filter((item) => item.external).length;
  }
  const featureInventory = {
    worksheet_count: sheetMetadata.length,
    hidden_worksheet_count: sheetMetadata.filter((sheet) => sheet.visibility === 'hidden').length,
    very_hidden_worksheet_count: sheetMetadata.filter((sheet) => sheet.visibility === 'very_hidden').length,
    formula_count: 0,
    merged_range_count: 0,
    drawing_count: sheetMetadata.reduce((count, sheet) => count + sheet.drawingAnchors.length, 0),
    vba_project_present: vbaProjectPresent,
    macro_sheet_count: Math.max(lowerNames.filter((name) => name.startsWith('xl/macrosheets/') && name.endsWith('.xml')).length, macroRelationshipCount),
    dialog_sheet_count: Math.max(lowerNames.filter((name) => name.startsWith('xl/dialogsheets/') && name.endsWith('.xml')).length, dialogRelationshipCount),
    unsupported_sheet_count: unsupportedSheetCount,
    external_link_count: Math.max(lowerNames.filter((name) => name.startsWith('xl/externallinks/') && name.endsWith('.xml')).length, externalRelationshipCount),
    connection_count: lowerNames.filter((name) => name === 'xl/connections.xml').length,
    activex_count: lowerNames.filter((name) => name.startsWith('xl/activex/') && !name.endsWith('/') && !name.endsWith('.rels')).length,
    embedded_object_count: lowerNames.filter((name) => name.startsWith('xl/embeddings/') && !name.endsWith('/')).length,
    calculation_chain_present: lowerNames.includes('xl/calcchain.xml'),
    vba_signature_present: lowerNames.some((name) => name.includes('vbaprojectsignature')),
    defined_name_count: workbookMetadata.definedNameCount,
    protection_count: workbookMetadata.workbookProtectionCount + sheetProtectionCount,
    custom_xml_part_count: lowerNames.filter((name) => /^customxml\/item\d+\.xml$/u.test(name)).length,
    query_table_count: lowerNames.filter((name) => name.startsWith('xl/querytables/') && name.endsWith('.xml')).length,
    chart_part_count: lowerNames.filter((name) => name.startsWith('xl/charts/') && name.endsWith('.xml')).length,
    image_part_count: lowerNames.filter((name) => name.startsWith('xl/media/') && !name.endsWith('/')).length,
  };
  const diagnostics = [];
  const add = (code, severity, disposition, scope, count) => diagnostics.push(diagnostic(digest, diagnostics.length, code, severity, disposition, scope, count));
  if (featureInventory.vba_project_present) add('nexcel.import.vba_present', 'warning', 'required', { kind: 'workbook' }, 1);
  if (featureInventory.macro_sheet_count > 0 || featureInventory.dialog_sheet_count > 0) add('nexcel.import.macro_sheet_present', 'warning', 'required', { kind: 'workbook' }, featureInventory.macro_sheet_count + featureInventory.dialog_sheet_count);
  if (featureInventory.unsupported_sheet_count > 0) add('nexcel.import.unsupported_sheet_type', 'warning', 'required', { kind: 'workbook' }, featureInventory.unsupported_sheet_count);
  if (featureInventory.activex_count > 0) add('nexcel.import.activex_present', 'warning', 'required', { kind: 'workbook' }, featureInventory.activex_count);
  if (featureInventory.embedded_object_count > 0) add('nexcel.import.embedded_object_present', 'warning', 'required', { kind: 'workbook' }, featureInventory.embedded_object_count);
  if (featureInventory.external_link_count > 0) add('nexcel.import.external_link_present', 'warning', 'required', { kind: 'workbook' }, featureInventory.external_link_count);
  if (featureInventory.connection_count > 0) add('nexcel.import.connection_present', 'warning', 'required', { kind: 'workbook' }, featureInventory.connection_count);
  if (featureInventory.query_table_count > 0) add('nexcel.import.query_table_present', 'warning', 'required', { kind: 'workbook' }, featureInventory.query_table_count);
  if (featureInventory.defined_name_count > 0) add('nexcel.import.defined_name_inventory_only', 'warning', 'required', { kind: 'workbook' }, featureInventory.defined_name_count);
  if (featureInventory.protection_count > 0) add('nexcel.import.protection_inventory_only', 'warning', 'required', { kind: 'workbook' }, featureInventory.protection_count);
  if (featureInventory.custom_xml_part_count > 0) add('nexcel.import.custom_xml_inventory_only', 'warning', 'required', { kind: 'workbook' }, featureInventory.custom_xml_part_count);
  for (const sheet of sheetMetadata) {
    if (sheet.visibility === 'hidden') add('nexcel.import.hidden_sheet_exposed', 'info', 'none', { kind: 'worksheet', source_sheet_id: sheet.sourceSheetId });
    if (sheet.visibility === 'very_hidden') add('nexcel.import.very_hidden_sheet_exposed', 'info', 'none', { kind: 'worksheet', source_sheet_id: sheet.sourceSheetId });
  }
  if (featureInventory.drawing_count > 0) add('nexcel.import.drawing_inventory_only', 'warning', 'required', { kind: 'workbook' }, featureInventory.drawing_count);
  const extension = path.extname(String(filename)).toLowerCase();
  const declared = String(mediaType || '').split(';')[0].trim().toLowerCase();
  const mismatch = (extension === '.xlsm' && format !== 'xlsm')
    || (extension === '.xlsx' && format !== 'xlsx')
    || (declared && declared !== 'application/octet-stream' && declared !== detectedMediaType.toLowerCase());
  if (mismatch) add('nexcel.import.mime_content_mismatch', 'warning', 'required', { kind: 'workbook' });
  return {
    format,
    mediaType: detectedMediaType,
    sha256: digest,
    sizeBytes: bytes.length,
    expandedBytes: central.expandedTotal,
    sheets: sheetMetadata,
    activeSourcePosition: workbookMetadata.activeTab,
    featureInventory,
    diagnostics,
    status: statusForDiagnostics(diagnostics),
  };
}
