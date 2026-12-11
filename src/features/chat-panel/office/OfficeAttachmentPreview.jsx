import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';

import ChunkBoundary from './ChunkBoundary.jsx';
import { fetchOfficeBytes } from './officeBytes.js';

// Each format is its own chunk: opening a .pptx must not pull mammoth or xlsx
// into the chat bundle. A failed import lands on the same path as a corrupt file.
const DocxPreview = lazy(() => import('./DocxPreview.jsx'));
const SheetPreview = lazy(() => import('./SheetPreview.jsx'));
const SlidesPreview = lazy(() => import('./SlidesPreview.jsx'));

const VIEWERS = { docx: DocxPreview, sheet: SheetPreview, slides: SlidesPreview };

export function OfficeAttachmentPreview({ kind, csv = false, sourceUrl, labels = {}, onFallback }) {
  const Viewer = VIEWERS[kind];
  const [bytes, setBytes] = useState(null);
  const [failure, setFailure] = useState('');
  const fail = useCallback((code) => setFailure(String(code || 'office_parse_failed')), []);

  useEffect(() => {
    let live = true;
    // Closing the viewer or switching attachments must stop the transfer, not
    // just ignore its result.
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    setBytes(null);
    setFailure('');
    if (!Viewer || !sourceUrl) {
      fail('office_parse_failed');
      return () => {
        live = false;
        if (controller) controller.abort();
      };
    }
    fetchOfficeBytes(sourceUrl, controller ? { signal: controller.signal } : {})
      .then((buffer) => { if (live) setBytes(buffer); })
      .catch((error) => {
        if (!live) return;
        const code = error && error.code ? error.code : 'office_fetch_failed';
        if (code !== 'office_aborted') fail(code);
      });
    return () => {
      live = false;
      if (controller) controller.abort();
    };
  }, [Viewer, sourceUrl, fail]);

  useEffect(() => {
    if (failure && typeof onFallback === 'function') onFallback(failure);
  }, [failure, onFallback]);

  const fallback = useMemo(() => (
    <p className="attachment-office-status" role="status">
      {labels.attachmentViewerParsing || 'Preparing preview…'}
    </p>
  ), [labels]);

  if (failure) return null;
  if (!Viewer) return null;
  if (!bytes) return fallback;
  return (
    <ChunkBoundary resetKey={`${kind}:${sourceUrl}`} onFailure={fail}>
      <Suspense fallback={fallback}>
        <Viewer buffer={bytes} csv={csv} labels={labels} onFailure={fail} />
      </Suspense>
    </ChunkBoundary>
  );
}

export default OfficeAttachmentPreview;
