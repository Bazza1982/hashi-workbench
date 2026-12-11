import * as XLSX from 'xlsx';

import { OfficePreviewError } from './officeBytes.js';

export const ATTACHMENT_SHEET_MAX_ROWS = 2000;
export const ATTACHMENT_SHEET_MAX_COLUMNS = 60;

const ZIP_MAGIC = [0x50, 0x4b];
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0];
const WORKBOOK_PART = 'xl/workbook.xml';
const DELIMITERS = [',', ';', '\t'];

function cellText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 19).replace('T', ' ');
  return String(value);
}

function startsWith(bytes, magic) {
  if (bytes.length < magic.length) return false;
  return magic.every((byte, index) => bytes[index] === byte);
}

function hasAscii(bytes, needle) {
  const pattern = Array.from(needle, (character) => character.charCodeAt(0));
  const last = bytes.length - pattern.length;
  outer: for (let start = 0; start <= last; start += 1) {
    for (let index = 0; index < pattern.length; index += 1) {
      if (bytes[start + index] !== pattern[index]) continue outer;
    }
    return true;
  }
  return false;
}

// A .xlsx is a zip that carries a workbook part; a .xls is an OLE container.
// Anything else is text, and text is only a spreadsheet when the attachment is
// declared as CSV. Without this check the parser's own format guessing turns a
// plain-text file into a "successful" one-cell sheet.
export function sheetFormat(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (startsWith(bytes, ZIP_MAGIC)) return 'xlsx';
  if (startsWith(bytes, OLE_MAGIC)) return 'xls';
  return 'text';
}

function parseDelimited(source, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += character;
      }
      continue;
    }
    if (character === '"') {
      quoted = true;
      continue;
    }
    if (character === delimiter) {
      row.push(field);
      field = '';
      continue;
    }
    if (character === '\r' || character === '\n') {
      if (character === '\r' && source[index + 1] === '\n') index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      continue;
    }
    field += character;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// Delimiters inside a quoted field are data, not structure: `Account;"Name, City"`
// is two columns, and counting the comma inside the quotes would make it a
// one-column comma file.
function countDelimiters(line, delimiter) {
  let count = 0;
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        index += 1;
        continue;
      }
      quoted = !quoted;
      continue;
    }
    if (!quoted && character === delimiter) count += 1;
  }
  return count;
}

// The first record is not the first physical line: a quoted field may carry
// line breaks of its own. Counting on the first line loses every delimiter
// after the break, so a semicolon file is read as a single comma column.
function firstRecord(text) {
  const source = String(text).replace(/^[\r\n]+/, '');
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '"') {
      if (quoted && source[index + 1] === '"') {
        index += 1;
        continue;
      }
      quoted = !quoted;
      continue;
    }
    if (!quoted && (character === '\n' || character === '\r')) return source.slice(0, index);
  }
  return source;
}

function detectDelimiter(text) {
  const record = firstRecord(text);
  let best = ',';
  let bestCount = 0;
  for (const delimiter of DELIMITERS) {
    const count = countDelimiters(record, delimiter);
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  }
  return best;
}

function trimRows(rows) {
  const kept = rows
    .slice(0, ATTACHMENT_SHEET_MAX_ROWS)
    .map((row) => (Array.isArray(row) ? row.slice(0, ATTACHMENT_SHEET_MAX_COLUMNS).map(cellText) : []))
    .filter((row) => row.some((cell) => cell !== ''));
  return { rows: kept, truncated: rows.length > ATTACHMENT_SHEET_MAX_ROWS };
}

export function csvToSheets(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.some((byte) => byte === 0)) throw new OfficePreviewError('office_parse_failed');
  const text = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
  if (text.trim() === '') throw new OfficePreviewError('office_parse_failed');
  const { rows, truncated } = trimRows(parseDelimited(text, detectDelimiter(text)));
  if (rows.length === 0) throw new OfficePreviewError('office_parse_failed');
  return [{ name: 'CSV', rows, truncated }];
}

export function sheetToSheets(buffer, options = {}) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const format = sheetFormat(bytes);
  if (format === 'text') {
    if (!options.csv) throw new OfficePreviewError('office_parse_failed');
    return csvToSheets(bytes);
  }
  if (format === 'xlsx' && !hasAscii(bytes, WORKBOOK_PART)) throw new OfficePreviewError('office_parse_failed');
  const book = XLSX.read(bytes, { type: 'array' });
  const names = Array.isArray(book.SheetNames) ? book.SheetNames : [];
  return names.map((name) => {
    const rows = XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, blankrows: false, defval: '' });
    const { rows: kept, truncated } = trimRows(rows);
    return { name, rows: kept, truncated };
  });
}
