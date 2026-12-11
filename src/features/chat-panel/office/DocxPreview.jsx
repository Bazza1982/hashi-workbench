import { useEffect, useState } from 'react';

import { docxToHtml } from './parseDocx.js';

export default function DocxPreview({ buffer, labels, onFailure }) {
  const [state, setState] = useState({ status: 'parsing', html: '' });
  useEffect(() => {
    let live = true;
    docxToHtml(buffer)
      .then((result) => {
        if (!live) return;
        setState(result.empty ? { status: 'empty', html: '' } : { status: 'ready', html: result.html });
      })
      .catch(() => {
        if (live) onFailure('office_parse_failed');
      });
    return () => { live = false; };
  }, [buffer, onFailure]);
  if (state.status !== 'ready') {
    return (
      <p className="attachment-office-status" role="status">
        {state.status === 'empty'
          ? labels.attachmentViewerOfficeEmpty || 'This document has no readable text.'
          : labels.attachmentViewerParsing || 'Preparing preview…'}
      </p>
    );
  }
  return (
    <iframe
      className="attachment-office-doc"
      title="Document preview"
      sandbox=""
      referrerPolicy="no-referrer"
      srcDoc={state.html}
    />
  );
}