import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import AttachmentTray from '../../src/features/chat-panel/AttachmentTray.jsx';
import AttachmentLightbox from '../../src/features/chat-panel/AttachmentLightbox.jsx';
import WorkbenchHeader from '../../src/features/workbench-shell/WorkbenchHeader.jsx';
import { useHeightFold } from '../../src/features/workbench-shell/useHeightFold.js';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/patterns/chat-panel.css';
import '../../src/design-system/patterns/workbench-header.css';
import '../../src/design-system/patterns/mobile-workbench.css';
import '../../src/design-system/patterns/adaptive-workbench.css';

const ui = WORKBENCH_UI_TEXT.en;

function swatch(color, width = 96, height = 96, accent = '#ffffff') {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">'
    + '<rect width="' + width + '" height="' + height + '" fill="' + color + '"/>'
    + '<circle cx="' + Math.round(width / 2) + '" cy="' + Math.round(height / 2) + '" r="' + Math.round(Math.min(width, height) / 4) + '" fill="' + accent + '" fill-opacity="0.35"/>'
    + '</svg>';
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

const SEED = [
  { id: 'a1', type: 'upload', file: { name: 'garden.png' }, previewUrl: swatch('#3f7f5f', 160, 90) },
  { id: 'a2', type: 'upload', file: { name: 'harbour.png' }, previewUrl: swatch('#2f5f8f', 90, 140) },
  { id: 'a3', type: 'upload', file: { name: 'light-capture.png' }, previewUrl: swatch('#f5f7fa', 120, 80, '#2563eb') },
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
  const [compactControlsOpen, setCompactControlsOpen, isShortWindow] = useHeightFold();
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
          <div className="panel-header">
            <div className="panel-heading-row" data-controls={compactControlsOpen ? 'open' : 'closed'}>
              {isShortWindow ? (
                <button
                  type="button"
                  className="panel-controls-toggle"
                  data-testid="runtime-controls-toggle"
                  data-ui-variant="quiet"
                  aria-expanded={compactControlsOpen}
                  onClick={() => setCompactControlsOpen((open) => !open)}
                >⚙</button>
              ) : null}
              <span className="title">Agent</span>
            </div>
            <div className="runtime-controls"><select aria-label="backend"><option>hermes</option></select></div>
          </div>
        </div>
      </div>
    </div>
  );
}

function RegularComposerCase() {
  const [items, setItems] = useState(SEED);
  const [index, setIndex] = useState(null);
  return (
    <div className="app is-regular" data-theme="light" style={{ height: 'auto', minHeight: 280, padding: 16, background: '#eef2f7', boxSizing: 'border-box' }}>
      <div className="panel" style={{ maxWidth: 460, boxSizing: 'border-box' }}>
        <div className="panel-heading-row" data-controls="closed" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span className="title">Chloe (MSI)</span>
          <button type="button" className="panel-controls-toggle" data-testid="runtime-controls-toggle">⚙</button>
        </div>
        <AttachmentTray
          attachments={items}
          ui={ui}
          hint=""
          onRemove={(id) => setItems((list) => list.filter((item) => item.id !== id))}
          onOpen={(next) => setIndex(next)}
        />
        <div className="composer-field">
          <textarea
            data-testid="composer-input"
            rows={2}
            style={{ boxSizing: 'border-box' }}
            defaultValue="Check these 3 screenshots please"
          />
        </div>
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
    </div>
  );
}

function MobileChatCase() {
  const [items, setItems] = useState(SEED);
  const [index, setIndex] = useState(null);
  return (
    <div className="app is-mobile" data-theme="light" style={{ display: 'flex', flexDirection: 'column', boxSizing: 'border-box' }}>
      <div className="workbench-screen">
        <div className="mobile-chat-layout">
          <div className="mobile-chat-header" data-testid="mobile-chat-header">
            <button type="button" className="mobile-chat-back" aria-label="Back">‹</button>
            <div className="mobile-chat-identity">
              <strong>Chloe (MSI)</strong>
              <small>Online</small>
            </div>
            <button type="button" className="mobile-chat-tools" aria-label="Tools">⋯</button>
          </div>
          <div className="telegram-main mobile-page-chat" style={{ display: 'flex', flexDirection: 'column' }}>
            <div className="panel" data-testid="mobile-chat-panel" style={{ boxSizing: 'border-box' }}>
              <div className="chat chat-transcript">
                <div className="msg assistant">
                  <div className="msg-content">Send me the screenshots and I will check them.</div>
                </div>
              </div>
              {items.length > 0 ? (
                <AttachmentTray
                  attachments={items}
                  ui={ui}
                  hint=""
                  onRemove={(id) => setItems((list) => list.filter((item) => item.id !== id))}
                  onOpen={(next) => setIndex(next)}
                />
              ) : null}
              <div className="composer-field">
                <textarea
                  data-testid="composer-input"
                  rows={2}
                  defaultValue="Check these 3 screenshots please"
                />
              </div>
              <div className="controls-row">
                <button type="button" className="attach-btn" aria-label="Attach">+</button>
                <button type="button" className="send" aria-label="Send">↑</button>
              </div>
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
root.render(
  mode === 'shell' ? <ShellCase />
    : mode === 'before' ? <BeforeCase />
      : mode === 'regular' ? <RegularComposerCase />
        : mode === 'mobile-chat' ? <MobileChatCase />
          : <TrayCase />,
);
window.fixture = { ready: true };
