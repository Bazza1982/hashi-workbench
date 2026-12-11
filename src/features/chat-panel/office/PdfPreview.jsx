import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';

import ChunkBoundary from './ChunkBoundary.jsx';
import { fetchOfficeBytes } from './officeBytes.js';

// Page-level PDF rendering (paging, text layer, cancel on unmount) already lives
// in the FileShare viewer; reuse it instead of a second pdf.js integration.
//
// The bytes are read through the attachment ceiling first. Handing the URL to
// pdf.js would let a 22 MiB document arrive in full; reading it here stops at
// 20 MiB and reports `office_too_large` so the viewer falls back to download.
const FileSharePdf = lazy(() => import('../../fileshare/FileSharePdf.jsx'));

export default function PdfPreview({ sourceUrl, name, labels = {}, onFailure }) {
  const text = useMemo(() => ({
    loading: labels.attachmentViewerParsing || 'Preparing preview…',
    previewPrevious: labels.attachmentViewerPreviousPage || 'Previous page',
    previewNext: labels.attachmentViewerNextPage || 'Next page',
    previewPage: labels.attachmentViewerPage || 'Page',
    previewInvalid: labels.attachmentViewerPdfInvalid || 'This PDF could not be previewed.',
    previewEncrypted: labels.attachmentViewerPdfEncrypted || 'This PDF is password protected.',
    previewDenied: labels.attachmentViewerPdfDenied || 'This PDF is not available.',
  }), [labels]);
  const failRef = useRef(onFailure);
  failRef.current = onFailure;
  const [bytes, setBytes] = useState(null);

  useEffect(() => {
    setBytes(null);
    const controller = new AbortController();
    let live = true;
    fetchOfficeBytes(sourceUrl, { signal: controller.signal })
      .then((buffer) => {
        if (live) setBytes(buffer);
      })
      .catch((error) => {
        if (!live || controller.signal.aborted) return;
        const code = (error && error.code) || 'office_pdf_failed';
        if (typeof failRef.current === 'function') failRef.current(code);
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [sourceUrl]);

  const fallback = <p className="attachment-office-status" role="status">{text.loading}</p>;
  if (!bytes) return fallback;
  return (
    <ChunkBoundary resetKey={`pdf:${sourceUrl}`} code="office_pdf_failed" onFailure={onFailure}>
      <Suspense fallback={fallback}>
        <FileSharePdf data={bytes} file={{ name }} text={text}
          onError={() => { if (typeof failRef.current === 'function') failRef.current('office_pdf_failed'); }} />
      </Suspense>
    </ChunkBoundary>
  );
}
