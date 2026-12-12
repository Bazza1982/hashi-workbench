import {lazy,Suspense,useEffect,useRef,useState} from 'react';
import {AttachmentViewer} from '../chat-panel/AttachmentViewer.jsx';
import {fileShareText} from './fileShareText.js';
import {sharedFileAttachment,shareRequest} from './fileShareClient.js';
import {FILESHARE_ID,fileShareContentUrl,formatFileBytes} from '../../../shared/fileshare_contract.js';
export function FileShareDialog({ title, text, children, onClose, onSubmit, submitLabel, busy = false, submitDisabled = false, wide = false, closeIcon = false }) {
  const ref = useRef(null);
  useEffect(() => {
    const node = ref.current, previous = document.activeElement;
    node.showModal?.();
    return () => { node.close?.(); previous?.focus?.(); };
  }, []);
  return <dialog ref={ref} className={"fileshare-dialog" + (wide ? " is-wide" : "") + (closeIcon ? " has-close" : "")} aria-label={title}
    onClick={closeIcon ? event => { if (event.target === event.currentTarget && !busy) onClose(); } : undefined}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); if (!busy) onSubmit?.(); }}>
      {closeIcon ? <div className="fileshare-dialog-head"><h2>{title}</h2><button type="button" className="fileshare-dialog-close" aria-label={text.close || text.cancel} onClick={onClose} disabled={busy}>×</button></div> : <h2>{title}</h2>}{children}
      <div className="fileshare-dialog-actions">
        <button type="button" data-ui-variant="quiet" onClick={onClose} disabled={busy}>{closeIcon && !onSubmit ? (text.close || text.cancel) : text.cancel}</button>
        {onSubmit ? <button type="submit" disabled={busy || submitDisabled}>{submitLabel || text.save}</button> : null}
      </div>
    </form>
  </dialog>;
}
const DocumentPreview = lazy(() => import('./FileSharePreviewContent.jsx'));
export function SharedFilePreview({ file, language = 'en', onClose, initialLocator, mediaPreview }) {
  const text = fileShareText(language);
  const richPreview=!['image','text','audio','video'].includes(file.preview_kind);
  return <AttachmentViewer agentId="fileshare" attachments={[sharedFileAttachment(file)]} onClose={onClose}
    preview={mediaPreview || (richPreview ? <Suspense fallback={<p role="status">{text.loading}</p>}><DocumentPreview file={file} text={text} initialLocator={initialLocator}/></Suspense> : null)}
    labels={{ attachmentViewerBack:text.back, attachmentViewerDownload:text.download,
      attachmentViewerUnsupported:text.previewFailed, attachmentViewerLoadFailed:text.previewFailed }} />;
}
export function SharedFileCanvasCard({ fileId, title, language = 'en' }) {
  const [file,setFile] = useState(null), [viewer,setViewer] = useState(false);
  const text = fileShareText(language);
  useEffect(() => {
    const controller = new AbortController();
    setFile(null);
    if (FILESHARE_ID.test(String(fileId))) shareRequest('/files/'+fileId,{signal:controller.signal}).then(data => {
      setFile(data.file || null);
    }).catch(()=>{});
    return () => controller.abort();
  },[fileId]);
  if (!FILESHARE_ID.test(String(fileId))) return null;
  return <div className="fileshare-canvas-card nodrag nopan nowheel">
    {file?.preview_kind === 'image' && file.available ? <img loading="lazy" alt={file.name}
      src={'/api/fileshare/files/' + fileId + '/thumbnail'} /> : null}
    <p>{file ? formatFileBytes(file.size) : text.missing}</p>
    <button type="button" disabled={!file?.available} onClick={()=>setViewer(true)}>{text.preview}</button>
    <a href={fileShareContentUrl(fileId,true)} download={file?.name || title}>{text.download}</a>
    {viewer && file ? <SharedFilePreview file={file} language={language} onClose={()=>setViewer(false)} /> : null}
  </div>;
}
