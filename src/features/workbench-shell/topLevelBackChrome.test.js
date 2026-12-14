import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Blackboard always has a direct return path. Other layouts keep the shell defaults.
const read = (rel) => readFile(new URL(rel, import.meta.url), 'utf8');

test('the desktop shell offers a local exit for Blackboard', async () => {
  const app = await read('../../App.jsx');

  // Other layout pages retain their mobile exits.
  assert.match(app, /onOpenSettings=\{openRemoteDesktopSettings\}\n\s*onBack=\{adaptive \?/, 'remote desktop exit is phone-only');
  assert.match(app, /onBack=\{adaptive \? closeFileShare : undefined\}/, 'fileshare exit is phone-only');
  assert.match(app, /onExit=\{adaptive \? leaveToChat : undefined\}/, 'supervision exit is phone-only');
  assert.match(app, /<BlackboardMode\b[^>]*onExit=\{closeBlackboard\}/);

  // …while the crash boundaries still carry an escape hatch of their own.
  assert.match(app, /<BlackboardBoundary text=\{[^}]*\} onExit=\{closeBlackboard\}>/);
  assert.match(app, /<SupervisionBoundary language=\{language\} onExit=\{leaveToChat\}>/);
});

test('each top-level mode renders its exit only when a handler arrived', async () => {
  const blackboard = await read('../blackboard/BlackboardHeader.jsx');
  assert.match(blackboard, /\{onExit &&/, 'blackboard needs an exit handler');
  assert.match(blackboard, /className="blackboard-back"/);

  const supervision = await read('../supervision/SupervisionMode.jsx');
  assert.match(supervision, /const back = onExit \? \(/);

  const fileShare = await read('../fileshare/FileShareMode.jsx');
  assert.match(fileShare, /\{onBack \? <button[^>]*aria-label=\{text\.back\}/, 'fileshare header exit is guarded');

  const fileLibrary = await read('../fileshare/FileLibraryMode.jsx');
  assert.match(fileLibrary, /\{onBack \? <button[^>]*className="file-library-back"/, 'library header exit is guarded');

  const remote = await read('../remote-desktop/RemoteDesktopMode.jsx');
  assert.match(remote, /\{onBack \? <button[^>]*aria-label=\{text\.back\}/, 'remote desktop exit is guarded');
});
