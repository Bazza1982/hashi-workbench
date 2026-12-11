import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADAPTIVE_MEDIA_QUERY,
  MOBILE_MEDIA_QUERY,
  MOBILE_TABS,
  REGULAR_MEDIA_QUERY,
  SHORT_SURFACE_MEDIA_QUERY,
  isMobileComposerEnter,
  layoutMobileTab,
  mobileChatBackRoute,
  mobileMessageTime,
  mobileRouteHash,
  mobileView,
  readMobileRoute,
  workbenchLayoutMode,
} from './mobileLayoutPolicy.js';
import { getMobileWorkbenchText } from './mobileWorkbenchText.js';

const home = { tab: 'chats', agentId: null, pane: 'chat' };

test('layout media queries and mobile tabs stay canonical', () => {
  assert.equal(MOBILE_MEDIA_QUERY, '(max-width: 759px)');
  assert.equal(ADAPTIVE_MEDIA_QUERY, '(max-width: 1099px)');
  assert.equal(REGULAR_MEDIA_QUERY, '(min-width: 760px) and (max-width: 1099px)');
  assert.deepEqual(MOBILE_TABS, ['chats', 'canvas', 'console', 'settings']);
});

test('available width selects compact, regular and wide presentation modes', () => {
  for (const width of [0, 320, 759]) assert.equal(workbenchLayoutMode(width), 'compact');
  for (const width of [760, 834, 1099]) assert.equal(workbenchLayoutMode(width), 'regular');
  for (const width of [1100, 1440, Number.POSITIVE_INFINITY, -1]) assert.equal(workbenchLayoutMode(width), 'wide');
  // Phone landscape stays compact, while short desktop/split-screen windows stay desktop
  assert.equal(SHORT_SURFACE_MEDIA_QUERY, '(max-width: 959px) and (max-height: 500px)');
  assert.equal(workbenchLayoutMode(844, 390, 844, 390), 'compact');
  assert.equal(workbenchLayoutMode(932, 430, 430, 932), 'compact');
  assert.equal(workbenchLayoutMode(900, 450, 1920, 1080), 'regular');
  assert.equal(workbenchLayoutMode(900, 450), 'regular');
  assert.equal(workbenchLayoutMode(1280, 540, 1920, 1080), 'wide');
  assert.equal(workbenchLayoutMode(1366, 580, 1920, 1080), 'wide');
  assert.equal(workbenchLayoutMode(1024, 560, 1920, 1080), 'regular');
  assert.equal(workbenchLayoutMode(900, 560, 1920, 1080), 'regular');
});

test('an ordinary URL starts on the agent list, not a stored desktop conversation', () => {
  for (const hash of ['', '#', '#other', '#wb/unknown']) assert.deepEqual(readMobileRoute(hash), home);
});

test('agent chat, controls and details round-trip without ambiguous IDs', () => {
  for (const agentId of ['lily', '小蕾', 'agent/a b', 'a?#&=%']) {
    for (const pane of ['chat', 'details', 'controls']) {
      const route = { tab: 'chats', agentId, pane };
      assert.deepEqual(readMobileRoute(mobileRouteHash(route)), route);
    }
  }
});

test('bad encoded IDs and unsupported nested routes fall back safely', () => {
  for (const hash of ['#wb/chats/%E0%A4%A', '#wb/chats/%00', '#wb/chats/a/delete', '#wb/canvas/a', '#wb/chats/a/details/x', `#wb/chats/${'x'.repeat(257)}`]) {
    assert.deepEqual(readMobileRoute(hash), home);
  }
});

test('navigation maps to existing views, including Simple on the unscoped Chats route', () => {
  const expected = { chats: 'telegram', canvas: 'canvas', console: 'minato', settings: 'settings', workspace: 'workspace', 'remote-desktop': 'remote-desktop' };
  for (const [tab, view] of Object.entries(expected)) {
    assert.equal(mobileView(readMobileRoute(mobileRouteHash({ tab }))), view);
  }
  assert.equal(mobileView(home, 'simple'), 'simple');
  assert.equal(mobileView({ tab: 'chats', agentId: 'mimi', pane: 'chat' }, 'simple'), 'telegram');
});

