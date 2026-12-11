import mammoth from 'mammoth';

export const ATTACHMENT_DOCX_MAX_HTML = 400 * 1024;

export async function docxToHtml(buffer) {
  // Node reads `buffer`, the browser build reads `arrayBuffer`; hand it both.
  const bytes = new Uint8Array(buffer);
  const result = await mammoth.convertToHtml({ arrayBuffer: bytes, buffer: bytes });
  let html = String((result && result.value) || '');
  const warnings = Array.isArray(result && result.messages) ? result.messages.length : 0;
  if (html.length > ATTACHMENT_DOCX_MAX_HTML) html = html.slice(0, ATTACHMENT_DOCX_MAX_HTML);
  return { html, warnings, empty: html.replace(/<[^>]*>/g, '').trim().length === 0 };
}