import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  clearControlPlacement, controlPanelOffset, controlPoint, controlPosition,
  defaultControlPlacement, readControlPlacement, snapControlPosition, writeControlPlacement,
} from './remoteDesktopControlPlacement.js';

const EDGE = 8;
const PANEL_GAP = 6;
const PANEL_MAX_WIDTH = 440;
const PANEL_SHORT_MAX_WIDTH = 400;
const PANEL_MIN_WIDTH = 180;
const MOVE_STEP = 8;
const MOVE_STEP_LARGE = 32;
const HOVER_OPEN_DELAY = 200;
const AUTO_HIDE_DELAY = 3000;

const boxEqual = (a, b) => a.width === b.width && a.height === b.height;
const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

function browserStorage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

export function useRemoteDesktopFullscreen(client, onExit) {
  const root = useRef(null), wasNative = useRef(false), suppressEscapeUp = useRef(false);
  const resetRef = useRef(onExit); resetRef.current = onExit;
  const [native, setNative] = useState(false), [page, setPage] = useState(false);
  const [error, setError] = useState(false), [viewport, setViewport] = useState(null);
  const reset = () => { client.input({ kind: 'reset' }); resetRef.current?.(); };
  const exit = async () => {
    if (page) { setPage(false); reset(); }
    else if (document.fullscreenElement === root.current) {
      try { await document.exitFullscreen(); } catch { setError(true); }
    }
  };
  const toggle = async () => {
    setError(false);
    if (page || document.fullscreenElement === root.current) return exit();
    if (document.fullscreenEnabled && typeof root.current?.requestFullscreen === 'function') {
      try { await root.current.requestFullscreen(); return; } catch { /* Use the page viewport below. */ }
    }
    reset();
    setPage(true);
  };
  useEffect(() => {
    const changed = () => {
      const active = Boolean(root.current && document.fullscreenElement === root.current);
      if (wasNative.current && !active) { suppressEscapeUp.current=true; reset(); }
      wasNative.current = active; setNative(active); setError(false);
    };
    document.addEventListener('fullscreenchange', changed);
    return () => {
      document.removeEventListener('fullscreenchange', changed);
      if (root.current && document.fullscreenElement === root.current) void document.exitFullscreen().catch(() => {});
    };
  }, [client]);
  useEffect(() => {
    const escape = event => {
      if (event.key !== 'Escape' || event.shiftKey) return;
      if (event.target.closest?.('.vd-display-picker[open]')) return;
      if (event.type === 'keyup' && suppressEscapeUp.current) suppressEscapeUp.current = false;
      else if (!page && !wasNative.current && !(root.current && document.fullscreenElement === root.current)) {
        if (event.type === 'keydown') suppressEscapeUp.current=false;
        return;
      }
      else if (event.type === 'keydown') { suppressEscapeUp.current = true; void exit(); }
      event.preventDefault(); event.stopPropagation();
    };
    document.addEventListener('keydown', escape, true);
    document.addEventListener('keyup', escape, true);
    return () => {
      document.removeEventListener('keydown', escape, true);
      document.removeEventListener('keyup', escape, true);
    };
  }, [client, page]);
  useEffect(() => {
    if (!page) { setViewport(null); return; }
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const resize = () => {
      const visual = window.visualViewport;
      setViewport({ width:visual?.width || window.innerWidth, height:visual?.height || window.innerHeight,
        left:visual?.offsetLeft || 0, top:visual?.offsetTop || 0 });
    };
    resize();
    root.current?.querySelector('.vd-surface')?.focus({ preventScroll:true });
    window.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('scroll', resize);
    return () => {
      document.body.style.overflow = overflow;
      window.removeEventListener('resize', resize);
      window.visualViewport?.removeEventListener('resize', resize);
      window.visualViewport?.removeEventListener('scroll', resize);
    };
  }, [page]);
  return { root, fullscreen:page || native, page, error, viewport, toggle };
}

export function RemoteDesktopFullscreenPortal({ active, mobile, viewport, children }) {
  if (!active) return children;
  return createPortal(<div className={`vd-mode vd-page-fullscreen-shell${mobile ? ' is-mobile' : ''}`}
    style={viewport || undefined}>{children}</div>, document.body);
}

/**
 * Floating desktop controls. Collapsed it is a small status pill; expanded it is
 * a compact card that the user can drag anywhere, dock to an edge, pin open or
 * reset. Position is remembered per connection, physical host and session.
 */
