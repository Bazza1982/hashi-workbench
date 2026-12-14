import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const STORAGE_KEY = 'hashi-workbench-live-call-window-v1';
export const LIVE_CALL_REVEAL_EVENT = 'hashi-workbench:reveal-live-call';

function preferences() {
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) || 'null');
    return {
      collapsed: value?.collapsed === true,
      position: Number.isFinite(value?.position?.x) && Number.isFinite(value?.position?.y)
        ? { x: value.position.x, y: value.position.y } : null,
    };
  } catch { return { collapsed: false, position: null }; }
}

function viewport() {
  const view = globalThis.window?.visualViewport;
  return {
    width: view?.width || globalThis.window?.innerWidth || 1280,
    height: view?.height || globalThis.window?.innerHeight || 800,
    x: view?.offsetLeft || 0,
    y: view?.offsetTop || 0,
  };
}

function geometry(view, position, collapsed, expandedHeight=360) {
  const mobile = view.width < 760;
  const inset = mobile && !collapsed ? 0 : 16;
  const width = Math.max(0, Math.min(mobile && !collapsed ? view.width : 390, view.width - inset * 2));
  const height = Math.max(0, Math.min(collapsed ? 76 : mobile ? view.height : expandedHeight, view.height - inset * 2));
  const maxX = Math.max(inset, view.width - width - inset);
  const composer = mobile && collapsed ? document.querySelector('.telegram-main:not([hidden]) .composer-field')?.getBoundingClientRect() : null;
  const maxY = Math.max(inset, Math.min(view.height - height - inset, composer?.top>0 ? composer.top-view.y-height-8 : Infinity));
  // A minimized phone window docks under the top app bar by default, so the
  // chat composer below stays usable; once dragged it follows the user, clamped.
  const defaultY = Math.min(maxY, 64);
  const x = mobile ? (collapsed ? Math.min(maxX, Math.max(inset, position?.x ?? maxX)) : 0)
    : Math.min(maxX, Math.max(inset, position?.x ?? maxX));
  const y = mobile ? (collapsed ? Math.min(maxY, Math.max(inset, position?.y ?? defaultY)) : 0)
    : Math.min(maxY, Math.max(inset, position?.y ?? inset));
  return { mobile, width, height, x: x + view.x, y: y + view.y, localX: x, localY: y };
}

/** Display-only state. Moving or hiding the window never touches call media. */
export function useLiveCallWindow(panelVisible, {expandedHeight=360}={}) {
  const [choice, setChoice] = useState(preferences);
  const [view, setView] = useState(viewport);
  const panelRef = useRef(null);
  const drag = useRef(null);
  const bounds = geometry(view, choice.position, choice.collapsed, expandedHeight);
  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;

  useEffect(() => {
    const update = () => setView(viewport());
    const visual = globalThis.window?.visualViewport;
    window.addEventListener('resize', update);
    visual?.addEventListener('resize', update);
    visual?.addEventListener('scroll', update);
    return () => {
      window.removeEventListener('resize', update);
      visual?.removeEventListener('resize', update);
      visual?.removeEventListener('scroll', update);
    };
  }, []);

  useEffect(() => {
    try { globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(choice)); } catch { /* Optional display preference. */ }
  }, [choice]);

  const reveal = useCallback(() => {
    setChoice(previous => ({ ...previous, collapsed: false }));
    panelRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    window.addEventListener(LIVE_CALL_REVEAL_EVENT, reveal);
    return () => window.removeEventListener(LIVE_CALL_REVEAL_EVENT, reveal);
  }, [reveal]);

  // If an expanded control had focus, minimization moves focus to the visible
  // restore button instead of leaving the keyboard inside hidden content.
  useLayoutEffect(() => {
    if (!panelVisible || !choice.collapsed) return;
    const focused = globalThis.document?.activeElement;
    if (focused && panelRef.current?.contains(focused)
        && focused.closest('.live-call-expanded-content')) {
      panelRef.current.querySelector('.live-call-window-toggle')?.focus({ preventScroll: true });
    }
  }, [choice.collapsed, panelVisible]);

  const move = (x, y) => {
    const next = geometry(viewport(), { x, y }, choice.collapsed, expandedHeight);
    setChoice(previous => ({ ...previous, position: { x: next.localX, y: next.localY } }));
  };
  const finishDrag = event => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const dragHandle = {
    onPointerDown(event) {
      // The expanded full-screen phone window fills the viewport and stays put;
      // the minimized phone window is draggable. Touch pointers report button 0,
      // so only mouse pointers are filtered on the primary button.
      if ((bounds.mobile && !choice.collapsed) || (event.pointerType === 'mouse' && event.button !== 0)) return;
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
        left: bounds.localX, top: bounds.localY };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    onPointerMove(event) {
      const origin = drag.current;
      if (origin?.pointerId !== event.pointerId) return;
      move(origin.left + event.clientX - origin.x, origin.top + event.clientY - origin.y);
    },
    onPointerUp: finishDrag,
    onPointerCancel: finishDrag,
    onLostPointerCapture() { drag.current = null; },
    onKeyDown(event) {
      if (bounds.mobile || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const step = event.shiftKey ? 48 : 16;
      const current = boundsRef.current;
      move(current.localX + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0),
        current.localY + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0));
    },
  };
  return {
    panelRef, collapsed: choice.collapsed, mobile: bounds.mobile, short: bounds.height < 480,
    reveal,
    minimize: () => setChoice(previous => ({ ...previous, collapsed: true })),
    toggle: () => setChoice(previous => ({ ...previous, collapsed: !previous.collapsed })),
    dragHandle,
    style: { left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height },
  };
}
