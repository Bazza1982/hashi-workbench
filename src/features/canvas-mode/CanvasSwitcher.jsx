import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { listCanvases } from './canvasApi.js';
import CanvasIcon from './CanvasIcon.jsx';
import { formatCanvasListMeta } from './canvasPolicy.js';
import { subscribeWorkbenchEvent } from '../workbench-runtime/workbenchEvents.js';

export default function CanvasSwitcher({
  activeCanvasId,
  busy = false,
  canvasTitle,
  onDuplicateCanvas,
  onNewCanvas,
  onOpenCanvas,
  onRenameCanvas,
  saveState,
  text,
}) {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState([]);
  const [listState, setListState] = useState('idle');
  const rootRef = useRef(null);
  const listRequestRef = useRef(0);
  const buttonRef = useRef(null);
  const menuId = useId();
  const title = canvasTitle || text.newCanvasDefaultTitle || text.title || 'Canvas';

  const refreshList = useCallback(async ({ quiet = false } = {}) => {
    const request = ++listRequestRef.current;
    if (!quiet) setListState('loading');
    try {
      const result = await listCanvases();
      if (request !== listRequestRef.current) return [];
      const canvases = Array.isArray(result.canvases) ? result.canvases : [];
      setEntries(canvases);
      setListState('ready');
      return canvases;
    } catch {
      if (!quiet && request === listRequestRef.current) setListState('error');
      return [];
    }
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    void refreshList();
    const unsubscribe = subscribeWorkbenchEvent(
      ['canvas.created', 'canvas.agent.created', 'canvas.updated', 'canvas.agent.proposal.applied'],
      () => { void refreshList({ quiet: true }); },
      { onOpen: ({ reconnected }) => { if (reconnected) void refreshList({ quiet: true }); } },
    );
    const menu = rootRef.current?.querySelector('[role="menu"]');
    const items = () => [...(menu?.querySelectorAll('[role="menuitem"]:not([disabled])') || [])];
    const focusItem = (index) => {
      const list = items();
      if (!list.length) return;
      list[(index + list.length) % list.length]?.focus();
    };
    globalThis.queueMicrotask(() => focusItem(0));

    const onPointerDown = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        buttonRef.current?.focus();
        return;
      }
      if (!menu?.contains(event.target) && event.target !== buttonRef.current) return;
      const list = items();
      if (!list.length) return;
      const currentIndex = list.indexOf(globalThis.document.activeElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        focusItem(currentIndex < 0 ? 0 : currentIndex + 1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        focusItem(currentIndex < 0 ? list.length - 1 : currentIndex - 1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        focusItem(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        focusItem(list.length - 1);
      }
    };
    globalThis.document.addEventListener('pointerdown', onPointerDown);
    globalThis.document.addEventListener('keydown', onKeyDown);
    return () => {
      unsubscribe();
      listRequestRef.current += 1;
      globalThis.document.removeEventListener('pointerdown', onPointerDown);
      globalThis.document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, refreshList]);

  const closeAnd = (action) => () => {
    setOpen(false);
    action?.();
  };

  return (
    <div className="canvas-switcher" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="canvas-switcher-trigger"
        data-ui-variant="quiet"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        disabled={busy}
        title={text.canvasSwitcherHint}
        aria-label={text.canvasSwitcherAria}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="canvas-switcher-title" dir="auto">{title}</span>
        {saveState === 'saving' ? (
          <span className="canvas-switcher-badge" aria-hidden="true">…</span>
        ) : null}
        <CanvasIcon name="chevronDown" />
      </button>
      {open ? (
        <div
          className="canvas-switcher-panel canvas-file-menu-panel"
          id={menuId}
          role="menu"
          aria-label={text.canvasSwitcherMenu}
        >
          <div className="canvas-file-menu-section" role="group" aria-label={text.canvasSwitcherRecent}>
            <span className="canvas-file-menu-heading">{text.canvasSwitcherRecent}</span>
            {listState === 'loading' ? (
              <p className="canvas-switcher-status" role="status">{text.canvasSwitcherLoading}</p>
            ) : null}
            {listState === 'error' ? (
              <p className="canvas-switcher-status" role="alert">{text.canvasSwitcherLoadFailed}</p>
            ) : null}
            {listState === 'ready' && !entries.length ? (
              <p className="canvas-switcher-status" role="status">{text.canvasSwitcherEmpty}</p>
            ) : null}
            {entries.map((entry) => {
              const isCurrent = entry.id === activeCanvasId;
              return (
                <button
                  key={entry.id}
                  type="button"
                  role="menuitem"
                  className={`canvas-file-menu-item canvas-switcher-item${isCurrent ? ' is-current' : ''}`}
                  aria-current={isCurrent ? 'true' : undefined}
                  disabled={busy || isCurrent}
                  onClick={closeAnd(() => onOpenCanvas?.(entry.id))}
                >
                  <CanvasIcon name="list" />
                  <span className="canvas-file-menu-item-text">
                    <span className="canvas-file-menu-item-label" dir="auto">
                      {entry.title || entry.id}
                      {isCurrent ? ` · ${text.canvasSwitcherCurrent}` : ''}
                    </span>
                    <span className="canvas-file-menu-item-meta">
                      {formatCanvasListMeta(entry, text)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
          <div className="canvas-file-menu-separator" role="separator" />
          <div className="canvas-file-menu-section" role="group" aria-label={text.fileMenuSectionCanvas}>
            <span className="canvas-file-menu-heading">{text.fileMenuSectionCanvas}</span>
            <button
              type="button"
              role="menuitem"
              className="canvas-file-menu-item"
              disabled={busy}
              onClick={closeAnd(onNewCanvas)}
            >
              <CanvasIcon name="newCanvas" />
              <span className="canvas-file-menu-item-text">
                <span className="canvas-file-menu-item-label">{text.newCanvas}</span>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="canvas-file-menu-item"
              disabled={busy}
              onClick={closeAnd(onRenameCanvas)}
            >
              <CanvasIcon name="rename" />
              <span className="canvas-file-menu-item-text">
                <span className="canvas-file-menu-item-label">{text.renameCanvas}</span>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="canvas-file-menu-item"
              disabled={busy}
              onClick={closeAnd(onDuplicateCanvas)}
            >
              <CanvasIcon name="copy" />
              <span className="canvas-file-menu-item-text">
                <span className="canvas-file-menu-item-label">{text.duplicateCanvas}</span>
              </span>
            </button>
          </div>
          <p className="canvas-file-menu-hint">{text.canvasSwitcherFooterHint}</p>
        </div>
      ) : null}
    </div>
  );
}
