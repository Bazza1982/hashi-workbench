import { useCallback, useEffect, useRef } from 'react';

function attachmentFileName(attachment) {
  if (attachment?.type === 'upload') return attachment?.file?.name || '';
  return attachment?.attachment?.name || '';
}

/**
 * Full-screen preview for composer attachments. Esc or a click outside closes it,
 * the arrow keys walk the tray and the same delete control the tray uses is
 * available here, so removing an attachment never needs a trip back to the tray.
 */
export default function AttachmentLightbox({ attachments, index, ui, closeLabel, onClose, onIndex, onRemove }) {
  const closeRef = useRef(null);
  const count = attachments.length;
  const current = attachments[index] || null;
  const name = attachmentFileName(current);

  const step = useCallback((direction) => {
    if (count < 2) return;
    onIndex?.((index + direction + count) % count);
  }, [count, index, onIndex]);

  useEffect(() => {
    const onKeyDown = (event) => {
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

  if (!current) return null;

  return (
    <div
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
          >×</button>
          <button
            ref={closeRef}
            type="button"
            className="attachment-lightbox-close"
            data-testid="attachment-lightbox-close"
            aria-label={closeLabel}
            onClick={onClose}
          >×</button>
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
        {current.previewUrl
          ? <img className="attachment-lightbox-image" src={current.previewUrl} alt={name} />
          : <div className="attachment-lightbox-file">{name}</div>}
      </div>
    </div>
  );
}
