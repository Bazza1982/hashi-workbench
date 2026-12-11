import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

import {
  chatPanelTrackStyles,
  chatPanelWidthBudget,
  clampChatPanelWidth,
  CHAT_CONVERSATION_MIN_WIDTH,
  CHAT_PANEL_DEFAULT_WIDTH,
  CHAT_PANEL_GAP,
  CHAT_PANEL_LAYOUT_STORAGE_KEY,
  CHAT_PANEL_MAX_WIDTH,
  CHAT_PANEL_MIN_WIDTH,
  CHAT_PANEL_RAIL_WIDTH,
  decodeChatPanelLayout,
  emptyChatPanelLayout,
  encodeChatPanelLayout,
  readChatPanelLayout,
  resolveChatPanelLayout,
  writeChatPanelLayout,
} from './chatPanelLayout.js';
import { getChatPanelText } from './chatPanelText.js';

const { default: ChatPanelSeparator } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { default } from './ChatPanelSeparator.jsx';",
});

const here = path.dirname(fileURLToPath(import.meta.url));
const featureRoot = path.resolve(here, '..');
const read = (relative) => fs.readFileSync(path.join(featureRoot, relative), 'utf8');

function memoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
    get length() { return store.size; },
    key: (index) => [...store.keys()][index] ?? null,
  };
}

test('an untouched profile paints the approved default tracks', () => {
  const layout = emptyChatPanelLayout();
  const resolved = resolveChatPanelLayout(layout, 1600);
  assert.equal(resolved.leftWidth, CHAT_PANEL_DEFAULT_WIDTH);
  assert.equal(resolved.rightWidth, CHAT_PANEL_DEFAULT_WIDTH);
  assert.equal(resolved.leftCollapsed, false);
  assert.equal(resolved.rightCollapsed, false);
  assert.equal(
    resolved.conversationWidth,
    1600 - (CHAT_PANEL_DEFAULT_WIDTH * 2) - (CHAT_PANEL_GAP * 2),
  );
  // No stored preference means no inline custom properties: the CSS tokens
  // keep owning the layout exactly as they did before this feature.
  assert.deepEqual(chatPanelTrackStyles(layout, 1600), {});
});

test('collapsing a panel frees its column but keeps the expand rail lane', () => {
  const stored = { ...emptyChatPanelLayout(), leftCollapsed: true };
  const resolved = resolveChatPanelLayout(stored, 1600);
  assert.equal(resolved.leftWidth, CHAT_PANEL_RAIL_WIDTH, 'the collapsed lane is the rail');
  assert.equal(
    resolved.conversationWidth,
    1600 - CHAT_PANEL_DEFAULT_WIDTH - CHAT_PANEL_RAIL_WIDTH - (CHAT_PANEL_GAP * 2),
  );
  // The freed column keeps one slim lane for the panel's own expand handle.
  assert.deepEqual(chatPanelTrackStyles(stored, 1600), {
    '--wb-chat-panel-left-track': `${CHAT_PANEL_RAIL_WIDTH}px`,
  });

  const both = { ...emptyChatPanelLayout(), leftCollapsed: true, rightCollapsed: true };
  assert.deepEqual(chatPanelTrackStyles(both, 1600), {
    '--wb-chat-panel-left-track': `${CHAT_PANEL_RAIL_WIDTH}px`,
    '--wb-chat-panel-right-track': `${CHAT_PANEL_RAIL_WIDTH}px`,
  });
  assert.equal(resolveChatPanelLayout(both, 1600).conversationWidth,
    1600 - (CHAT_PANEL_RAIL_WIDTH * 2) - (CHAT_PANEL_GAP * 2));
});

test('stored widths are painted and survive a re-read', () => {
  const storage = memoryStorage();
  const written = writeChatPanelLayout({ leftWidth: 360, rightWidth: 280 }, storage);
  assert.equal(storage.getItem(CHAT_PANEL_LAYOUT_STORAGE_KEY), encodeChatPanelLayout(written));
  const restored = readChatPanelLayout(storage);
  assert.equal(restored.leftWidth, 360);
  assert.equal(restored.rightWidth, 280);
  assert.deepEqual(chatPanelTrackStyles(restored, 1600), {
    '--wb-chat-panel-left-track': '360px',
    '--wb-chat-panel-right-track': '280px',
  });
});

test('a broken or hostile stored value falls back to the default layout', () => {
  assert.deepEqual(decodeChatPanelLayout('not json'), emptyChatPanelLayout());
  assert.deepEqual(decodeChatPanelLayout('{"leftWidth":9000}'), emptyChatPanelLayout());
  assert.deepEqual(decodeChatPanelLayout('{"leftWidth":"wide","rightWidth":-4}'), emptyChatPanelLayout());
  assert.deepEqual(decodeChatPanelLayout('[1,2,3]'), emptyChatPanelLayout());
  assert.deepEqual(decodeChatPanelLayout('{"leftWidth":300,"leftCollapsed":"yes"}'), {
    ...emptyChatPanelLayout(),
    leftWidth: 300,
  });
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.deepEqual(readChatPanelLayout(blocked), emptyChatPanelLayout());
  assert.doesNotThrow(() => writeChatPanelLayout({ leftWidth: 320 }, blocked));
});

