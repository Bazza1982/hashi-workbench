export function workbenchSharePayload({ title = 'HASHI Workbench', text = '', url = '', includeUrl = true } = {}) {
  const safeUrl = includeUrl ? String(url || '') : '';
  const plainText = [String(text || '').trim(), safeUrl].filter(Boolean).join('\n');
  return { title: String(title || 'HASHI Workbench'), text: String(text || '').trim(), url: safeUrl, plainText };
}

export async function shareWorkbenchContent(input, navigatorRef = globalThis.navigator) {
  const payload = workbenchSharePayload(input);
  if (typeof navigatorRef?.share === 'function') {
    try {
      await navigatorRef.share({ title: payload.title, text: payload.text, ...(payload.url ? { url: payload.url } : {}) });
      return { status: 'shared' };
    } catch (error) {
      if (error?.name === 'AbortError') return { status: 'cancelled' };
    }
  }
  if (typeof navigatorRef?.clipboard?.writeText === 'function' && payload.plainText) {
    try {
      await navigatorRef.clipboard.writeText(payload.plainText);
      return { status: 'copied' };
    } catch {
      // Continue to a normal unsupported result.
    }
  }
  return { status: 'unsupported' };
}
