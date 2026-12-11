import { copyableQuotedReplyText, encodeQuotedReply, parseQuotedReply } from '../../../shared/quoted_reply.js';
import { normalizeContentFormat } from './messagePolicy.js';
import { beginClipboardWrite, rememberResourceCopy } from './resourceClipboardPolicy.js';
import { parseTelegramHtml, telegramNodesText } from './telegramHtmlPolicy.js';

export function messageClipboardPlainText(message = {}) {
  const content = String(message.content || '');
  if (normalizeContentFormat(message.contentFormat) !== 'telegram-html') {
    return copyableQuotedReplyText(content);
  }
  const quoted = parseQuotedReply(content);
  const visible = telegramNodesText(parseTelegramHtml(quoted.body));
  return quoted.quote ? copyableQuotedReplyText(encodeQuotedReply(quoted.quote, visible)) : visible;
}

/** Serialize only the safe, already-rendered message body; never copy action controls. */
export function messageClipboardHtml(element, documentRef = globalThis.document) {
  if (!element?.cloneNode || !documentRef?.createElement) return '';
  const clone = element.cloneNode(true);
  clone.querySelectorAll('[data-copy-exclude], [role="status"]').forEach(node => node.remove());
  clone.querySelectorAll('button[data-resource-copy]').forEach(node => node.replaceWith(...node.childNodes));
  clone.querySelectorAll('button').forEach(node => node.remove());
  clone.querySelectorAll('a[href]').forEach((node) => {
    try { node.setAttribute('href', new URL(node.getAttribute('href'), documentRef.baseURI).href); } catch {}
  });
  clone.querySelectorAll('.telegram-html-underline').forEach((node) => {
    const underline = documentRef.createElement('u');
    while (node.firstChild) underline.appendChild(node.firstChild);
    node.replaceWith(underline);
  });
  const wrapper = documentRef.createElement('div');
  wrapper.append(...clone.childNodes);
  return wrapper.innerHTML.trim();
}

function legacyCopy(text, documentRef) {
  if (!documentRef?.body?.appendChild) return false;
  const textarea = documentRef.createElement('textarea');
  textarea.value = text; textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed'; textarea.style.opacity = '0';
  const previousFocus = documentRef.activeElement;
  documentRef.body.appendChild(textarea);
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    if (documentRef.activeElement !== textarea
        || textarea.selectionStart !== 0 || textarea.selectionEnd !== text.length) return false;
    return documentRef.execCommand?.('copy') === true;
  } catch { return false; }
  finally {
    textarea.remove();
    if (previousFocus?.isConnected) previousFocus.focus?.({ preventScroll: true });
  }
}

export async function writePlainClipboard(text, environment = globalThis) {
  beginClipboardWrite(environment.document);
  return performPlainClipboard(text, environment);
}

async function performPlainClipboard(text, environment) {
  try {
    if (environment.navigator?.clipboard?.writeText) {
      await environment.navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* Native copy may still be available on a plain LAN origin. */ }
  return legacyCopy(text, environment.document);
}

export async function writeResourceClipboard(text, environment = globalThis) {
  const ticket = beginClipboardWrite(environment.document);
  const clipboard = environment.navigator?.clipboard;
  const Item = environment.ClipboardItem || environment.window?.ClipboardItem;
  const TextBlob = environment.Blob || environment.window?.Blob;
  if (clipboard?.write && Item && TextBlob) {
    try {
      // Construct this synchronously inside the user's tap. A resource is text,
      // not a URL-flavour clipboard item, even when it begins with a drive colon.
      await clipboard.write([new Item({
        'text/plain': new TextBlob([text], { type: 'text/plain' }),
      })]);
      rememberResourceCopy(environment.document, ticket, text);
      return true;
    } catch { /* Older browsers may still allow writeText or native selection. */ }
  }
  const copied = await performPlainClipboard(text, environment);
  if (copied) rememberResourceCopy(environment.document, ticket, text);
  return copied;
}

async function boundedClipboardWrite(operation, environment, timeoutMs) {
  const setTimer = environment.setTimeout?.bind(environment) || globalThis.setTimeout;
  const clearTimer = environment.clearTimeout?.bind(environment) || globalThis.clearTimeout;
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(operation).then(() => true, () => false),
      new Promise(resolve => { timer = setTimer(() => resolve(false), timeoutMs); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimer(timer);
  }
}

export async function writeMessageClipboard(message, element, environment = globalThis, { richTimeoutMs = 750 } = {}) {
  beginClipboardWrite(environment.document);
  const plainText = messageClipboardPlainText(message);
  const documentRef = environment.document;
  const htmlText = messageClipboardHtml(element, documentRef);
  const clipboard = environment.navigator?.clipboard;
  const ClipboardItemCtor = environment.ClipboardItem || environment.window?.ClipboardItem;
  const BlobCtor = environment.Blob || environment.window?.Blob;
  if (htmlText && clipboard?.write && ClipboardItemCtor && BlobCtor) {
    try {
      const rich = await boundedClipboardWrite(clipboard.write([new ClipboardItemCtor({
        'text/plain': new BlobCtor([plainText], { type: 'text/plain' }),
        'text/html': new BlobCtor([htmlText], { type: 'text/html' }),
      })]), environment, richTimeoutMs);
      if (rich) return { ok: true, rich: true };
    } catch { /* A plain-text fallback may still be permitted. */ }
  }
  return { ok: await writePlainClipboard(plainText, environment), rich: false };
}
