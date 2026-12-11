import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTouchControls } from './remoteDesktopInputMode.js';
import {
  REMOTE_DESKTOP_QUICK_SHORTCUTS, remoteDesktopShortcut, desktopShortcutEvents,
} from './remoteDesktopShortcuts.js';

test('a phone or a touch-only screen keeps the on-screen mouse buttons', () => {
  assert.equal(resolveTouchControls({ mobile: true, finePointer: false }), true);
  assert.equal(resolveTouchControls({ mobile: true, finePointer: true }), true);
  assert.equal(resolveTouchControls({ mobile: false, finePointer: false }), true,
    'a touch-only device has no fine pointer and needs the mouse buttons');
});

test('a desktop keeps the quick row even when the screen also accepts touch', () => {
  assert.equal(resolveTouchControls({ mobile: false, finePointer: true }), false,
    'a touchscreen laptop with a trackpad is still used with a pointer');
  assert.equal(resolveTouchControls({ mobile: false, finePointer: null }), false,
    'a browser we cannot probe is treated as a desktop');
});

test('every quick action is a real shortcut, and page up/down page the target', () => {
  assert.deepEqual([...REMOTE_DESKTOP_QUICK_SHORTCUTS], [
    'alt_tab', 'win_l', 'win_d', 'alt_f4', 'ctrl_shift_escape',
    'ctrl_c', 'ctrl_v', 'page_up', 'page_down',
  ]);
  for (const id of REMOTE_DESKTOP_QUICK_SHORTCUTS) {
    const shortcut = remoteDesktopShortcut(id);
    assert.ok(shortcut && shortcut.label, id + ' must exist in the catalogue');
    assert.equal(shortcut.id, id);
  }
  assert.equal(new Set(REMOTE_DESKTOP_QUICK_SHORTCUTS).size, REMOTE_DESKTOP_QUICK_SHORTCUTS.length);
  const pageDown = desktopShortcutEvents('page_down');
  assert.ok(pageDown.some(event => event.kind === 'key_down' && event.key === 'PageDown'),
    'page down must page the target');
  assert.ok(pageDown.some(event => event.kind === 'key_up' && event.key === 'PageDown'),
    'and must release it so the key does not stay stuck');
  const altTab = desktopShortcutEvents('alt_tab');
  assert.ok(altTab.some(event => event.kind === 'key_down' && event.key === 'AltLeft'));
  assert.equal(remoteDesktopShortcut('not_a_shortcut'), null);
});