export function RemoteDesktopFullscreenControls({
  text, primary, secondary, notices, help, quick, touch, input,
  keepOpen, attention, menuOpen, initialOpen = false, placementKey = '', storage,
  fullscreen, dragActive = false, tone = 'idle', onExit, onCollapse, onInteract,
}) {
  const panelId = useId();
  const dock = useRef(null), panel = useRef(null), pill = useRef(null);
  const hoverTimer = useRef(null);
  const hideTimer = useRef(null), resetTimer = useRef(null);
  const drag = useRef(null), suppressClick = useRef(false);
  const collapseRef = useRef(onCollapse); collapseRef.current = onCollapse;
  const interactRef = useRef(onInteract); interactRef.current = onInteract;
  const dragRef = useRef(dragActive); dragRef.current = dragActive;
  const placementRef = useRef(null);
  const [open, setOpen] = useState(Boolean(initialOpen));
  const [pinned, setPinned] = useState(false);
  const [more, setMore] = useState(false);
  const [hovering, setHovering] = useState(false);
  const [focusKept, setFocusKept] = useState(false);
  const [placement, setPlacement] = useState(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [pillBox, setPillBox] = useState({ width: 0, height: 0 });
  const [panelBox, setPanelBox] = useState({ width: 0, height: 0 });
  const [resetNotice, setResetNotice] = useState(false);
  const store = storage !== undefined ? storage : browserStorage();
  const touchOnly = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(hover: none)').matches;

  if (placement) placementRef.current = placement;

  useLayoutEffect(() => {
    setPlacement(readControlPlacement(store, placementKey) || defaultControlPlacement());
  }, [store, placementKey]);

  useLayoutEffect(() => {
    const node = dock.current?.parentElement;
    if (!node) return undefined;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      setViewport(previous => previous.width === rect.width && previous.height === rect.height
        ? previous : { width: rect.width, height: rect.height });
    };
    measure();
    if (typeof ResizeObserver !== 'function') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const node = pill.current;
    if (!node) return undefined;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      setPillBox(previous => boxEqual(previous, rect) ? previous : { width: rect.width, height: rect.height });
    };
    measure();
    if (typeof ResizeObserver !== 'function') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setPanelBox({ width: 0, height: 0 });
      return undefined;
    }
    const node = panel.current;
    if (!node) return undefined;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      setPanelBox(previous => boxEqual(previous, rect) ? previous : { width: rect.width, height: rect.height });
    };
    measure();
    if (typeof ResizeObserver !== 'function') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, more, Boolean(input)]);

  useEffect(() => () => {
    clearTimeout(hoverTimer.current);
    clearTimeout(hideTimer.current);
    clearTimeout(resetTimer.current);
  }, []);

  useEffect(() => {
    if (keepOpen || attention) {
      setOpen(true);
      setFocusKept(false);
    }
  }, [keepOpen, attention]);

  useEffect(() => {
    if (!open || touchOnly || pinned || keepOpen || attention || hovering || focusKept) {
      clearTimeout(hideTimer.current);
      return undefined;
    }
    hideTimer.current = setTimeout(() => { setOpen(false); setMore(false); }, AUTO_HIDE_DELAY);
    return () => clearTimeout(hideTimer.current);
  }, [open, touchOnly, pinned, keepOpen, attention, hovering, focusKept]);

  useEffect(() => {
    if (!open) return undefined;
    const down = event => {
      if (dock.current?.contains(event.target)) return;
      if (event.target?.closest?.('dialog[open]')) return;
      if (pinned) return;
      setOpen(false);
      setMore(false);
      collapseRef.current?.();
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [open, pinned]);

  const collapse = () => {
    setOpen(false); setPinned(false); setMore(false); setFocusKept(false);
    collapseRef.current?.();
  };

  const point = placement || defaultControlPlacement();
  const position = viewport.width > 0 && pillBox.width > 0
    ? controlPosition(point, viewport, pillBox.width, pillBox.height) : null;
  // A short phone screen does not need the desktop width: the dock only holds
  // compact rows there, and 440px covered more than half of an 844px screen.
  // The touch node is what tells a phone apart from a desktop window that the
  // user merely made short - the latter keeps the desk-sized panel.
  const shortScreen = Boolean(touch) && (viewport.height || 0) > 0 && viewport.height <= 520;
  const widthCap = shortScreen ? PANEL_SHORT_MAX_WIDTH : PANEL_MAX_WIDTH;
  const panelWidth = Math.max(PANEL_MIN_WIDTH, Math.min(widthCap,
    (viewport.width || widthCap + EDGE * 2) - EDGE * 2));
  const panelMaxHeight = Math.max(160, (viewport.height || 640) - EDGE * 2);
  const offset = open && position && panelBox.width > 0
    ? controlPanelOffset({ ...position, ...pillBox }, panelBox, viewport, EDGE, PANEL_GAP) : null;
  const panelStyle = {
    width: panelWidth,
    maxHeight: panelMaxHeight,
    left: offset ? offset.left : 0,
    top: offset ? offset.top : 0,
    visibility: offset ? 'visible' : 'hidden',
    overflow: menuOpen ? 'visible' : 'auto',
  };

  const beginDrag = event => {
    if (event.button !== undefined && event.button !== 0) return;
    if (!position) return;
    clearTimeout(hideTimer.current);
    clearTimeout(hoverTimer.current);
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* capture is optional */ }
    drag.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      left: position.left, top: position.top, moved: false,
    };
  };

  const moveDrag = event => {
    const state = drag.current;
    if (!state || state.id !== event.pointerId) return;
    const dx = event.clientX - state.x;
    const dy = event.clientY - state.y;
    if (!state.moved && Math.hypot(dx, dy) < 4) return;
    state.moved = true;
    suppressClick.current = true;
    setPlacement(controlPoint(state.left + dx, state.top + dy, pillBox.width, pillBox.height, viewport));
    if (event.cancelable) event.preventDefault();
  };

  const finishDrag = event => {
    const state = drag.current;
    if (!state || state.id !== event.pointerId) return;
    drag.current = null;
    try { event.currentTarget.releasePointerCapture?.(event.pointerId); } catch { /* capture is optional */ }
    if (!state.moved) return;
    setTimeout(() => { suppressClick.current = false; }, 0);
    const snapped = snapControlPosition(state.left + (event.clientX - state.x),
      state.top + (event.clientY - state.y), viewport, pillBox.width, pillBox.height, EDGE);
    const next = controlPoint(snapped.left, snapped.top, pillBox.width, pillBox.height, viewport);
    setPlacement(next);
    writeControlPlacement(store, placementKey, next);
  };

  const cancelDrag = event => {
    const state = drag.current;
    if (!state || state.id !== event.pointerId) return;
    drag.current = null;
    suppressClick.current = true;
    setTimeout(() => { suppressClick.current = false; }, 0);
    if (placementRef.current) writeControlPlacement(store, placementKey, placementRef.current);
  };

  const toggleOpen = () => {
    if (suppressClick.current) { suppressClick.current = false; return; }
    if (open) collapse();
    else { setOpen(true); setPinned(false); }
  };

  const nudge = event => {
    const step = event.shiftKey ? MOVE_STEP_LARGE : MOVE_STEP;
    let dx = 0, dy = 0;
    if (event.key === 'ArrowLeft') dx = -step;
    else if (event.key === 'ArrowRight') dx = step;
    else if (event.key === 'ArrowUp') dy = -step;
    else if (event.key === 'ArrowDown') dy = step;
    else return;
    event.preventDefault();
    event.stopPropagation();
    if (!position) return;
    const left = clamp(position.left + dx, EDGE, viewport.width - pillBox.width - EDGE);
    const top = clamp(position.top + dy, EDGE, viewport.height - pillBox.height - EDGE);
    const next = controlPoint(left, top, pillBox.width, pillBox.height, viewport);
    setPlacement(next);
    writeControlPlacement(store, placementKey, next);
  };

  const resetPlacement = () => {
    clearControlPlacement(store, placementKey);
    setPlacement(defaultControlPlacement());
    setResetNotice(true);
    clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setResetNotice(false), 2400);
  };

  const needsFocus = element => Boolean(element && dock.current?.contains(element)
    && (element.matches?.(':focus-visible') || ['SELECT', 'INPUT', 'TEXTAREA', 'SUMMARY'].includes(element.tagName)
      || element.closest?.('.vd-display-picker[open]')));

  return <div ref={dock} className="vd-dock"
    style={{ left: position ? position.left : 0, top: position ? position.top : 0,
      visibility: position ? 'visible' : 'hidden' }}
    onPointerEnter={event => {
      if (event.pointerType !== 'mouse') return;
      clearTimeout(hoverTimer.current);
      clearTimeout(hideTimer.current);
      setHovering(true);
      if (!open) hoverTimer.current = setTimeout(() => setOpen(true), HOVER_OPEN_DELAY);
    }}
    onPointerLeave={event => {
      if (event.pointerType !== 'mouse') return;
      clearTimeout(hoverTimer.current);
      setHovering(false);
    }}
    onPointerDownCapture={() => {
      clearTimeout(hoverTimer.current);
      clearTimeout(hideTimer.current);
      // A held remote drag owns the input until its own drop control ends it.
      if (dragRef.current) return;
      interactRef.current?.();
    }}
    onFocusCapture={event => {
      const retain = needsFocus(event.target);
      if (retain && !event.target.classList.contains('vd-dock-toggle')) setOpen(true);
      setFocusKept(retain);
    }}
    onBlurCapture={event => setFocusKept(needsFocus(event.relatedTarget))}
    onKeyDown={event => event.stopPropagation()}
    onKeyUp={event => event.stopPropagation()}>
    <div ref={pill} className="vd-dock-pill">
      <button type="button" className="vd-dock-toggle vd-fullscreen-handle"
        aria-expanded={open} aria-controls={open ? panelId : undefined}
        aria-label={open ? text.hideControls : text.showControls}
        title={open ? text.hideControls : text.showControls}
        onPointerDown={beginDrag} onPointerMove={moveDrag} onPointerUp={finishDrag} onPointerCancel={cancelDrag}
        onClick={toggleOpen}>
        <span className="vd-dock-grip" aria-hidden="true" />
        <svg className="vd-dock-sliders" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2 4h12M2 8h12M2 12h12" />
          <circle cx="6" cy="4" r="1.6" /><circle cx="10" cy="8" r="1.6" /><circle cx="5" cy="12" r="1.6" />
        </svg>
        <span className={`vd-dock-dot is-${tone}`} aria-hidden="true" />
        <svg className={`vd-dock-chevron${open ? ' is-open' : ''}`} viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2 8l4-4 4 4" />
        </svg>
      </button>
      {fullscreen ? <button type="button" className="vd-dock-view" aria-label={text.exitFullscreen}
        title={text.exitFullscreen} onClick={onExit}>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M6 2H2v4M10 14h4v-4M14 6V2h-4M2 10v4h4" />
        </svg>
      </button> : null}
    </div>
    {open ? <section ref={panel} id={panelId} className="vd-dock-panel" aria-label={text.controls}
      data-pinned={pinned ? 'true' : 'false'} style={panelStyle}>
      <div className="vd-dock-primary">
        <button type="button" className="vd-dock-move" aria-label={text.moveControls}
          title={text.moveHint} onPointerDown={beginDrag} onPointerMove={moveDrag}
          onPointerUp={finishDrag} onPointerCancel={cancelDrag} onKeyDown={nudge}>
          <span className="vd-dock-grip" aria-hidden="true" />
        </button>
        {primary}
        <span className="vd-dock-tools">
          <button type="button" className="vd-dock-icon-btn" aria-expanded={more}
            aria-label={more ? text.lessControls : text.moreControls}
            title={more ? text.lessControls : text.moreControls}
            onClick={() => setMore(value => !value)}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4h10M3 8h10M3 12h10" /></svg>
          </button>
          <button type="button" className="vd-dock-icon-btn" aria-pressed={pinned}
            aria-label={pinned ? text.unpinControls : text.pinControls}
            title={pinned ? text.unpinControls : text.pinControls}
            onClick={() => setPinned(value => !value)}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M6 2h4l-.7 3.2 2.2 2.2v1.1H4.5V7.4l2.2-2.2L6 2zM8 8.5V14" />
            </svg>
          </button>
          <button type="button" className="vd-dock-icon-btn" aria-label={text.resetControls}
            title={text.resetControls} onClick={resetPlacement}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 7a5 5 0 1 1 1.6 4.4M3 3v4h4" />
            </svg>
          </button>
        </span>
      </div>
      {quick}
      {touch}
      {more ? <div className="vd-dock-extra">
        <div className="vd-toolbar" role="toolbar" aria-label={text.controls}>{secondary}</div>
        {help}
        <p className="vd-hint">{text.moveHint}</p>
      </div> : null}
      {notices ? <div className="vd-notices">{notices}</div> : null}
      {input}
      {resetNotice ? <p className="vd-dock-note" role="status">{text.controlsReset}</p> : null}
    </section> : null}
  </div>;
}

/** @deprecated Use the Remote Desktop names. */
export const useDesktopFullscreen = useRemoteDesktopFullscreen;
export const DesktopFullscreenPortal = RemoteDesktopFullscreenPortal;
export const DesktopFullscreenControls = RemoteDesktopFullscreenControls;
