import crypto from 'node:crypto';
import path from 'node:path';

import JSZip from 'jszip';

import {
  OfficePackageError,
  inspectCentralDirectory,
  parseRelationships,
  xmlText,
} from './office_package_inspector.js';

export const DOCX_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function fail(code, message, status = 422, details = {}) {
  throw new OfficePackageError(code, message, status, details);
}

function diagnosticId(digest, ordinal, code) {
  const suffix = crypto
    .createHash('sha256')
    .update(`${digest}:${ordinal}:${code}`, 'utf8')
    .digest('hex')
    .slice(0, 24);
  return `diag_word_${suffix}`;
}

function diagnostic(digest, ordinal, code, severity, reviewDisposition, count) {
  return {
    diagnostic_id: diagnosticId(digest, ordinal, code),
    code,
    severity,
    review_disposition: reviewDisposition,
    scope: { kind: 'document' },
    ...(Number.isSafeInteger(count) ? { count } : {}),
  };
}

function statusForDiagnostics(diagnostics) {
  if (diagnostics.some((item) => item.severity === 'error')) return 'blocked';
  if (diagnostics.some((item) => item.review_disposition === 'required')) return 'review_required';
  return 'ready';
}

function declaredMediaType(value) {
  return String(value || '').split(';')[0].trim().toLowerCase();
}

