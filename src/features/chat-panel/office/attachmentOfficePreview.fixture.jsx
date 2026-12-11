import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { AttachmentViewer } from '../AttachmentViewer.jsx';
import { OfficeAttachmentPreview } from './OfficeAttachmentPreview.jsx';

const params = new URLSearchParams(window.location.search);
const kind = params.get('kind') || 'docx';
const mode = params.get('mode') || 'office';
const file = params.get('file') || 'report.docx';
const mime = params.get('mime') || 'application/octet-stream';

if (mode === 'viewer') {
  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (url, init) => {
    const target = String(url);
    // pdf.js assets are real same-origin files, not the attachment under test.
    if (target.startsWith('/files/') || target.startsWith('/fileshare-pdf-assets/')) return realFetch(target, init);
    return realFetch('/files/' + file, init);
  };
}

function App() {
  // Re-rendering the viewer with fresh labels is what a language or copy
  // update does; it must not knock an already-drawn preview out of the pane.
  const [labels, setLabels] = useState({});
  useEffect(() => {
    if (params.get('relabel')) window.__relabel = () => setLabels({ attachmentViewerPage: 'Page (updated)' });
  }, []);
  if (mode === 'viewer') {
    return (
      <AttachmentViewer
        agentId="agent"
        attachments={[{ message_id: 'm1', attachment_id: 'a1', filename: file, mime_type: mime }]}
        labels={labels}
        onClose={() => {}}
      />
    );
  }
  return (
    <OfficeAttachmentPreview
      kind={kind}
      sourceUrl={'/files/' + file}
      labels={{}}
      onFallback={() => { window.__officeFallback = true; }}
    />
  );
}

createRoot(document.getElementById('root')).render(<App />);