import { createRoot } from 'react-dom/client';

import FileSharePdf from './FileSharePdf.jsx';

// Mirrors what FileSharePreviewContent passes: a file id, the content url and
// labels. No `data` prop, which is exactly the path a bytes-only assumption
// breaks on.
const file = { file_id: 'shared-report', name: 'shared-report.pdf' };
const text = {
  loading: 'Loading the page',
  previewPage: 'Page',
  previewPrevious: 'Previous page',
  previewNext: 'Next page',
  previewInvalid: 'This PDF cannot be previewed',
  previewEncrypted: 'This PDF is encrypted',
  previewDenied: 'Preview denied',
};

createRoot(document.getElementById('root')).render(
  <FileSharePdf file={file} sourceUrl="/content/shared-report.pdf" text={text} />,
);
