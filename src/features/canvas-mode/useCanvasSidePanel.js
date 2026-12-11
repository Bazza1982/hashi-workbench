import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

export const CANVAS_SIDE_PANEL_MIN_WIDTH = 272;
export const CANVAS_SIDE_PANEL_DEFAULT_WIDTH = 320;
export const CANVAS_SIDE_PANEL_MAX_WIDTH = 480;
export const CANVAS_SIDE_PANEL_STORAGE_KEY = 'workbench-canvas-side-panel-width';

export function clampCanvasSidePanelWidth(value) {
  if (value === null || value === undefined || String(value).trim() === '') {
    return CANVAS_SIDE_PANEL_DEFAULT_WIDTH;
  }
  const width = Number(value);
  if (!Number.isFinite(width)) return CANVAS_SIDE_PANEL_DEFAULT_WIDTH;
  return Math.min(
    CANVAS_SIDE_PANEL_MAX_WIDTH,
    Math.max(CANVAS_SIDE_PANEL_MIN_WIDTH, Math.round(width)),
  );
}

export function readCanvasSidePanelWidth(storage = globalThis.localStorage) {
  try {
    return clampCanvasSidePanelWidth(storage?.getItem(CANVAS_SIDE_PANEL_STORAGE_KEY));
  } catch {
    return CANVAS_SIDE_PANEL_DEFAULT_WIDTH;
  }
}

export function writeCanvasSidePanelWidth(width, storage = globalThis.localStorage) {
  const next = clampCanvasSidePanelWidth(width);
  try {
    storage?.setItem(CANVAS_SIDE_PANEL_STORAGE_KEY, String(next));
  } catch {
    // A blocked storage backend must not make the Canvas unusable.
  }
  return next;
}

function elementIsRtl(element) {
  try {
    return globalThis.getComputedStyle?.(element)?.direction === 'rtl';
  } catch {
    return false;
  }
}

export default function useCanvasSidePanel() {
  const [width, setWidth] = useState(() => readCanvasSidePanelWidth());
  const dragRef = useRef(null);

  useEffect(() => {
    writeCanvasSidePanelWidth(width);
  }, [width]);

  const onResizePointerDown = useCallback((event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const rtl = elementIsRtl(event.currentTarget);
    dragRef.current = {
      pointerId: event.pointerId,
      startWidth: width,
      startX: event.clientX,
      rtl,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }, [width]);

  const onResizePointerMove = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const physicalDelta = drag.startX - event.clientX;
    setWidth(clampCanvasSidePanelWidth(
      drag.startWidth + (drag.rtl ? -physicalDelta : physicalDelta),
    ));
  }, []);

  const finishResize = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }, []);

  const onResizeKeyDown = useCallback((event) => {
    const rtl = elementIsRtl(event.currentTarget);
    let next = null;
    if (event.key === 'Home') {
      next = CANVAS_SIDE_PANEL_MIN_WIDTH;
    } else if (event.key === 'End') {
      next = CANVAS_SIDE_PANEL_MAX_WIDTH;
    } else if (event.key === 'ArrowLeft') {
      next = width + (rtl ? -16 : 16);
    } else if (event.key === 'ArrowRight') {
      next = width + (rtl ? 16 : -16);
    }
    if (next === null) return;
    event.preventDefault();
    setWidth(clampCanvasSidePanelWidth(next));
  }, [width]);

  return {
    max: CANVAS_SIDE_PANEL_MAX_WIDTH,
    min: CANVAS_SIDE_PANEL_MIN_WIDTH,
    onResizeKeyDown,
    onResizePointerCancel: finishResize,
    onResizePointerDown,
    onResizePointerMove,
    onResizePointerUp: finishResize,
    width,
  };
}
