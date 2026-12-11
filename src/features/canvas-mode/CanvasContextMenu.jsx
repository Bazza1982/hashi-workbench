import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import CanvasIcon from './CanvasIcon.jsx';

const VIEWPORT_MARGIN = 8;

export default function CanvasContextMenu({
  agentOptions = [],
  canSend = false,
  currentParentId = null,
  defaultTitle = '',
  groupCollapsed = false,
  groupOptions = [],
  isBluebox = false,
  isGroup = false,
  menu,
  onClose,
  onDelete,
  onDissolveGroup,
  onCopyBlueboxReference,
  onDuplicate,
  onMoveToGroup,
  onPackageBluebox,
  onRename,
  onRemoveFromGroup,
  onSend,
  onSaveBlueboxVersion,
  onToggleGroup,
  text,
}) {
  const menuRef = useRef(null);
  const [title, setTitle] = useState(defaultTitle);
  const [targetAgentNodeId, setTargetAgentNodeId] = useState(agentOptions[0]?.id || '');
  const [targetGroupId, setTargetGroupId] = useState(groupOptions[0]?.id || '');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [busyAction, setBusyAction] = useState('');
  const [failed, setFailed] = useState(false);
  const [position, setPosition] = useState({ left: menu.x, top: menu.y });

  useEffect(() => {
    const closeForPointer = (event) => {
      if (!menuRef.current?.contains(event.target)) onClose();
    };
    const closeForKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('pointerdown', closeForPointer, true);
    document.addEventListener('keydown', closeForKey);
    return () => {
      document.removeEventListener('pointerdown', closeForPointer, true);
      document.removeEventListener('keydown', closeForKey);
    };
  }, [onClose]);

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!element) return;
    const bounds = element.getBoundingClientRect();
    setPosition({
      left: Math.max(
        VIEWPORT_MARGIN,
        Math.min(menu.x, window.innerWidth - bounds.width - VIEWPORT_MARGIN),
      ),
      top: Math.max(
        VIEWPORT_MARGIN,
        Math.min(menu.y, window.innerHeight - bounds.height - VIEWPORT_MARGIN),
      ),
    });
    element.querySelector('input')?.focus();
  }, [menu.x, menu.y]);

  const run = async (name, action) => {
    if (busyAction) return;
    setBusyAction(name);
    setFailed(false);
    try {
      await action();
      onClose();
    } catch {
      setFailed(true);
      setBusyAction('');
    }
  };

  const root = document.querySelector('.app') || document.body;
  return createPortal(
    <section
      ref={menuRef}
      className="canvas-context-menu"
      role="dialog"
      aria-label={text.contextActions}
      style={position}
      onContextMenu={(event) => event.preventDefault()}
    >
      <header>
        <strong dir="auto">{menu.label || text.contextActions}</strong>
        <button type="button" data-ui-variant="quiet" onClick={onClose} aria-label={text.close}>
          <CanvasIcon name="close" />
        </button>
      </header>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void run('rename', () => onRename(title.trim() || defaultTitle));
        }}
      >
        <label>
          <span>{text.rename}</span>
          <input
            value={title}
            maxLength={240}
            disabled={Boolean(busyAction)}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <button type="submit" disabled={Boolean(busyAction) || !title.trim()}>
          <CanvasIcon name="rename" />
          {text.rename}
        </button>
      </form>
      <button
        type="button"
        disabled={Boolean(busyAction)}
        onClick={() => void run('duplicate', onDuplicate)}
      >
        <CanvasIcon name="copy" />
        {text.duplicate}
      </button>
      {!isGroup ? (
        <div className="canvas-context-group">
          <label>
            <span>{text.groupDestination}</span>
            <select
              value={targetGroupId}
              disabled={Boolean(busyAction) || !groupOptions.length}
              onChange={(event) => setTargetGroupId(event.target.value)}
            >
              {!groupOptions.length ? <option value="">{text.noGroupTargets}</option> : null}
              {groupOptions.map((option) => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={Boolean(busyAction) || !targetGroupId}
            onClick={() => void run('move-to-group', () => onMoveToGroup(targetGroupId))}
          >
            <CanvasIcon name="group" />
            {text.moveToGroup}
          </button>
          {currentParentId ? (
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => void run('remove-from-group', onRemoveFromGroup)}
            >
              <CanvasIcon name="close" />
              {text.removeFromGroup}
            </button>
          ) : null}
        </div>
      ) : (
        <div className="canvas-context-group">
          {isBluebox ? (
            <>
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => void run('save-bluebox', onSaveBlueboxVersion)}
              >
                <CanvasIcon name="branch" />
                {text.blueboxSaveVersion}
              </button>
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => void run('copy-bluebox', onCopyBlueboxReference)}
              >
                <CanvasIcon name="copy" />
                {text.blueboxCopyReference}
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => void run('package-bluebox', onPackageBluebox)}
            >
              <CanvasIcon name="group" />
              {text.blueboxTurnInto}
            </button>
          )}
          <button
            type="button"
            disabled={Boolean(busyAction)}
            onClick={() => void run('toggle-group', onToggleGroup)}
          >
            <CanvasIcon name="group" />
            {groupCollapsed ? text.expandGroup : text.collapseGroup}
          </button>
          <button
            type="button"
            disabled={Boolean(busyAction)}
            onClick={() => void run('dissolve-group', onDissolveGroup)}
          >
            <CanvasIcon name="branch" />
            {text.dissolveGroup}
          </button>
        </div>
      )}
      {canSend ? (
        <div className="canvas-context-send">
          <label>
            <span>{text.sendToAgent}</span>
            <select
              value={targetAgentNodeId}
              disabled={Boolean(busyAction) || !agentOptions.length}
              onChange={(event) => setTargetAgentNodeId(event.target.value)}
            >
              {!agentOptions.length ? <option value="">{text.noAgentTargets}</option> : null}
              {agentOptions.map((option) => (
                <option key={option.id} value={option.id} disabled={!option.online}>
                  {option.label} — {option.online ? text.online : text.offline}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={Boolean(busyAction) || !targetAgentNodeId}
            onClick={() => void run('send', () => onSend(targetAgentNodeId))}
          >
            <CanvasIcon name="send" />
            {text.sendToAgent}
          </button>
        </div>
      ) : null}
      {!isGroup ? (
        <button
          type="button"
          data-ui-state={confirmingDelete ? 'danger' : undefined}
          disabled={Boolean(busyAction)}
          onClick={() => {
            if (!confirmingDelete) {
              setConfirmingDelete(true);
              return;
            }
            void run('delete', onDelete);
          }}
        >
          <CanvasIcon name="trash" />
          {confirmingDelete ? text.confirmDelete : text.delete}
        </button>
      ) : null}
      {failed ? <p role="alert">{text.actionFailed}</p> : null}
    </section>,
    root,
  );
}
