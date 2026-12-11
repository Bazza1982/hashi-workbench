import { useCallback, useRef } from 'react';

import {
  clampChatPanelWidth,
  CHAT_PANEL_MAX_WIDTH,
  CHAT_PANEL_MIN_WIDTH,
} from './chatPanelLayout.js';

/**
 * Drag/keyboard separator between the conversation column and a side panel.
 *
 * Mirrors the approved Canvas inspector resizer: `role="separator"`, pointer
 * capture, arrow/Home/End keys and RTL-aware movement. Widths are previewed
 * through `onPreview` while the pointer moves so a drag never re-renders the
 * whole Workbench shell, and committed once on release.
 */
export default function ChatPanelSeparator({
  available,
  label,
  onCancel,
  onCommit,
  onPreview,
  otherWidth,
  side,
  value,
}) {
  const dragRef = useRef(null);

  const clamp = useCallback((width) => clampChatPanelWidth(width, { available, otherWidth }), [
    available,
    otherWidth,
  ]);

  const isRtl = (element) => {
    try {
      return globalThis.getComputedStyle?.(element)?.direction === 'rtl';
    } catch {
      return false;
    }
  };

  const handlePointerDown = useCallback((event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragRef.current = {
      pointerId: event.pointerId,
      startWidth: value,
      startX: event.clientX,
      rtl: isRtl(event.currentTarget),
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }, [value]);

  const handlePointerMove = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const physical = event.clientX - drag.startX;
    const inline = drag.rtl ? -physical : physical;
    const delta = side === 'left' ? inline : -inline;
    onPreview?.(clamp(drag.startWidth + delta));
  }, [clamp, onPreview, side]);

  const finish = useCallback((event, commit) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    const physical = event.clientX - drag.startX;
    const inline = drag.rtl ? -physical : physical;
    const delta = side === 'left' ? inline : -inline;
    // A cancelled pointer never moved anywhere meaningful: keep the saved width.
    const width = commit ? clamp(drag.startWidth + delta) : drag.startWidth;
    if (commit) onCommit?.(width);
    else onCancel?.(width);
  }, [clamp, onCancel, onCommit, side]);

  const handleKeyDown = useCallback((event) => {
    const rtl = isRtl(event.currentTarget);
    const step = 16;
    const physical = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
    let next = null;
    if (event.key === 'Home') next = CHAT_PANEL_MIN_WIDTH;
    else if (event.key === 'End') next = CHAT_PANEL_MAX_WIDTH;
    else if (physical) {
      const inline = rtl ? -physical : physical;
      next = value + (side === 'left' ? inline : -inline);
    }
    if (next === null) return;
    event.preventDefault();
    onCommit?.(clamp(next));
  }, [clamp, onCommit, side, value]);

  return (
    <div
      className={`chat-panel-separator is-${side}`}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemax={CHAT_PANEL_MAX_WIDTH}
      aria-valuemin={CHAT_PANEL_MIN_WIDTH}
      aria-valuenow={value}
      data-chat-panel-separator={side}
      onKeyDown={handleKeyDown}
      onPointerCancel={(event) => finish(event, false)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(event) => finish(event, true)}
    />
  );
}
