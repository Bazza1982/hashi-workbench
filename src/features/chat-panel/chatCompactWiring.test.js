// Guards the wiring the compact-layout pass depends on: the composer draws the tray
// instead of the old chip strip, the shell chrome can fold, and a saved draft is a dot.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const read = (relative) => fs.readFile(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

test('the composer mounts the tray and the lightbox instead of the old strip', async () => {
  const source = await read('./AgentPanel.jsx');
  assert.match(source, /import AttachmentTray from '\.\/AttachmentTray\.jsx';/);
  assert.match(source, /import AttachmentLightbox from '\.\/AttachmentLightbox\.jsx';/);
  assert.match(source, /<AttachmentTray/);
  assert.match(source, /<AttachmentLightbox/);
  assert.doesNotMatch(source, /className="attachment-chip"/, 'the chip strip is gone');
  assert.doesNotMatch(source, /className="preview-grid"/, 'the duplicated preview grid is gone');
  assert.doesNotMatch(source, /draftText\.draftAttachmentsSynced/, 'the sync sentence is gone');
});

test('normal draft syncing and saved states stay silent without pushing the composer apart', async () => {
  const source = await read('./AgentPanel.jsx');
  assert.doesNotMatch(source, /draftText\.draftSyncing/, 'Syncing draft does not occupy a standalone row');
  assert.doesNotMatch(source, /composer-draft-status\$\{.*is-dot/, 'saved draft dot row is gone');
  assert.match(source, /draftPersistenceError \? draftText\.draftSaveFailed : draftText\.draftOffline/);
});

test('the runtime row folds behind a gear and the header folds behind a toggle', async () => {
  const panel = await read('./AgentPanel.jsx');
  assert.match(panel, /data-controls=\{compactControlsOpen \? 'open' : 'closed'\}/);
  assert.match(panel, /data-testid="runtime-controls-toggle"/);

  const header = await read('../workbench-shell/WorkbenchHeader.jsx');
  assert.match(header, /data-details=\{mobile \|\| detailsOpen \? 'open' : 'closed'\}/);
  assert.match(header, /data-testid="header-details-toggle"/);
});

test('the stylesheet folds only on short windows and keeps the desktop layout intact', async () => {
  const panelCss = await read('../../design-system/patterns/chat-panel.css');
  assert.match(panelCss, /\.attachment-tray \{/);
  assert.match(panelCss, /\.attachment-tile \{[^}]*width: 72px/s);
  assert.match(panelCss, /@media \(max-height: 639px\) \{\s*\.panel-heading-row \.panel-controls-toggle/s);
  assert.match(panelCss, /\.panel-heading-row\[data-controls="closed"\] ~ \.runtime-controls/);

  const headerCss = await read('../../design-system/patterns/workbench-header.css');
  assert.match(headerCss, /@media \(max-height: 639px\) \{/);
  assert.match(headerCss, /header\.wb-head\[data-details="closed"\] \.header-right \{ display: none; \}/);
  assert.match(headerCss, /\.header-details-toggle \{ display: none; \}/);
});
