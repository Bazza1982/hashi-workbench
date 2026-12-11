import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isSupportedWorkbenchLayout,
  normalizeWorkbenchLayout,
  WORKBENCH_DEFAULT_LAYOUT,
} from './layoutPolicy.js';

test('Workbench exposes Simple, Workbench, Chat Mode, Canvas, Minato, and Remote Desktop layouts', () => {
  assert.equal(isSupportedWorkbenchLayout('simple'), true);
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
  for (const layout of ['simple', 'workspace', 'telegram', 'canvas', 'minato', 'remote-desktop']) {
    assert.equal(normalizeWorkbenchLayout(layout), layout);
  }
  assert.equal(normalizeWorkbenchLayout('virtual-desktop'), 'remote-desktop');
  for (const layout of ['enterprise', 'unknown', null, undefined, '']) {
    assert.equal(normalizeWorkbenchLayout(layout), 'telegram');
  }
});