export async function inspectWordPackage(input, { filename = '', mediaType = '' } = {}) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  const digest = crypto.createHash('sha256').update(bytes).digest('hex');
  const central = inspectCentralDirectory(bytes);
  let zip;
  try {
    zip = await JSZip.loadAsync(bytes, { checkCRC32: true, createFolders: false });
  } catch {
    fail('word_import_corrupt_package', 'Word package could not be integrity-checked.');
  }

  const contentTypes = await xmlText(zip, '[Content_Types].xml', { required: true });
  const rootRelationshipsXml = await xmlText(zip, '_rels/.rels', { required: true });
  const documentXml = await xmlText(zip, 'word/document.xml', { required: true });
  const names = central.entries.map((entry) => entry.name);
  const lowerNames = names.map((name) => name.toLowerCase());
  const macroPresent = lowerNames.some((name) => name === 'word/vbaproject.bin')
    || /macroEnabled\.main\+xml/iu.test(contentTypes);
  if (macroPresent) {
    fail('word_import_macro_format_unsupported', 'Macro-enabled Word documents are not supported.', 415);
  }
  const rootRelationships = parseRelationships(rootRelationshipsXml);
  const officeDocument = rootRelationships.find((item) => /\/officeDocument$/iu.test(item.type));
  if (
    !officeDocument
    || officeDocument.external
    || !/^\/?word\/document\.xml$/iu.test(officeDocument.target)
    || !/wordprocessingml\.document\.main\+xml/iu.test(contentTypes)
    || !/<(?:\w+:)?document\b/iu.test(documentXml)
  ) {
    fail('word_import_format_invalid', 'OOXML package is not a DOCX Word document.', 415);
  }

  let externalRelationshipCount = 0;
  for (const relationshipName of names.filter((name) => name.toLowerCase().endsWith('.rels'))) {
    const relationshipXml = await xmlText(zip, relationshipName);
    if (relationshipXml) {
      externalRelationshipCount += parseRelationships(relationshipXml)
        .filter((item) => item.external).length;
    }
  }
  const settingsXml = await xmlText(zip, 'word/settings.xml');
  const commentsXml = await xmlText(zip, 'word/comments.xml');
  const footnotesXml = await xmlText(zip, 'word/footnotes.xml');
  const endnotesXml = await xmlText(zip, 'word/endnotes.xml');
  const commentCount = (commentsXml?.match(/<(?:\w+:)?comment\b/giu) || []).length;
  const noteCount = [footnotesXml, endnotesXml].reduce((total, xml) => (
    total + [...String(xml || '').matchAll(
      /<(?:\w+:)?(?:footnote|endnote)\b[^>]*(?:\w+:)?id\s*=\s*["'](\d+)["']/giu,
    )].length
  ), 0);
  const featureInventory = {
    header_footer_part_count: lowerNames.filter((name) => /^word\/(?:header|footer)\d+\.xml$/u.test(name)).length,
    image_part_count: lowerNames.filter((name) => name.startsWith('word/media/') && !name.endsWith('/')).length,
    comment_count: commentCount,
    footnote_endnote_count: noteCount,
    embedded_object_count: lowerNames.filter((name) => name.startsWith('word/embeddings/') && !name.endsWith('/')).length,
    activex_count: lowerNames.filter((name) => name.startsWith('word/activex/') && !name.endsWith('/') && !name.endsWith('.rels')).length,
    custom_xml_part_count: lowerNames.filter((name) => /^customxml\/item\d+\.xml$/u.test(name)).length,
    external_relationship_count: externalRelationshipCount,
    alternate_chunk_count: (documentXml.match(/<(?:\w+:)?altChunk\b/giu) || []).length,
    tracked_change_count: (documentXml.match(/<(?:\w+:)?(?:ins|del|moveFrom|moveTo)\b/giu) || []).length,
    document_protection_present: /<(?:\w+:)?documentProtection\b/iu.test(settingsXml || ''),
  };
  const diagnostics = [];
  const add = (code, severity, disposition, count) => diagnostics.push(diagnostic(
    digest,
    diagnostics.length,
    code,
    severity,
    disposition,
    count,
  ));
  if (featureInventory.activex_count > 0) {
    add('wordo.import.activex_ignored', 'warning', 'required', featureInventory.activex_count);
  }
  if (featureInventory.embedded_object_count > 0) {
    add('wordo.import.embedded_object_ignored', 'warning', 'required', featureInventory.embedded_object_count);
  }
  if (featureInventory.external_relationship_count > 0) {
    add('wordo.import.external_relationship_ignored', 'warning', 'required', featureInventory.external_relationship_count);
  }
  if (featureInventory.alternate_chunk_count > 0) {
    add('wordo.import.alternate_content_flattened', 'warning', 'required', featureInventory.alternate_chunk_count);
  }
  if (featureInventory.header_footer_part_count > 0) {
    add('wordo.import.header_footer_preview_only', 'warning', 'required', featureInventory.header_footer_part_count);
  }
  if (featureInventory.comment_count > 0) {
    add('wordo.import.comments_not_editable', 'warning', 'required', featureInventory.comment_count);
  }
  if (featureInventory.custom_xml_part_count > 0) {
    add('wordo.import.custom_xml_inventory_only', 'warning', 'required', featureInventory.custom_xml_part_count);
  }
  if (featureInventory.footnote_endnote_count > 0) {
    add('wordo.import.notes_may_be_flattened', 'warning', 'recommended', featureInventory.footnote_endnote_count);
  }
  if (featureInventory.tracked_change_count > 0) {
    add('wordo.import.tracked_changes_may_be_flattened', 'warning', 'recommended', featureInventory.tracked_change_count);
  }
  if (featureInventory.document_protection_present) {
    add('wordo.import.protection_inventory_only', 'info', 'recommended', 1);
  }

  const extension = path.extname(String(filename || '')).toLowerCase();
  const declared = declaredMediaType(mediaType);
  if (
    extension !== '.docx'
    || (declared && declared !== 'application/octet-stream' && declared !== DOCX_MEDIA_TYPE)
  ) {
    add('wordo.import.mime_content_mismatch', 'warning', 'required', 1);
  }

  return {
    format: 'docx',
    mediaType: DOCX_MEDIA_TYPE,
    sha256: digest,
    sizeBytes: bytes.length,
    expandedBytes: central.expandedTotal,
    featureInventory,
    diagnostics,
    status: statusForDiagnostics(diagnostics),
  };
}
