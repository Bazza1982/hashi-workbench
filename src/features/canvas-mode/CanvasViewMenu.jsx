import {
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';

import CanvasIcon from './CanvasIcon.jsx';

function ViewMenuItem({
  checked,
  count,
  disabled,
  icon,
  label,
  onClick,
}) {
  const checkable = typeof checked === 'boolean';
  return (
    <button
      type="button"
      role={checkable ? 'menuitemcheckbox' : 'menuitem'}
      aria-checked={checkable ? checked : undefined}
      className="canvas-file-menu-item canvas-view-menu-item"
      disabled={disabled}
      onClick={onClick}
    >
      <CanvasIcon name={icon} />
      <span className="canvas-file-menu-item-text">
        <span className="canvas-file-menu-item-label">{label}</span>
      </span>
      {Number.isSafeInteger(count) && count > 0 ? (
        <span className="canvas-view-menu-count">{count}</span>
      ) : null}
      {checkable ? <CanvasIcon name={checked ? 'result' : 'empty'} /> : null}
    </button>
  );
}

export default function CanvasViewMenu({
  checksButtonRef,
  checksOpen,
  hygieneCount,
  onFit,
  onOpenAgentAccess,
  onRedo,
  onTidyLayout,
  onToggleChecks,
  onToggleList,
  onToggleProposals,
  onToggleSource,
  proposalCount = 0,
  proposalsOpen = false,
  onUndo,
  redoAvailable,
  showList,
  sourceOpen = false,
  sourceStatus = null,
  text,
  tidyAvailable,
  undoAvailable,
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return undefined;
    const menu = rootRef.current?.querySelector('[role="menu"]');
    const items = () => [...(menu?.querySelectorAll(
      '[role="menuitem"]:not([disabled]), [role="menuitemcheckbox"]:not([disabled])',
    ) || [])];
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
        triggerRef.current?.focus();
        return;
      }
      if (!menu?.contains(event.target) && event.target !== triggerRef.current) return;
      const list = items();
      const current = list.indexOf(globalThis.document.activeElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        focusItem(current < 0 ? 0 : current + 1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        focusItem(current < 0 ? list.length - 1 : current - 1);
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
      globalThis.document.removeEventListener('pointerdown', onPointerDown);
      globalThis.document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const act = (callback) => {
    setOpen(false);
    callback?.();
  };

  return (
    <div className="canvas-file-menu canvas-view-menu" ref={rootRef}>
      <button
        ref={(element) => {
          triggerRef.current = element;
          checksButtonRef.current = element;
        }}
        type="button"
        className="canvas-file-menu-trigger"
        data-ui-variant="quiet"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        title={text.canvasTools}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <CanvasIcon name="view" />
        <span>{text.canvasTools}</span>
        {proposalCount > 0 ? (
          <span
            className="canvas-view-menu-count canvas-proposal-toolbar-count"
            aria-label={text.agentProposals}
          >
            {proposalCount}
          </span>
        ) : null}
        {sourceStatus ? (
          <span
            className="canvas-source-toolbar-badge"
            aria-label={`${text.sourceStatusTitle}: ${text[`sourceState_${sourceStatus}`] || sourceStatus}`}
            title={`${text.sourceStatusTitle}: ${text[`sourceState_${sourceStatus}`] || sourceStatus}`}
          >
            <CanvasIcon name="branch" />
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          className="canvas-file-menu-panel canvas-view-menu-panel"
          id={menuId}
          role="menu"
          aria-label={text.canvasTools}
        >
          <ViewMenuItem
            disabled={!undoAvailable}
            icon="undo"
            label={text.undo}
            onClick={() => act(onUndo)}
          />
          <ViewMenuItem
            disabled={!redoAvailable}
            icon="redo"
            label={text.redo}
            onClick={() => act(onRedo)}
          />
          <div className="canvas-file-menu-separator" role="separator" />
          <ViewMenuItem icon="fit" label={text.fit} onClick={() => act(onFit)} />
          <ViewMenuItem
            disabled={!tidyAvailable}
            icon="tidy"
            label={text.tidyLayout}
            onClick={() => act(onTidyLayout)}
          />
          <div className="canvas-file-menu-separator" role="separator" />
          <ViewMenuItem
            checked={showList}
            icon="list"
            label={text.nodeList}
            onClick={() => act(onToggleList)}
          />
          <ViewMenuItem
            checked={checksOpen}
            count={hygieneCount}
            icon="checks"
            label={text.canvasChecks}
            onClick={() => act(onToggleChecks)}
          />
          <ViewMenuItem
            checked={proposalsOpen}
            count={proposalCount}
            icon="approval"
            label={text.agentProposals}
            onClick={() => act(onToggleProposals)}
          />
          <ViewMenuItem
            icon="lock"
            label={text.grantTitle}
            onClick={() => act(onOpenAgentAccess)}
          />
          {sourceStatus ? (
            <ViewMenuItem
              checked={sourceOpen}
              icon="branch"
              label={`${text.sourceStatusTitle}: ${text[`sourceState_${sourceStatus}`] || sourceStatus}`}
              onClick={() => act(onToggleSource)}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
