import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import {
  isSupportedWorkbenchLayout,
  normalizeWorkbenchLayout,
  WORKBENCH_DEFAULT_LAYOUT,
} from './layoutPolicy.js';

test('Workbench exposes Workbench, Chat Mode, Canvas, Minato and Remote Desktop layouts', () => {
  assert.equal(isSupportedWorkbenchLayout('simple'), false);
  assert.equal(isSupportedWorkbenchLayout('workspace'), true);
  assert.equal(isSupportedWorkbenchLayout('telegram'), true);
  assert.equal(isSupportedWorkbenchLayout('canvas'), true);
  assert.equal(isSupportedWorkbenchLayout('minato'), true);
  assert.equal(isSupportedWorkbenchLayout('remote-desktop'), true);
  assert.equal(isSupportedWorkbenchLayout('virtual-desktop'), true);
  assert.equal(isSupportedWorkbenchLayout('enterprise'), false);
});

test('fresh and unsupported layouts use Chat Mode while saved choices survive', () => {
  assert.equal(WORKBENCH_DEFAULT_LAYOUT, 'telegram');
  for (const layout of ['workspace', 'telegram', 'canvas', 'minato', 'remote-desktop']) {
    assert.equal(normalizeWorkbenchLayout(layout), layout);
  }
  assert.equal(normalizeWorkbenchLayout('virtual-desktop'), 'remote-desktop');
  for (const layout of ['enterprise', 'unknown', null, undefined, '']) {
    assert.equal(normalizeWorkbenchLayout(layout), 'telegram');
  }
});

test('Simple Mode is hidden from the layout selector and saved profiles open Chat Mode', async () => {
  const header = await fs.readFile(
    new URL('./features/workbench-shell/WorkbenchHeader.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(header, /<option value="simple">/, 'the selector must not offer Simple Mode');
  assert.equal(normalizeWorkbenchLayout('simple'), 'telegram',
    'a stored simple layout opens Chat Mode instead of the hidden surface');
});
