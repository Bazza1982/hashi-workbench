import { useCallback, useEffect, useState } from 'react';

import {
  CHAT_PANEL_SIDES,
  emptyChatPanelLayout,
  readChatPanelLayout,
  writeChatPanelLayout,
} from './chatPanelLayout.js';

const COLLAPSE_KEYS = {
  left: 'leftCollapsed',
  right: 'rightCollapsed',
};

const WIDTH_KEYS = {
  left: 'leftWidth',
  right: 'rightWidth',
};

/**
 * Owns the desktop panel layout preference and persists it.
 *
 * Chat Mode owns both the collapse toggles (they live on the panels themselves)
 * and the separators, so one hook holds the state for all of them and writes it
 * back to storage so a reload keeps the user's arrangement. Nothing here runs on
 * mobile or tablet widths; those breakpoints keep their existing layout.
 */
export default function useChatPanelLayout() {
  const [layout, setLayout] = useState(() => readChatPanelLayout());

  useEffect(() => {
    writeChatPanelLayout(layout);
  }, [layout]);

  const toggle = useCallback((side) => {
    if (!CHAT_PANEL_SIDES.includes(side)) return;
    const key = COLLAPSE_KEYS[side];
    setLayout((previous) => ({ ...previous, [key]: !previous[key] }));
  }, []);

  const setWidth = useCallback((side, width) => {
    if (!CHAT_PANEL_SIDES.includes(side)) return;
    const key = WIDTH_KEYS[side];
    const next = Number(width);
    if (!Number.isFinite(next)) return;
    setLayout((previous) => {
      const rounded = Math.round(next);
      if (previous[key] === rounded) return previous;
      return { ...previous, [key]: rounded };
    });
  }, []);

  const reset = useCallback(() => setLayout(emptyChatPanelLayout()), []);

  return {
    layout,
    reset,
    setWidth,
    toggle,
  };
}
