import {fileShareDeviceContentUrl} from './fileshare_device_content.js';
// File Share is installation-owned; changing the selected HASHI never changes this library.
export const FILESHARE_ZIP_MAX_FILES = 64;
export const FILESHARE_ZIP_MAX_BYTES = 2 * 1024 ** 3;
export const FILESHARE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const TYPES = Object.freeze({
  jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', gif:'image/gif', webp:'image/webp', avif:'image/avif', bmp:'image/bmp',
  pdf:'application/pdf', mp4:'video/mp4', m4v:'video/mp4', webm:'video/webm', mov:'video/quicktime',
  mp3:'audio/mpeg', m4a:'audio/mp4', aac:'audio/aac', wav:'audio/wav', ogg:'audio/ogg', flac:'audio/flac',
  heic:'image/heic', heif:'image/heif', tif:'image/tiff', tiff:'image/tiff',
  svg:'image/svg+xml', html:'text/html', htm:'text/html',
  doc:'application/msword', docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  rtf:'application/rtf',
  xls:'application/vnd.ms-excel', xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm:'application/vnd.ms-excel.sheet.macroEnabled.12', xlsb:'application/vnd.ms-excel.sheet.binary.macroEnabled.12',
  ppt:'application/vnd.ms-powerpoint', pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppsx:'application/vnd.openxmlformats-officedocument.presentationml.slideshow', potx:'application/vnd.openxmlformats-officedocument.presentationml.template',
  zip:'application/zip', '7z':'application/x-7z-compressed', rar:'application/vnd.rar',
  tar:'application/x-tar', gz:'application/gzip', bz2:'application/x-bzip2', xz:'application/x-xz',
  txt:'text/plain', md:'text/plain', csv:'text/plain', json:'text/plain', log:'text/plain',
  yaml:'text/plain', yml:'text/plain', xml:'text/plain', js:'text/plain', py:'text/plain',
});
export function fileShareMediaType(name) {
  return TYPES[String(name || '').split('.').pop().toLowerCase()] || 'application/octet-stream';
}
export function fileSharePreviewKind(file) {
  const type = fileShareMediaType(file?.name);
  if (['image/heic','image/heif','image/tiff'].includes(type)) return 'image-converted';
  if (['text/html','image/svg+xml'].includes(type)) return 'web';
  if (type === 'application/msword' || type.includes('wordprocessingml') || type === 'application/rtf') return 'document';
  if (type.includes('spreadsheetml') || type.includes('ms-excel')) return 'workbook';
  if (type.includes('presentationml') || type === 'application/vnd.ms-powerpoint') return 'slides';
  if (['application/zip','application/x-7z-compressed','application/vnd.rar','application/x-tar','application/gzip','application/x-bzip2','application/x-xz'].includes(type)) return 'archive';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  if (type === 'application/pdf') return 'pdf';
  if (type === 'text/plain') return 'text';
  return 'unsupported';
}
export function fileShareContentUrl(id, download = false) {
  if(!FILESHARE_ID.test(String(id)))return '';
  return fileShareDeviceContentUrl(id)||'/api/fileshare/files/' + id + '/content' + (download ? '?download=1' : '');
}
export function fileShareAccessBase(base) {
  try {
    const url = new URL(base);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
      || host === 'localhost' || host.endsWith('.localhost') || /^127\./.test(host)
      || ['[::1]', '[::]', '0.0.0.0'].includes(host) || host.startsWith('[::ffff:7f')) return '';
    url.search = ''; url.hash = '';
    return url.href;
  } catch { return ''; }
}
export function fileShareLink(id, base = globalThis.location?.href, configuredBase = '') {
  if (!FILESHARE_ID.test(String(id))) return '';
  const reachable = fileShareAccessBase(configuredBase || base);
  if (!reachable) return '';
  const url = new URL(reachable);
  url.search = '';
  url.searchParams.set('sharedFile', id);
  url.hash = 'wb/fileshare';
  return url.href;
}
export function formatFileBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1024) return value + ' B';
  const power = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)));
  return (value / 1024 ** power).toFixed(value / 1024 ** power >= 10 ? 0 : 1) + ' ' + ['B','KB','MB','GB','TB'][power];
}
