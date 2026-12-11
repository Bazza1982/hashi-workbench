import { attachmentUrl } from './imageViewerPolicy.js';
import {fileShareContentUrl} from '../../../shared/fileshare_contract.js';

export const ATTACHMENT_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;

const TEXT_EXTENSIONS = new Set([
  '.json', '.log', '.md', '.markdown', '.ndjson', '.txt', '.xml', '.yaml', '.yml',
]);

function mediaType(attachment) {
  return String(attachment?.mime_type || attachment?.media_type || '')
    .split(';', 1)[0].trim().toLowerCase();
}

export function fileExtension(attachment) {
  const filename = String(attachment?.filename || '').toLowerCase();
  const index = filename.lastIndexOf('.');
  return index >= 0 ? filename.slice(index) : '';
}

const CSV_MEDIA_TYPES = new Set(['text/csv', 'application/csv']);

// One predicate for "this attachment is comma separated": the viewer picks the
// parser with it and the sheet parser's text branch reads it, so an attachment
// that only declares text/csv (no .csv extension) is not sent down the download
// path while the parser is told nothing.
export function isCsvAttachment(attachment) {
  return fileExtension(attachment) === '.csv' || CSV_MEDIA_TYPES.has(mediaType(attachment));
}

// Office documents get their own lazily-loaded viewers. A .csv belongs here too:
// the sheet viewer renders the same rows as a real table instead of the raw
// comma-separated text a <pre> block shows.
const OFFICE_EXTENSIONS = new Map([
  ['.docx', 'docx'],
  ['.xlsx', 'sheet'],
  ['.xls', 'sheet'],
  ['.csv', 'sheet'],
  ['.pptx', 'slides'],
]);

const OFFICE_MEDIA_TYPES = new Map([
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/msword', 'docx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'sheet'],
  ['application/vnd.ms-excel', 'sheet'],
  ['text/csv', 'sheet'],
  ['application/csv', 'sheet'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'slides'],
]);

export function attachmentOfficeKind(attachment) {
  const type = mediaType(attachment);
  const byType = OFFICE_MEDIA_TYPES.get(type);
  if (byType) return byType;
  return OFFICE_EXTENSIONS.get(fileExtension(attachment)) || '';
}

export function attachmentPreviewKind(attachment) {
  const type = mediaType(attachment);
  const office = attachmentOfficeKind(attachment);
  if (office) return office;
  const modality = String(attachment?.modality || attachment?.kind || '').trim().toLowerCase();
  if (modality === 'image' || type.startsWith('image/')) return 'image';
  if (modality === 'audio' || modality === 'voice' || type.startsWith('audio/')) return 'audio';
  if (modality === 'video' || type.startsWith('video/')) return 'video';
  if (type === 'application/pdf' || fileExtension(attachment) === '.pdf') return 'pdf';
  if (
    type.startsWith('text/')
    || type === 'application/json'
    || type === 'application/ld+json'
    || type === 'application/x-ndjson'
    || type.endsWith('+json')
    || TEXT_EXTENSIONS.has(fileExtension(attachment))
  ) return 'text';
  return 'unsupported';
}

export function attachmentSourceUrl(agentId, attachment) {
  const local = String(
    attachment?.localAudioDataUrl || attachment?.localVideoDataUrl || attachment?.localImageDataUrl || '',
  );
  if (/^data:(?:audio|video|image)\/[a-z0-9.+-]+;base64,[a-z0-9+/]+=*$/iu.test(local)) return local;
  return attachmentUrl(agentId, attachment);
}

export function attachmentDownloadUrl(agentId, attachment) {
  if(attachment?.file_share_id)return fileShareContentUrl(attachment.file_share_id,true);
  const source = attachmentUrl(agentId, attachment);
  return source ? `${source}?download=1` : '';
}

export function attachmentPreviewText(text, attachment) {
  const value = String(text ?? '');
  const type = mediaType(attachment);
  const isJson = type === 'application/json' || type === 'application/ld+json'
    || type.endsWith('+json') || fileExtension(attachment) === '.json';
  if (!isJson) return value;
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

export function attachmentViewerLabel(attachment) {
  return attachment?.filename || attachment?.caption || attachment?.kind || attachment?.modality || 'attachment';
}
