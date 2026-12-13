import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Card d574b8a3: the top-level layouts no longer draw their own "Back to chat"
// chrome. The desktop shell already offers the single Layout switcher in the
// global header; only the phone (whose header is hidden) and the standalone
// blackboard page (no shell at all) keep a local exit. These pins keep that
// split from silently regressing.
const read = (rel) => readFile(new URL(rel, import.meta.url), 'utf8');

test('the desktop shell withholds every top-level local exit, the phone keeps them', async () => {
  const app = await read('../../App.jsx');

  // Desktop (no `adaptive`) must not hand a handler to the layout pages…
  assert.match(app, /onOpenSettings=\{openRemoteDesktopSettings\}\n\s*onBack=\{adaptive \?/, 'remote desktop exit is phone-only');
  assert.match(app, /onBack=\{adaptive \? closeFileShare : undefined\}/, 'fileshare exit is phone-only');
  assert.match(app, /onExit=\{adaptive \? leaveToChat : undefined\}/, 'supervision exit is phone-only');
  assert.match(app, /standalone=\{adaptive\}/, 'blackboard back chrome is phone-only');
  assert.match(app, /onExit=\{adaptive \? closeBlackboard : undefined\}/, 'blackboard exit is phone-only');

  // …while the crash boundaries still carry an escape hatch of their own.
  assert.match(app, /<BlackboardBoundary text=\{[^}]*\} onExit=\{closeBlackboard\}>/);
  assert.match(app, /<SupervisionBoundary language=\{language\} onExit=\{leaveToChat\}>/);
});

test('each top-level mode renders its exit only when a handler arrived', async () => {
  const blackboard = await read('../blackboard/BlackboardMode.jsx');
  assert.match(blackboard, /\{standalone && onExit \? \(/, 'blackboard needs the standalone flag');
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