test('legacy desktop links resolve to the canonical remote desktop route', () => {
  const route = { tab: 'remote-desktop', agentId: null, pane: 'chat' };
  assert.deepEqual(readMobileRoute('#wb/desktop'), route);
  assert.equal(mobileRouteHash({ tab: 'desktop' }), '#wb/remote-desktop');
});

test('invalid timestamps do not display misleading dates', () => {
  for (const value of ['', null, 'not-a-date']) assert.equal(mobileMessageTime(value), '');
  assert.ok(mobileMessageTime('2026-01-01T00:00:00Z', 'en'));
});

test('mobile composer Enter is kept out of the desktop send shortcut, including IME', () => {
  const target = { tagName: 'TEXTAREA', closest: (selector) => selector === '.panel' ? {} : null };
  assert.equal(isMobileComposerEnter({ key: 'Enter', target }), true);
  assert.equal(isMobileComposerEnter({ key: 'Enter', target, nativeEvent: { isComposing: true } }), true);
  assert.equal(isMobileComposerEnter({ key: 'a', target }), false);
  assert.equal(isMobileComposerEnter({ key: 'Enter', target: { ...target, tagName: 'INPUT' } }), false);
  assert.equal(isMobileComposerEnter({ key: 'Enter', target: { ...target, closest: () => ({}) } }), false);
});

test('all new labels cover the four active locales and frozen locales fall back', () => {
  const keys = Object.keys(getMobileWorkbenchText('en')).sort();
  for (const lang of ['ja', 'zh-CN', 'zh-TW']) {
    const text = getMobileWorkbenchText(lang);
    assert.deepEqual(Object.keys(text).sort(), keys);
    for (const value of Object.values(text)) assert.ok(typeof value === 'string' && value.length);
  }
  for (const lang of ['ko', 'de', 'fr', 'ru', 'ar', 'unknown']) assert.equal(getMobileWorkbenchText(lang), getMobileWorkbenchText('en'));
});

test('chat header back targets the route hierarchy instead of the browser history stack', () => {
  const agentA = readMobileRoute('#wb/chats/agent-a');
  const agentB = readMobileRoute('#wb/chats/agent-b');
  const historyBeforeBack = [home, agentA, agentB];

  const chatTarget = mobileChatBackRoute(historyBeforeBack.at(-1));
  assert.deepEqual(chatTarget, home);
  assert.equal(mobileRouteHash(chatTarget), '#wb/chats');

  for (const pane of ['details', 'controls']) {
    const nested = { ...agentB, pane };
    assert.deepEqual(mobileChatBackRoute(nested), {
      tab: 'chats', agentId: 'agent-b', pane: 'chat',
    });
  }

  assert.deepEqual(
    mobileChatBackRoute(readMobileRoute('#wb/chats/direct-link')),
    home,
  );
  assert.deepEqual(mobileChatBackRoute(), home);
});

test('a layout the adaptive shell can show gets its own tab, so a phone leaves the conversation', () => {
  // Minato lives under the console tab; without a mapping the layout changed but
  // the route stayed on #wb/chats, so the phone kept rendering the conversation.
  assert.equal(layoutMobileTab('canvas'), 'canvas');
  assert.equal(layoutMobileTab('minato'), 'console');
  assert.equal(layoutMobileTab('remote-desktop'), 'remote-desktop');
  assert.equal(layoutMobileTab('fileshare'), 'fileshare');
  // Opening the full workbench from #wb/console used to change the layout but
  // keep the console tab, so the phone stayed on Minato: the chat layouts own
  // the chats tab.
  assert.equal(layoutMobileTab('telegram'), 'chats', 'the full workbench route is the chats tab');
  assert.equal(layoutMobileTab('workbench'), 'chats', 'the workbench layout route is the chats tab');
  assert.equal(layoutMobileTab('supervision'), null, 'layouts without a tab must not pretend to navigate');
});
