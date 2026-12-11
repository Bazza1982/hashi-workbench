import { createPortal } from 'react-dom';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ImageViewer } from './ImageViewer.jsx';
import ChunkBoundary from './office/ChunkBoundary.jsx';
import { OfficeAttachmentPreview } from './office/OfficeAttachmentPreview.jsx';

// The page-level PDF renderer is its own chunk: the chat bundle must not carry
// pdf.js unless a PDF is actually opened.
const PdfPreview = lazy(() => import('./office/PdfPreview.jsx'));
import { fileShareDeviceContentBlob } from '../../../shared/fileshare_device_content.js';
import {
  ATTACHMENT_TEXT_PREVIEW_BYTES,
  attachmentDownloadUrl,
  attachmentPreviewKind,
  attachmentPreviewText,
  attachmentSourceUrl,
  attachmentViewerLabel,
  isCsvAttachment,
} from './attachmentViewerPolicy.js';
import {
  openAttachmentDownloadSeparately,
  prefersNativeAttachmentSave,
  saveAttachmentWithNativeSheet,
} from './mobileAttachmentSave.js';

async function limitedResponseText(response) {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const contentRange = response.headers?.get?.('content-range') || '';
  const rangeTotal = Number(contentRange.split('/')[1]);
  const contentLength = Number(response.headers?.get?.('content-length'));
  if (!response.body?.getReader) {
    const buffer = await response.arrayBuffer();
    const truncated = buffer.byteLength > ATTACHMENT_TEXT_PREVIEW_BYTES
      || (Number.isFinite(rangeTotal) && rangeTotal > ATTACHMENT_TEXT_PREVIEW_BYTES);
    return {
      text: new TextDecoder().decode(buffer.slice(0, ATTACHMENT_TEXT_PREVIEW_BYTES)),
      truncated,
    };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = '';
  let truncated = (Number.isFinite(rangeTotal) && rangeTotal > ATTACHMENT_TEXT_PREVIEW_BYTES)
    || (Number.isFinite(contentLength) && contentLength > ATTACHMENT_TEXT_PREVIEW_BYTES);
  try {
    while (received < ATTACHMENT_TEXT_PREVIEW_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = ATTACHMENT_TEXT_PREVIEW_BYTES - received;
      const chunk = value.byteLength > remaining ? value.slice(0, remaining) : value;
      received += chunk.byteLength;
      text += decoder.decode(chunk, { stream: received < ATTACHMENT_TEXT_PREVIEW_BYTES });
      if (chunk.byteLength < value.byteLength) {
        truncated = true;
        break;
      }
    }
    if (!truncated && received >= ATTACHMENT_TEXT_PREVIEW_BYTES) {
      const extra = await reader.read();
      if (!extra.done && extra.value?.byteLength > 0) truncated = true;
    }
  } finally {
    try { await reader.cancel(); } catch { /* response already ended */ }
  }
  return { text: text + decoder.decode(), truncated };
}

export function AttachmentViewer({
  agentId,
  attachments = [],
  initialIndex = 0,
  labels = {},
  onClose,
  preview = null,
}) {
  const current = attachments[Math.max(0, Math.min(attachments.length - 1, initialIndex))];
  const kind = attachmentPreviewKind(current);
  const customPreview = preview !== null;
  const imagePreview = kind === 'image' && !customPreview;
  const officeKind = kind === 'docx' || kind === 'sheet' || kind === 'slides' ? kind : '';
  const officeCsv = officeKind === 'sheet' && isCsvAttachment(current);
  const sourceUrl = attachmentSourceUrl(agentId, current);
  const downloadUrl = attachmentDownloadUrl(agentId, current) || sourceUrl;
  const name = attachmentViewerLabel(current);
  const [textState, setTextState] = useState({ status: 'idle', content: '', truncated: false });
  const [shareFailed, setShareFailed] = useState(false);
  const [officeFailure, setOfficeFailure] = useState('');
  const [pdfFailure, setPdfFailure] = useState('');
  useEffect(() => { setOfficeFailure(''); }, [sourceUrl]);
  useEffect(() => { setPdfFailure(''); }, [sourceUrl]);
  const [saveStatus, setSaveStatus] = useState('idle');
  const closedRef = useRef(false);
  const dialogRef = useRef(null);
  const dragStartRef = useRef(null);
  const nativeSave = prefersNativeAttachmentSave();

  const close = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    if (typeof window !== 'undefined' && window.history?.state?.workbenchAttachmentViewer) {
      window.history.back();
    }
    onClose?.();
  }, [onClose]);
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    if (imagePreview || typeof window === 'undefined') return undefined;
    window.history.pushState({ workbenchAttachmentViewer: true }, '');
    const onPopState = () => closeRef.current();
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [imagePreview]);

  useEffect(() => {
    if (customPreview || kind !== 'text' || !sourceUrl) return undefined;
    const controller = new AbortController();
    setTextState({ status: 'loading', content: '', truncated: false });
    const localBlob=current?.file_share_id&&fileShareDeviceContentBlob(current.file_share_id);
    const localTruncated = Boolean(localBlob && localBlob.size > ATTACHMENT_TEXT_PREVIEW_BYTES);
    const pending=localBlob?Promise.resolve(new Response(localBlob.slice(0,ATTACHMENT_TEXT_PREVIEW_BYTES))):fetch(sourceUrl, {
      cache: current?.file_share_id ? 'no-cache' : 'no-store',
      headers: { Range: `bytes=0-${ATTACHMENT_TEXT_PREVIEW_BYTES - 1}` },
      signal: controller.signal,
    });
    void pending.then(limitedResponseText).then(({ text, truncated }) => {
      setTextState({
        status: 'ready',
        content: attachmentPreviewText(text, current),
        truncated: localTruncated || truncated,
      });
    }).catch((error) => {
      if (error?.name !== 'AbortError') setTextState({ status: 'error', content: '', truncated: false });
    });
    return () => controller.abort();
  }, [current, kind, sourceUrl, customPreview]);

  useEffect(() => { if (!imagePreview) dialogRef.current?.focus(); }, [imagePreview]);

  const imageGroup = useMemo(
    () => attachments.filter((attachment) => attachmentPreviewKind(attachment) === 'image'),
    [attachments],
  );
  if (!current || !sourceUrl || typeof document === 'undefined') return null;
  if (imagePreview) {
    const imageIndex = Math.max(0, imageGroup.indexOf(current));
    return <ImageViewer agentId={agentId} images={imageGroup} initialIndex={imageIndex}
      labels={labels} onClose={onClose} />;
  }

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeRef.current();
    }
  };
  const onPointerDown = (event) => {
    if (event.target?.closest?.('button, a, audio, video, iframe, pre, [data-fileshare-preview]')) return;
    dragStartRef.current = { x: event.clientX, y: event.clientY };
  };
  const onPointerUp = (event) => {
    const start = dragStartRef.current;
    dragStartRef.current = null;
    if (start && event.clientY - start.y > 96
        && Math.abs(event.clientY - start.y) > Math.abs(event.clientX - start.x)) closeRef.current();
  };
  const saveOnMobile = async () => {
    if (saveStatus === 'saving') return;
    setShareFailed(false);
    setSaveStatus('saving');
    const result = await saveAttachmentWithNativeSheet(name, sourceUrl);
    if (result === 'unavailable') {
      const opened = openAttachmentDownloadSeparately(downloadUrl, window);
      setSaveStatus(opened ? 'ready' : 'failed');
      setShareFailed(!opened);
      return;
    }
    if (result === 'failed') setShareFailed(true);
    setSaveStatus(result === 'saved' ? 'saved' : 'ready');
  };

  return createPortal(
    <div className="msg-attachment-viewer" ref={dialogRef} tabIndex={-1}
      role="dialog" aria-modal="true" aria-label={name}
      onKeyDown={onKeyDown} onPointerDown={onPointerDown} onPointerUp={onPointerUp}>
      <header className="msg-attachment-viewer-toolbar">
        <button type="button" className="msg-attachment-viewer-back" onClick={closeRef.current}>
          {labels.attachmentViewerBack || 'Back to conversation'}
        </button>
        <strong className="msg-attachment-viewer-title">{name}</strong>
        <span className="msg-attachment-viewer-actions">
          {!nativeSave && typeof navigator !== 'undefined' && typeof navigator.share === 'function' ? (
            <button type="button" onClick={() => {
              setShareFailed(false);
              void saveAttachmentWithNativeSheet(name, sourceUrl)
                .then((result) => setShareFailed(result === 'unavailable' || result === 'failed'));
            }}>
              {labels.attachmentViewerShare || 'Share'}
            </button>
          ) : null}
          {nativeSave ? (
            <button type="button" disabled={saveStatus === 'saving'} onClick={() => void saveOnMobile()}>
              {saveStatus === 'saving'
                ? (labels.attachmentViewerSaving || 'Preparing…')
                : saveStatus === 'saved'
                  ? (labels.attachmentViewerSaved || 'Saved')
                  : (labels.attachmentViewerSave || 'Save / Share')}
            </button>
          ) : <a href={downloadUrl} download={name}>{labels.attachmentViewerDownload || 'Download'}</a>}
        </span>
      </header>
      <main className="msg-attachment-viewer-stage">
        {customPreview ? preview : <>
        {kind === 'audio' ? <audio controls autoPlay={false} preload="metadata" src={sourceUrl} /> : null}
        {kind === 'video' ? <video controls autoPlay={false} preload="metadata" src={sourceUrl} /> : null}
        {kind === 'pdf' && !pdfFailure ? (
          <ChunkBoundary resetKey={`pdf:${sourceUrl}`} code="office_pdf_failed"
            onFailure={(code) => setPdfFailure(String(code || 'office_pdf_failed'))}>
            <Suspense fallback={<p className="attachment-office-status" role="status">
              {labels.attachmentViewerParsing || 'Preparing preview…'}
            </p>}>
              <PdfPreview sourceUrl={sourceUrl} name={name} labels={labels}
                onFailure={(code) => setPdfFailure(String(code || 'office_pdf_failed'))} />
            </Suspense>
          </ChunkBoundary>
        ) : null}
        {officeKind && !officeFailure ? (
          <OfficeAttachmentPreview kind={officeKind} csv={officeCsv} sourceUrl={sourceUrl} labels={labels}
            onFallback={setOfficeFailure} />
        ) : null}
        {kind === 'text' && textState.status === 'loading' ? (
          <p role="status">{labels.attachmentViewerLoading || 'Loading preview…'}</p>
        ) : null}
        {kind === 'text' && textState.status === 'ready' ? (
          <>
            {textState.truncated ? (
              <p className="msg-attachment-viewer-truncated" role="status">
                {labels.attachmentViewerTextTruncated || 'Preview truncated at 2 MiB. Download the file to view full contents.'}
              </p>
            ) : null}
            <pre className="msg-attachment-viewer-text">{textState.content}</pre>
          </>
        ) : null}
        {kind === 'text' && textState.status === 'error' ? (
          <p role="status">{labels.attachmentViewerLoadFailed || 'Preview could not be loaded.'}</p>
        ) : null}
        {kind === 'unsupported' || officeFailure || pdfFailure ? (
          <p>{labels.attachmentViewerUnsupported || 'This file can be shared or downloaded.'}</p>
        ) : null}
        </>}
        {shareFailed ? <p role="status">{labels.attachmentViewerShareFailed || 'Sharing is unavailable.'}</p> : null}
      </main>
    </div>,
    document.body,
  );
}