test('dragging respects the per-panel floor and ceiling', () => {
  assert.equal(clampChatPanelWidth(10, { available: 1600 }), CHAT_PANEL_MIN_WIDTH);
  assert.equal(clampChatPanelWidth(9000, { available: 1600 }), CHAT_PANEL_MAX_WIDTH);
  assert.equal(clampChatPanelWidth('nonsense', { available: 1600 }), CHAT_PANEL_DEFAULT_WIDTH);
  assert.equal(clampChatPanelWidth(320.4, { available: 1600 }), 320);
});

test('the conversation column can never be dragged unusable', () => {
  // 1100px is the first desktop width, so the budget is genuinely tight there.
  const available = 1110;
  const budget = chatPanelWidthBudget(available);
  assert.equal(budget, available - CHAT_CONVERSATION_MIN_WIDTH - (CHAT_PANEL_GAP * 2));

  const widened = clampChatPanelWidth(CHAT_PANEL_MAX_WIDTH, {
    available,
    otherWidth: CHAT_PANEL_MAX_WIDTH,
  });
  const resolved = resolveChatPanelLayout(
    { ...emptyChatPanelLayout(), leftWidth: CHAT_PANEL_MAX_WIDTH, rightWidth: widened },
    available,
  );
  assert.ok(resolved.conversationWidth >= CHAT_CONVERSATION_MIN_WIDTH,
    `conversation fell to ${resolved.conversationWidth}`);
  assert.ok(resolved.leftWidth >= CHAT_PANEL_MIN_WIDTH);
  assert.ok(resolved.rightWidth >= CHAT_PANEL_MIN_WIDTH);
});

test('a narrowing window shrinks the painted panels, not the stored wish', () => {
  const stored = {
    ...emptyChatPanelLayout(),
    leftWidth: CHAT_PANEL_MAX_WIDTH,
    rightWidth: CHAT_PANEL_MAX_WIDTH,
  };
  const wide = resolveChatPanelLayout(stored, 1600);
  assert.equal(wide.leftWidth, CHAT_PANEL_MAX_WIDTH);
  const narrow = resolveChatPanelLayout(stored, 1110);
  assert.ok(narrow.conversationWidth >= CHAT_CONVERSATION_MIN_WIDTH);
  assert.ok(narrow.leftWidth < wide.leftWidth);
  // The preference itself is untouched: widening the window restores it.
  assert.equal(stored.leftWidth, CHAT_PANEL_MAX_WIDTH);
  assert.equal(resolveChatPanelLayout(stored, 1600).leftWidth, CHAT_PANEL_MAX_WIDTH);
});

test('the separator is an accessible, keyboard-resizable control', () => {
  const html = renderToStaticMarkup(createElement(ChatPanelSeparator, {
    available: 1600,
    label: getChatPanelText('en').resizeChatList,
    onCommit() {},
    onPreview() {},
    otherWidth: CHAT_PANEL_DEFAULT_WIDTH,
    side: 'left',
    value: 320,
  }));
  assert.match(html, /role="separator"/);
  assert.match(html, /tabindex="0"/);
  assert.match(html, /aria-orientation="vertical"/);
  assert.match(html, /aria-label="Resize chat list"/);
  assert.match(html, /aria-valuenow="320"/);
  assert.match(html, new RegExp(`aria-valuemin="${CHAT_PANEL_MIN_WIDTH}"`));
  assert.match(html, new RegExp(`aria-valuemax="${CHAT_PANEL_MAX_WIDTH}"`));
  assert.match(html, /data-chat-panel-separator="left"/);
});

test('every shipped locale names the panel controls', () => {
  for (const language of ['en', 'ja', 'zh-CN', 'zh-TW']) {
    const text = getChatPanelText(language);
    for (const key of [
      'collapseChatList', 'expandChatList', 'collapseAgentOverview', 'expandAgentOverview',
      'resizeChatList', 'resizeAgentOverview',
    ]) {
      assert.ok(text[key] && text[key].trim(), `${language} is missing ${key}`);
    }
  }
  assert.equal(getChatPanelText('ko'), getChatPanelText('en'));
});

test('panel controls stay out of the way below the desktop breakpoint', () => {
  const chatMode = read('chat-mode/ChatMode.jsx');
  assert.match(chatMode, /const desktopPanels = !mobile && !regular;/);
  assert.match(chatMode, /desktopPanels && panelLayout \? \(/);
  // The declarative layout must not be replaced by inline widths on mobile.
  const css = read('../design-system/patterns/chat-mode.css');
  assert.match(css, /@media \(max-width: 879px\) \{\s*\.telegram-layout \{\s*grid-template-columns: 1fr;/);
});
