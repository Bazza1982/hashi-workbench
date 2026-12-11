import chatResourcePolicy from '../../../electron/chat_resource_policy.mjs';

// A receipt is local to this document and one clipboard write. It is neither
// Session state nor a second persistent clipboard. Never decode arbitrary input.
const writes = new WeakMap();
export function beginClipboardWrite(documentRef) {
  if (!documentRef || typeof documentRef !== 'object') return null;
  const ticket = { raw: null, variants: null };
  writes.set(documentRef, ticket);
  return ticket;
}
const escapeCase = text => text.replace(/%[a-f0-9]{2}/giu, value => value.toUpperCase());
export function rememberResourceCopy(documentRef, ticket, raw) {
  if (!ticket || writes.get(documentRef) !== ticket || typeof raw !== 'string'
      || raw.length > chatResourcePolicy.MAX_TARGET_LENGTH || !/^[A-Za-z]:\\/u.test(raw)
      || !chatResourcePolicy.normalizeResourceRef(raw)?.local) return;
  let encoded, full;
  try {
    encoded = encodeURI(raw);
    full = raw.slice(0, 2) + encodeURIComponent(raw.slice(2));
  } catch { return; } // Invalid scalar text cannot grant URI restoration.
  const variants = new Set();
  for (const value of [encoded, full]) {
    variants.add(escapeCase(value));
    variants.add(escapeCase(value[0].toLowerCase() + value.slice(1)));
  }
  // Different native URL writers expose either the drive URI or a file URI.
  // Both must be derived from the exact text just copied, including literal %.
  for (const value of [encoded, encodeURI(raw.replaceAll('\\', '/'))]) {
    variants.add(escapeCase('file:///' + value));
    variants.add(escapeCase('file:///' + value.slice(0, 2) + '/' + value.slice(2)));
  }
  ticket.raw = raw;
  ticket.variants = variants;
}
export function restoreCopiedResourcePaste(documentRef, value) {
  const receipt = documentRef && writes.get(documentRef);
  if (!receipt?.raw || typeof value !== 'string' || value === receipt.raw) return null;
  return receipt.variants.has(escapeCase(value)) ? receipt.raw : null;
}

/** Apply only the exact known conversion, preserving selection and user edits. */
export function applyCopiedResourcePaste(event, documentRef = globalThis.document) {
  const input = event.currentTarget;
  const data = event.clipboardData;
  let text = data?.getData('text/plain');
  if (!text) {
    const uris = String(data?.getData('text/uri-list') || '').split(/\r?\n/u)
      .map(line => line.trim()).filter(line => line && !line.startsWith('#'));
    if (uris.length === 1) [text] = uris;
  }
  const raw = restoreCopiedResourcePaste(documentRef, text);
  if (raw === null || typeof input?.setRangeText !== 'function') return null;
  event.preventDefault();
  input.setRangeText(raw, input.selectionStart, input.selectionEnd, 'end');
  return input.value;
}
