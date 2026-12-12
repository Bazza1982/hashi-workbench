import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import AttachmentTray from '../../src/features/chat-panel/AttachmentTray.jsx';
import AttachmentLightbox from '../../src/features/chat-panel/AttachmentLightbox.jsx';
import WorkbenchHeader from '../../src/features/workbench-shell/WorkbenchHeader.jsx';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import '../../src/design-system/patterns/chat-panel.css';
import '../../src/design-system/patterns/workbench-header.css';

const ui = WORKBENCH_UI_TEXT.en;

function swatch(color) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96">'
    + '<rect width="96" height="96" fill="' + color + '"/></svg>';
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

const SEED = [
  { id: 'a1', type: 'upload', file: { name: 'garden.png' }, previewUrl: swatch('#3f7f5f') },
  { id: 'a2', type: 'upload', file: { name: 'harbour.png' }, previewUrl: swatch('#2f5f8f') },
  { id: 'a3', type: 'upload', file: { name: 'lantern.png' }, previewUrl: swatch('#8f5f2f') },
];

function TrayCase() {
  const [items, setItems] = useState(SEED);
  const [index, setIndex] = useState(null);
  return (
    <div className="panel" style={{ maxWidth: 380, padding: 12, boxSizing: 'border-box' }}>
      <AttachmentTray
        attachments={items}
        ui={ui}
        hint=""
        onRemove={(id) => setItems((list) => list.filter((item) => item.id !== id))}
        onOpen={(next) => setIndex(next)}
      />
      {index !== null && items[index] ? (
        <AttachmentLightbox
          attachments={items}
          index={index}
          ui={ui}
          closeLabel={ui.dismissNotice || 'Close'}
          onClose={() => setIndex(null)}
          onIndex={(next) => setIndex(next)}
          onRemove={(id) => {
            const remaining = items.length - 1;
            setItems((list) => list.filter((item) => item.id !== id));
            setIndex(remaining <= 0 ? null : Math.min(index, remaining - 1));
          }}
        />
      ) : null}
    </div>
  );
}


function BeforeCase() {
  return (
    <div className="panel" style={{ maxWidth: 380, padding: 12, boxSizing: 'border-box' }}>
      <div className="attachments">
        {SEED.map((item) => (
          <div key={item.id} className="attachment-chip">
            <span className="attachment-kind">Upload</span>
            <span className="attachment-name" title={item.file.name}>{item.file.name}</span>
            <button type="button" data-ui-variant="quiet">×</button>
          </div>
        ))}
        <small className="attachments-local-hint">Uploaded attachments sync with this draft</small>
      </div>
      <div className="preview-grid">
        {SEED.map((item) => (
          <img key={item.id} src={item.previewUrl} alt={item.file.name} className="preview" />
        ))}
      </div>
    </div>
  );
}

function ShellCase() {
  return (
    <div>
      <WorkbenchHeader
        hashi={{ connections: [], active_connection: null }}
        language="en"
        layout="telegram"
        onLanguageChange={() => {}}
        onLayoutChange={() => {}}
        onHashiConnectionChange={() => {}}
        onThemeChange={() => {}}
        system={{}}
        theme="forest"
        ui={ui}
      />
      <div className="chat">
        <div className="panel">
          <div className="panel-heading-row" data-controls="closed">
            <span className="title">Agent</span>
            <button type="button" className="panel-controls-toggle" data-testid="runtime-controls-toggle">⚙</button>
            <div className="runtime-controls"><select aria-label="backend"><option>hermes</option></select></div>
          </div>
        </div>
      </div>
    </div>
  );
}

const params = new URLSearchParams(window.location.search);
const root = createRoot(document.getElementById('root'));
const mode = params.get('case');
if (mode === 'before') {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/old.css';
  document.head.append(link);
}
root.render(mode === 'shell' ? <ShellCase /> : mode === 'before' ? <BeforeCase /> : <TrayCase />);
window.fixture = { ready: true };
