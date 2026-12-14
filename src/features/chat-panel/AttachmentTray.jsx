import { useMemo } from 'react';

function attachmentFileName(attachment) {
  if (attachment?.type === 'upload') return attachment?.file?.name || '';
  return attachment?.attachment?.name || '';
}

function extensionOf(name) {
  const match = /\.([A-Za-z0-9]{1,5})$/.exec(String(name || ''));
  return match ? match[1].toUpperCase() : '';
}

function fileSize(size) {
  if (!Number.isFinite(size) || size < 0) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 ** 2) return `${Math.ceil(size / 1024)} KB`;
  return `${(size / 1024 ** 2).toFixed(1)} MB`;
}

export default function AttachmentTray({ attachments, ui, hint, onRemove, onOpen, details = false }) {
  const tiles = useMemo(() => attachments.map((attachment, index) => {
    const name = attachmentFileName(attachment);
    return {
      id: attachment.id,
      index,
      name,
      size: fileSize(attachment.file?.size ?? attachment.attachment?.size),
      previewUrl: attachment.previewUrl || '',
      extension: extensionOf(name),
      kindLabel: attachment.type === 'path'
        ? (attachment.attachment?.is_dir ? ui.folderPath : ui.filePath)
        : ui.attachmentUpload,
      removeLabel: ui.removeAttachment.replace('{name}', name),
    };
  }), [attachments, ui]);

  return (
    <div className="attachment-tray" data-testid="attachment-tray">
      {tiles.map((tile) => (
        <div key={tile.id} className="attachment-tile" data-testid="attachment-tile" data-attachment-id={tile.id}>
          <button
            type="button"
            className="attachment-tile-open"
            data-testid="attachment-open"
            title={tile.name}
            aria-label={tile.name}
            onClick={(event) => onOpen?.(tile.index, event.currentTarget)}
          >
            {tile.previewUrl
              ? <img src={tile.previewUrl} alt={tile.name} loading="lazy" />
              : <span className="attachment-tile-ext">{tile.extension || tile.kindLabel}</span>}
            {details && (
              <span className="attachment-tile-details">
                <span dir="auto">{tile.name}</span>
                <small>{tile.size || tile.kindLabel}</small>
              </span>
            )}
          </button>
          <button
            type="button"
            className="attachment-tile-remove"
            data-testid="attachment-remove"
            aria-label={tile.removeLabel}
            onClick={() => onRemove?.(tile.id)}
          >×</button>
        </div>
      ))}
      {hint ? <small className="attachment-tray-hint">{hint}</small> : null}
    </div>
  );
}
