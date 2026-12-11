import { fileShareContentUrl } from '../../../shared/fileshare_contract.js';

// Pure decisions for the message image viewer: which attachments belong to the
// viewer group, how their preview URLs are built, and how zoom and navigation
// values are constrained. The ImageViewer component keeps only gesture state.

export const IMAGE_VIEWER_ZOOM_MIN = 1;
export const IMAGE_VIEWER_ZOOM_MAX = 32;
export const IMAGE_VIEWER_ZOOM_DOUBLE_TAP = 2.5;
export const IMAGE_VIEWER_ZOOM_WHEEL_STEP = 1.12;
export const IMAGE_VIEWER_DISMISS_DRAG_PX = 96;
export const IMAGE_VIEWER_SWITCH_DRAG_PX = 48;
export const IMAGE_VIEWER_DOUBLE_TAP_MS = 300;
export const IMAGE_VIEWER_DOUBLE_TAP_SLOP_PX = 40;

export function imageViewerSimpleTheme(theme) {
  const normalized = String(theme || '').trim().toLowerCase();
  return ['bright', 'dark', 'cli'].includes(normalized) ? normalized : '';
}

export function isImageViewerAttachment(attachment) {
  const kind = attachment?.modality || attachment?.kind || '';
  return kind === 'image';
}

export function imageAttachmentsFor(attachments = []) {
  return (Array.isArray(attachments) ? attachments : [])
    .filter(isImageViewerAttachment);
}

export function attachmentUrl(agentId, attachment) {
  if (attachment?.file_share_id) return fileShareContentUrl(attachment.file_share_id);
  if (!agentId || !attachment?.message_id || !attachment?.attachment_id) return '';
  return `/api/transcript/${encodeURIComponent(agentId)}`
    + `/attachments/${encodeURIComponent(attachment.message_id)}`
    + `/${encodeURIComponent(attachment.attachment_id)}`;
}

export const imageViewerUrl = attachmentUrl;

export function clampImageViewerZoom(zoom, minimum = IMAGE_VIEWER_ZOOM_MIN, maximum = IMAGE_VIEWER_ZOOM_MAX) {
  const numeric = Number(zoom);
  const base = Number.isFinite(numeric) ? numeric : minimum;
  return Math.min(maximum, Math.max(minimum, base));
}

// Geometry is measured from the image's fitted size, not a fixed pixel band.
export function imageViewerGeometry(natural, viewport) {
  const width = Number(natural?.width) || 0;
  const height = Number(natural?.height) || 0;
  const availableWidth = Number(viewport?.width) || 0;
  const availableHeight = Number(viewport?.height) || 0;
  if (width <= 0 || height <= 0 || availableWidth <= 0 || availableHeight <= 0) {
    return { width: 0, height: 0, scale: 1 };
  }
  const scale = Math.min(availableWidth / width, availableHeight / height);
  return { width: width * scale, height: height * scale, scale };
}

export function clampImageViewerOffset(offset, geometry, viewport, zoom) {
  const xBound = Math.max(0, (geometry.width * zoom - viewport.width) / 2);
  const yBound = Math.max(0, (geometry.height * zoom - viewport.height) / 2);
  return {
    x: Math.min(xBound, Math.max(-xBound, Number(offset?.x) || 0)),
    y: Math.min(yBound, Math.max(-yBound, Number(offset?.y) || 0)),
  };
}

export function zoomImageViewerAt(offset, point, previousZoom, nextZoom, geometry, viewport) {
  const ratio = previousZoom > 0 ? nextZoom / previousZoom : 1;
  return clampImageViewerOffset({
    x: point.x + (offset.x - point.x) * ratio,
    y: point.y + (offset.y - point.y) * ratio,
  }, geometry, viewport, nextZoom);
}

export function imageViewerOverview(offset, geometry, viewport, zoom) {
  const width = geometry.width * zoom;
  const height = geometry.height * zoom;
  if (width <= 0 || height <= 0) return { left: 0, top: 0, width: 100, height: 100 };
  const left = Math.max(0, (width / 2 - viewport.width / 2 - offset.x) / width);
  const top = Math.max(0, (height / 2 - viewport.height / 2 - offset.y) / height);
  const right = Math.min(1, (width / 2 + viewport.width / 2 - offset.x) / width);
  const bottom = Math.min(1, (height / 2 + viewport.height / 2 - offset.y) / height);
  return { left: left * 100, top: top * 100, width: Math.max(0, right - left) * 100,
    height: Math.max(0, bottom - top) * 100 };
}

export function viewerIndexWithin(images, index) {
  if (!Array.isArray(images) || !images.length) return -1;
  const numeric = Number(index);
  const base = Number.isInteger(numeric) ? numeric : 0;
  return Math.min(images.length - 1, Math.max(0, base));
}

export function nextViewerIndex(images, index) {
  if (!Array.isArray(images) || images.length <= 1) return index;
  return (viewerIndexWithin(images, index) + 1) % images.length;
}

export function previousViewerIndex(images, index) {
  if (!Array.isArray(images) || images.length <= 1) return index;
  const current = viewerIndexWithin(images, index);
  return (current - 1 + images.length) % images.length;
}

export function imageViewerLabel(attachment) {
  return attachment?.caption || attachment?.filename || 'image';
}
