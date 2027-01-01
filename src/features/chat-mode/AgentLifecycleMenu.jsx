import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isAgentActive } from '../workbench-runtime/runtimePolicy.js';

const VIEWPORT_MARGIN = 8;

export default function AgentLifecycleMenu({
  agent,
  changing,
  changingText,
  disabled,
  position,
  statusText,
  ui,
  onClose,
  onToggleActive,
  onOpenChat,
  onOpenAvatarManagement,
  onOpenNotepad,
  notepadLabel,
  onOpenSettings,
  onOpenTelegram,
  onEditName,
  groupOptions = [],
  currentGroupId = '',
  groupPending = false,
  groupError = '',
  onMoveGroup,
  groupText,
  onCopyId,
  autoDraftValue = 'inherit',
  autoDraftText = null,
  onAutoDraftChange,
}) {
  const menuRef = useRef(null);
  const [boundedPosition, setBoundedPosition] = useState(position);
  const [copyState, setCopyState] = useState('');
  const [groupOpen, setGroupOpen] = useState(false);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    setBoundedPosition({
      x: Math.max(
        VIEWPORT_MARGIN,
        Math.min(position.x, window.innerWidth - rect.width - VIEWPORT_MARGIN),
      ),
      y: Math.max(
        VIEWPORT_MARGIN,
        Math.min(position.y, window.innerHeight - rect.height - VIEWPORT_MARGIN),
      ),
    });
    if (!groupOpen) menu.querySelector('button:not([disabled])')?.focus();
  }, [position, groupOpen]);

  useEffect(() => {
    const closeOnPointerDown = (event) => {
      if (!menuRef.current?.contains(event.target)) onClose();
    };
    const closeOnKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('pointerdown', closeOnPointerDown, true);
    window.addEventListener('keydown', closeOnKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', closeOnPointerDown, true);
      window.removeEventListener('keydown', closeOnKeyDown, true);
    };
  }, [onClose]);

  useEffect(() => { setCopyState(''); setGroupOpen(false); }, [agent.id]);

  if (typeof document === 'undefined') return null;
  const name = agent.displayName || agent.name || agent.id;
  const active = isAgentActive(agent);
  const action = active ? ui.deactivate : ui.activate;
  const open = (callback) => {
    onClose();
    callback?.(agent);
  };
  const copyId = async () => {
    if (!onCopyId) return;
    try {
      setCopyState((await onCopyId(agent.id)) ? 'copied' : 'failed');
    } catch {
      setCopyState('failed');
    }
  };

  return createPortal(
    <div
      ref={menuRef}
      className="agent-lifecycle-context-menu"
      role="menu"
      aria-label={`${ui.agentMenuMore}: ${name}`}
      style={{ left: boundedPosition.x, top: boundedPosition.y }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {onOpenChat ? <button type="button" role="menuitem" className="agent-context-action"
        onClick={() => open(onOpenChat)}>{ui.agentMenuOpenChat}</button> : null}
      {onOpenNotepad ? <button type="button" role="menuitem" className="agent-context-action"
        onClick={() => open(onOpenNotepad)}>{notepadLabel}</button> : null}
      {onOpenAvatarManagement ? <button type="button" role="menuitem" className="agent-context-action"
        onClick={() => open(onOpenAvatarManagement)}>{ui.agentMenuManageAvatar}</button> : null}
      {onEditName ? <button type="button" role="menuitem" className="agent-context-action"
        onClick={() => open(onEditName)}>{ui.editDisplayName}</button> : null}
      {onOpenTelegram ? <button type="button" role="menuitem" className="agent-context-action"
        onClick={() => open(onOpenTelegram)}>{statusText.telegramSetup}</button> : null}
      {onMoveGroup && groupOptions.length > 1 ? <>
        <button type="button" role="menuitem" className="agent-context-action"
          aria-expanded={groupOpen} disabled={groupPending}
          onClick={() => setGroupOpen(value => !value)}>{groupText.dragAgent}</button>
        {groupOpen ? <div className="agent-context-groups" role="group" aria-label={groupText.groups}>
          {groupOptions.map((group) => <button key={group.id} type="button" role="menuitem"
            className="agent-context-action" disabled={groupPending || group.id === currentGroupId}
            aria-current={group.id === currentGroupId ? 'true' : undefined}
            onClick={() => onMoveGroup(agent, group.id)}>{group.name}</button>)}
        </div> : null}
        {groupError ? <span className="agent-lifecycle-error" role="alert">{groupError}</span> : null}
      </> : null}
      {onAutoDraftChange && autoDraftText ? <>
        <span className="agent-context-menu-divider" role="separator" />
        <div className="agent-context-autodraft" role="group" aria-label={autoDraftText.agentTitle}>
          <span className="agent-context-autodraft-title">{autoDraftText.agentTitle}</span>
          {[['inherit', autoDraftText.overrideInherit], ['on', autoDraftText.overrideOn], ['off', autoDraftText.overrideOff]]
            .map(([value, label]) => (
              <button key={value} type="button" role="menuitemradio"
                aria-checked={autoDraftValue === value}
                className={`agent-context-action agent-context-autodraft-option${autoDraftValue === value ? ' is-active' : ''}`}
                data-testid={`agent-auto-draft-${value}`}
                onClick={() => onAutoDraftChange(agent.id, value)}>{label}</button>
            ))}
        </div>
      </> : null}
      {onOpenSettings ? <button type="button" role="menuitem" className="agent-context-action"
        onClick={() => open(onOpenSettings)}>{ui.agentMenuSettings}</button> : null}
      {onCopyId ? <button type="button" role="menuitem" className="agent-context-action"
        onClick={() => void copyId()}>{copyState === 'copied' ? ui.agentMenuCopied : copyState === 'failed' ? ui.agentMenuCopyFailed : ui.agentMenuCopyId}</button> : null}
      {onToggleActive ? <>
        <span className="agent-context-menu-divider" role="separator" />
        <button
          type="button"
          role="menuitem"
          className={`agent-toggle-btn ${active ? 'deactivate' : 'activate'}`}
          disabled={disabled}
          onClick={() => {
            onClose();
            onToggleActive(agent.id, !active);
          }}
        >
          {changing ? changingText || statusText.lifecycleChanging : action}
        </button>
      </> : null}
    </div>,
    document.body,
  );
}
