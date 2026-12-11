export function prefersNativeAttachmentSave(environment = globalThis) {
  const navigator = environment.navigator;
  if (!navigator) return false;
  const platform = String(navigator.platform || '');
  const userAgent = String(navigator.userAgent || '');
  const ios = /iPad|iPhone|iPod/u.test(userAgent)
    || (platform === 'MacIntel' && Number(navigator.maxTouchPoints) > 1);
  const coarse = environment.matchMedia?.('(pointer: coarse)')?.matches === true;
  return ios || (coarse && Number(navigator.maxTouchPoints) > 0);
}

export async function saveAttachmentWithNativeSheet(name, sourceUrl, environment = globalThis) {
  const navigator = environment.navigator;
  if (typeof environment.fetch !== 'function' || typeof navigator?.share !== 'function'
      || typeof environment.File !== 'function') return 'unavailable';
  try {
    const response = await environment.fetch(sourceUrl, { cache: 'no-store' });
    if (!response.ok) return 'failed';
    const blob = await response.blob();
    const file = new environment.File([blob], name, { type: blob.type || 'application/octet-stream' });
    if (navigator.canShare && !navigator.canShare({ files: [file] })) return 'unavailable';
    await navigator.share({ files: [file], title: name });
    return 'saved';
  } catch (error) {
    return error?.name === 'AbortError' ? 'cancelled' : 'failed';
  }
}

export function openAttachmentDownloadSeparately(downloadUrl, environment = globalThis) {
  const opened = environment.open?.(downloadUrl, '_blank', 'noopener');
  if (opened) return true;
  const document = environment.document;
  if (!document?.createElement) return false;
  const anchor = document.createElement('a');
  anchor.href = downloadUrl;
  anchor.target = '_blank';
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body?.appendChild(anchor);
  anchor.click();
  anchor.remove();
  return true;
}
