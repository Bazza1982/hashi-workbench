import JSZip from 'jszip';
import * as XLSX from 'xlsx';

function appendBefore(xml, closingTag, content) {
  if (!xml.includes(closingTag)) throw new Error(`Synthetic fixture cannot find ${closingTag}`);
  return xml.replace(closingTag, `${content}${closingTag}`);
}

export async function createSyntheticXlsmFixture({
  activeFeatures = true,
  activeFormula = true,
  fidelityMetadata = true,
  macroSheet = false,
} = {}) {
  const visible = XLSX.utils.aoa_to_sheet([
    ['Synthetic report', null, 'Status'],
    [1, null, true],
    [2, null, false],
  ]);
  visible.B2 = { t: 'n', v: 3, f: 'SUM(A2:A3)' };
  if (activeFormula) visible.D2 = { t: 'n', f: 'WEBSERVICE("https://formula.invalid/data")' };
  visible.A2.z = '#,##0.00';
  visible['!rows'] = [{ hpt: 24 }, { hpt: 18 }];
  visible['!cols'] = [{ wch: 22 }, { wch: 14 }, { wch: 12 }, { wch: 16 }];
  visible['!merges'] = [XLSX.utils.decode_range('A1:B1')];
  visible['!ref'] = activeFormula ? 'A1:D3' : 'A1:C3';
  const hidden = XLSX.utils.aoa_to_sheet([
    ['Synthetic hidden heading', 'Review'],
    ['Hidden value', 7],
  ]);
  const veryHidden = XLSX.utils.aoa_to_sheet([
    ['Synthetic very hidden heading'],
    ['Very hidden value'],
  ]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, visible, 'Visible');
  XLSX.utils.book_append_sheet(workbook, hidden, 'Hidden');
  XLSX.utils.book_append_sheet(workbook, veryHidden, 'VeryHidden');
  workbook.Workbook = {
    Sheets: [
      { name: 'Visible', Hidden: 0 },
      { name: 'Hidden', Hidden: 1 },
      { name: 'VeryHidden', Hidden: 2 },
    ],
    WBProps: { date1904: false },
    WBView: [{ activeTab: 0 }],
  };
  const base = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx', cellStyles: true });
  const zip = await JSZip.loadAsync(base);
  let sheetXml = await zip.file('xl/worksheets/sheet1.xml').async('string');
  if (!/xmlns:r=/u.test(sheetXml)) sheetXml = sheetXml.replace('<worksheet ', '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ');
  if (activeFormula) sheetXml = sheetXml.replace(/(<c r="D2"[^>]*><f>[^<]+<\/f>)<v>[^<]*<\/v>/u, '$1');
  if (fidelityMetadata) sheetXml = sheetXml.replace('</sheetData>', '</sheetData><sheetProtection sheet="1"/>');
  zip.file('xl/worksheets/sheet1.xml', appendBefore(sheetXml, '</worksheet>', '<drawing r:id="rIdDrawing1"/>'));
  zip.file('xl/worksheets/_rels/sheet1.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdDrawing1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>`);
  zip.file('xl/drawings/drawing1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:row>0</xdr:row></xdr:from><xdr:to><xdr:col>2</xdr:col><xdr:row>2</xdr:row></xdr:to><xdr:pic/><xdr:clientData/></xdr:twoCellAnchor>
</xdr:wsDr>`);
  zip.file('xl/calcChain.xml', '<?xml version="1.0" encoding="UTF-8"?><calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><c r="B2" i="1"/></calcChain>');
  let workbookRels = await zip.file('xl/_rels/workbook.xml.rels').async('string');
  workbookRels = appendBefore(workbookRels, '</Relationships>', `
  <Relationship Id="rIdVbaSynthetic" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/>
  <Relationship Id="rIdExternalSynthetic" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink" Target="https://external.invalid/synthetic.xlsx" TargetMode="External"/>`);
  if (macroSheet) {
    workbookRels = appendBefore(workbookRels, '</Relationships>', `
  <Relationship Id="rIdMacroSheetSynthetic" Type="http://schemas.microsoft.com/office/2006/relationships/xlMacrosheet" Target="macrosheets/sheet1.xml"/>`);
    zip.file('xl/macrosheets/sheet1.xml', '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>');
    let workbookXml = await zip.file('xl/workbook.xml').async('string');
    workbookXml = workbookXml.replace('</sheets>', '<sheet name="MacroSheet" sheetId="4" r:id="rIdMacroSheetSynthetic"/></sheets>');
    zip.file('xl/workbook.xml', workbookXml);
  }
  zip.file('xl/_rels/workbook.xml.rels', workbookRels);
  if (fidelityMetadata) {
    let workbookXml = await zip.file('xl/workbook.xml').async('string');
    workbookXml = workbookXml.replace('<sheets>', '<workbookProtection lockStructure="1"/><sheets>');
    workbookXml = workbookXml.replace('</sheets>', '</sheets><definedNames><definedName name="SyntheticRange">Visible!$A$1:$A$3</definedName></definedNames>');
    zip.file('xl/workbook.xml', workbookXml);
  }
  let contentTypes = await zip.file('[Content_Types].xml').async('string');
  contentTypes = contentTypes.replace(
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
    'application/vnd.ms-excel.sheet.macroEnabled.main+xml',
  );
  contentTypes = appendBefore(contentTypes, '</Types>', `
  <Override PartName="/xl/vbaProject.bin" ContentType="application/vnd.ms-office.vbaProject"/>
  <Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>
  <Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/>
  ${macroSheet ? '<Override PartName="/xl/macrosheets/sheet1.xml" ContentType="application/vnd.ms-excel.macrosheet+xml"/>' : ''}`);
  zip.file('[Content_Types].xml', contentTypes);
  zip.file('xl/vbaProject.bin', Buffer.from('SYNTHETIC-INERT-VBA-PRESENCE-MARKER', 'utf8'));
  if (activeFeatures) {
    zip.file('xl/activeX/activeX1.bin', Buffer.from('SYNTHETIC-INERT-ACTIVEX', 'utf8'));
    zip.file('xl/embeddings/oleObject1.bin', Buffer.from('SYNTHETIC-INERT-OLE', 'utf8'));
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

export function replaceZipEntryName(bytes, currentName, replacementName) {
  if (Buffer.byteLength(currentName) !== Buffer.byteLength(replacementName)) throw new Error('Synthetic ZIP entry names must have equal byte length.');
  const output = Buffer.from(bytes);
  let replaced = 0;
  for (let offset = 0; offset <= output.length - currentName.length; offset += 1) {
    if (output.subarray(offset, offset + currentName.length).toString('utf8') === currentName) {
      output.write(replacementName, offset, currentName.length, 'utf8');
      replaced += 1;
    }
  }
  if (replaced < 2) throw new Error('Synthetic ZIP entry name was not found in both headers.');
  return output;
}

export function replaceFirstZipEntryName(bytes, currentName, replacementName) {
  if (Buffer.byteLength(currentName) !== Buffer.byteLength(replacementName)) throw new Error('Synthetic ZIP entry names must have equal byte length.');
  const output = Buffer.from(bytes);
  const offset = output.indexOf(Buffer.from(currentName, 'utf8'));
  if (offset < 0) throw new Error('Synthetic ZIP entry name was not found.');
  output.write(replacementName, offset, currentName.length, 'utf8');
  return output;
}

export function markZipEntriesEncrypted(bytes) {
  const output = Buffer.from(bytes);
  for (let offset = 0; offset <= output.length - 10; offset += 1) {
    const signature = output.readUInt32LE(offset);
    if (signature === 0x04034b50) output.writeUInt16LE(output.readUInt16LE(offset + 6) | 0x1, offset + 6);
    if (signature === 0x02014b50) output.writeUInt16LE(output.readUInt16LE(offset + 8) | 0x1, offset + 8);
  }
  return output;
}

export async function createCompressionBombXlsmFixture() {
  const zip = await JSZip.loadAsync(await createSyntheticXlsmFixture({ activeFeatures: false }));
  zip.file('xl/synthetic-compression-bomb.bin', Buffer.alloc(2 * 1024 * 1024));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
}

export async function createDtdXlsmFixture() {
  const zip = await JSZip.loadAsync(await createSyntheticXlsmFixture({ activeFeatures: false }));
  const workbookXml = await zip.file('xl/workbook.xml').async('string');
  zip.file('xl/workbook.xml', workbookXml.replace(/<\?xml[^>]*>/u, '$&<!DOCTYPE workbook [<!ENTITY synthetic "forbidden">]>'));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
