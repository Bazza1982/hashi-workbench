import { createPortal } from 'react-dom';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readDraftAttachmentBlob } from './composerDraftSync.js';
import { attachmentPreviewKind } from './attachmentViewerPolicy.js';
import { fileShareText } from '../fileshare/fileShareText.js';
import ComposerIcon from './ComposerIcon.jsx';
import ChunkBoundary from './office/ChunkBoundary.jsx';
import { ATTACHMENT_OFFICE_MAX_BYTES } from './office/officeBytes.js';

const PdfPreview = lazy(() => import('./office/PdfPreview.jsx'));

// Local uploads and synchronized drafts share the existing PDF viewer.
// Read a synchronized document only when it is opened, never for a tile.
function DraftPdf({ item, draftScope, name, ui, locale }) {
  const labels = useMemo(() => {
    const text = fileShareText(locale);
    return {
      attachmentViewerPreviousPage: text.previewPrevious, attachmentViewerNextPage: text.previewNext,
      attachmentViewerPage: text.previewPage, attachmentViewerParsing: text.loading,
      attachmentViewerPdfInvalid: text.previewInvalid, attachmentViewerPdfEncrypted: text.previewEncrypted,
      attachmentViewerPdfDenied: text.previewDenied,
    };
  }, [locale]);
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const { file, attachment } = item;
  const id = attachment?.attachment_id;
  const size = file?.size ?? attachment?.size;
  useEffect(() => {
    if (!Number.isFinite(size) || size < 0 || size > ATTACHMENT_OFFICE_MAX_BYTES || (!file && (!id || !draftScope))) {
      setFailed(true);
      return;
    }
    let live = true;
    let objectUrl;
    const data = file ? Promise.resolve(file) : readDraftAttachmentBlob(draftScope, id);
    data.then(blob => {
      if (!live) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => { if (live) setFailed(true); });
    return () => {
      live = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [draftScope, file, id, size]);
  if (failed) return <div className="attachment-lightbox-file" role="status">{ui.composerPreviewFailed}</div>;
  const busy = <p role="status">{labels.attachmentViewerParsing}</p>;
  return (
    <div className="attachment-lightbox-pdf">
      <ChunkBoundary resetKey={url} onFailure={() => setFailed(true)}>
        <Suspense fallback={busy}>
          {url ? <PdfPreview sourceUrl={url} labels={labels} name={name} onFailure={() => setFailed(true)} /> : busy}
        </Suspense>
      </ChunkBoundary>
    </div>
  );
}

function attachmentFileName(attachment) {
  if (attachment?.type === 'upload') return attachment?.file?.name || '';
  return attachment?.attachment?.name || '';
}

/**
 * Full-screen preview for composer attachments. Esc or a click outside closes it,
 * the arrow keys walk the tray and the same delete control the tray uses is
 * available here, so removing an attachment never needs a trip back to the tray.
 */
export default function AttachmentLightbox({ attachments, draftScope, locale, index, ui, closeLabel, onClose, onIndex, onRemove, opener }) {
  const closeRef = useRef(null);
  const count = attachments.length;
  const current = attachments[index] || null;
  const name = attachmentFileName(current);
  const pdf = ['upload', 'draft'].includes(current?.type) && attachmentPreviewKind({
    filename: name, media_type: current.file?.type || current.attachment?.media_type,
  }) === 'pdf';
  const rootRef = useRef(null);
  // Captured on the first render: the dialog focuses its close button in an
  // effect, so reading document.activeElement any later points inside the preview.
  const openerRef = useRef(opener || (typeof document !== 'undefined' ? document.activeElement : null));
  const openedIdRef = useRef(current?.id || null);
  const latestRef = useRef({ id: null, index: 0 });
  latestRef.current = { id: current?.id || null, index };

  const step = useCallback((direction) => {
    if (count < 2) return;
    onIndex?.((index + direction + count) % count);
  }, [count, index, onIndex]);

  useEffect(() => {
    const onKeyDown = (event) => {
      // The preview is modal: Tab cycles inside it instead of walking the
      // tray behind the mask, which would let a keyboard user delete blind.
      if (event.key === 'Tab') {
        const root = rootRef.current;
        if (root) {
          const nodes = Array.from(root.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
            .filter((node) => !node.disabled && node.offsetParent !== null);
          if (nodes.length) {
            const first = nodes[0];
            const last = nodes[nodes.length - 1];
            const active = document.activeElement;
            if (!root.contains(active)) {
              event.preventDefault();
              (event.shiftKey ? last : first).focus({ preventScroll: true });
            } else if (!event.shiftKey && active === last) {
              event.preventDefault();
              first.focus({ preventScroll: true });
            } else if (event.shiftKey && active === first) {
              event.preventDefault();
              last.focus({ preventScroll: true });
            }
          }
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose?.();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        step(1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        step(-1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, step]);

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
  }, [index]);

  // Closing hands the keyboard back where it came from: the thumbnail that
  // opened the preview, a neighbour when that one was deleted, else the composer.
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    return () => {
      const opener = openerRef.current;
      if (opener && document.contains(opener) && !opener.disabled) {
        opener.focus({ preventScroll: true });
        return;
      }
      const { index: at } = latestRef.current;
      const tiles = Array.from(document.querySelectorAll('[data-attachment-id]'));
      const openedId = openedIdRef.current;
      const tile = (openedId ? tiles.find((node) => node.dataset.attachmentId === openedId) : null)
        || tiles[Math.min(at || 0, Math.max(tiles.length - 1, 0))];
      const target = tile?.querySelector('[data-testid="attachment-open"]')
        || document.querySelector('[data-testid="composer-input"]');
      target?.focus?.({ preventScroll: true });
    };
  }, []);

  if (!current) return null;

  // The scrolling chat column can clip fixed children during navigation.
  // Keep the preview under the current theme, outside that column.
  return createPortal(
    <div
      ref={rootRef}
      className="attachment-lightbox"
      data-testid="attachment-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={name}
      onClick={onClose}
    >
      <div className="attachment-lightbox-body" onClick={(event) => event.stopPropagation()}>
        <div className="attachment-lightbox-bar">
          <span className="attachment-lightbox-name" title={name}>{name}</span>
          <span className="attachment-lightbox-count" aria-hidden="true">{index + 1} / {count}</span>
          <button
            type="button"
            className="attachment-lightbox-delete"
            data-testid="attachment-lightbox-delete"
            aria-label={ui.removeAttachment.replace('{name}', name)}
            onClick={() => onRemove?.(current.id)}
          ><ComposerIcon name="trash" /></button>
          <button
            ref={closeRef}
            type="button"
            className="attachment-lightbox-close"
            data-testid="attachment-lightbox-close"
            aria-label={closeLabel}
            onClick={onClose}
          ><ComposerIcon name="clear" /></button>
        </div>
        {count > 1 ? (
          <>
            <button
              type="button"
              className="attachment-lightbox-nav is-prev"
              data-testid="attachment-lightbox-prev"
              onClick={() => step(-1)}
            >‹</button>
            <button
              type="button"
              className="attachment-lightbox-nav is-next"
              data-testid="attachment-lightbox-next"
              onClick={() => step(1)}
            >›</button>
          </>
        ) : null}
        {pdf
          ? <DraftPdf key={current.id} item={current} draftScope={draftScope} name={name} ui={ui} locale={locale} />
          : current.previewUrl
          ? <img className="attachment-lightbox-image" src={current.previewUrl} alt={name} />
          : <div className="attachment-lightbox-file">{name}</div>}
      </div>
    </div>,
    openerRef.current?.closest?.('.app') || document.body,
  );
}
