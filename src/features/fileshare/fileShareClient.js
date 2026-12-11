export async function shareRequest(endpoint = '', options = {}) {
  const response = await fetch('/api/fileshare' + endpoint, { cache:'no-store', ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok !== true) {
    const error = new Error(data.error_code || 'fileshare_failed');
    error.code = data.error_code; error.status = response.status; throw error;
  }
  return data;
}
export function shareMutation(endpoint, method, body) {
  return shareRequest(endpoint, { method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) });
}
export function uploadSharedFile(file, { signal, onProgress } = {}) {
  return new Promise((resolve,reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const cleanup = () => signal?.removeEventListener('abort',abort);
    xhr.open('POST','/api/fileshare/files');
    xhr.setRequestHeader('Content-Type','application/octet-stream');
    xhr.setRequestHeader('X-File-Name',encodeURIComponent(file.name));
    xhr.timeout = 30 * 60 * 1000;
    xhr.upload.onprogress = event => onProgress?.(event.loaded, event.total || file.size);
    xhr.onload = () => {
      cleanup();
      let data; try { data = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && data?.ok) resolve(data.file);
      else { const error = new Error(data?.error_code || 'fileshare_upload_failed'); error.code = data?.error_code; reject(error); }
    };
    xhr.onerror = xhr.ontimeout = () => { cleanup(); reject(new Error('fileshare_upload_failed')); };
    xhr.onabort = () => { cleanup(); reject(new DOMException('Cancelled','AbortError')); };
    if (signal?.aborted) { reject(new DOMException('Cancelled','AbortError')); return; }
    signal?.addEventListener('abort',abort,{once:true});
    xhr.send(file);
  });
}
export function sharedFileAttachment(file) {
  return {
    file_share_id:file.file_id, attachment_id:file.file_id + ':' + file.revision + ':' + file.modified_at,
    message_id:'fileshare', filename:file.name, mime_type:file.media_type,
    modality:file.preview_kind, size:file.size,
  };
}
export { copySharedFileToDraft } from './fileShareHandoff.js';
