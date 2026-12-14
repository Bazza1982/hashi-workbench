import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import ComposerIcon from './ComposerIcon.jsx';
import { attachmentMenuKinds, attachmentTriggerLabel } from './attachmentMenuPolicy.js';
import { CameraIcon, PhoneIcon } from '../live-call/LiveCallUI.jsx';
import { TranslationIcon } from '../translate/TranslationUI.jsx';

function AttachmentIcon({ folder = false }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {folder ? <path d="M3 7V5h6l2 2h10v13H3z" /> : <path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6" />}
    </svg>
  );
}

export default function AttachmentMenu({
  disabled,
  nativePaths,
  onOpen = null,
  onSelect,
  onCommands,
  onCommandPanel = null,
  commandPanelLabel = '',
  onStartRecording = null,
  recordingAvailable = false,
  recordingLabel = '',
  onStartLiveCall = null,
  liveCallAvailable = false,
  liveCallLabel = '',
  onStartTranslation = null,
  translationAvailable = false,
  translationLabel = '',
  onStartVideoCall = null,
  videoCallAvailable = false,
  videoCallLabel = '',
  ui,
  mobileComposer = false,
  simple = false,
  expanded = false,
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const menuId = useId();
  const menuKinds = attachmentMenuKinds(nativePaths);
  const triggerLabel = attachmentTriggerLabel({ nativePaths, mobileComposer, ui });

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (open) onOpen?.();
  }, [open, onOpen]);

  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current.getBoundingClientRect();
    const menu = menuRef.current.getBoundingClientRect();
    const direction = window.getComputedStyle(triggerRef.current).direction;
    const preferredLeft = simple && direction !== 'rtl'
      ? trigger.left
      : trigger.right - menu.width;
    setPosition({
      left: Math.max(8, Math.min(preferredLeft, window.innerWidth - menu.width - 8)),
      top: Math.max(8, trigger.top - menu.height - 8),
    });
  }, [open, simple, ui]);

  useEffect(() => {
    if (open && position) menuRef.current?.querySelector('button:not(:disabled)')?.focus();
  }, [open, position]);

  useEffect(() => {
    if (!open) return undefined;
    const closeOutside = (event) => {
      if (!menuRef.current?.contains(event.target) && !triggerRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape' || event.key === 'Tab') {
        if (event.key === 'Escape') event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (!menuRef.current?.contains(event.target)) return;
      const items = [...menuRef.current.querySelectorAll('[role="menuitem"]:not(:disabled)')];
      const current = items.indexOf(document.activeElement);
      let index;
      if (event.key === 'ArrowDown') index = (current + 1) % items.length;
      if (event.key === 'ArrowUp') index = (current - 1 + items.length) % items.length;
      if (event.key === 'Home') index = 0;
      if (event.key === 'End') index = items.length - 1;
      if (index !== undefined) {
        event.preventDefault();
        items[index]?.focus();
      }
    };
    const close = () => setOpen(false);
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const select = (kind) => {
    setOpen(false);
    triggerRef.current?.focus();
    onSelect(kind);
  };

  const portalRoot = simple
    ? triggerRef.current?.closest('.simple-mode')
    : triggerRef.current?.closest('.app');

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="attach-btn"
        data-ui-variant="quiet"
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setOpen(true);
          }
        }}
        disabled={disabled}
        title={triggerLabel}
        aria-label={triggerLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
      >
        <ComposerIcon name={expanded ? 'clip' : 'attach'} />
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          className={`chat-attachment-menu${simple ? ' simple-attachment-menu' : ''}`}
          role="menu"
          aria-label={ui.attachmentMenuLabel}
          style={{ ...position, visibility: position ? 'visible' : 'hidden' }}
        >
          {menuKinds.includes('upload') ? (
            <button type="button" role="menuitem" data-ui-variant="quiet" onClick={() => select('upload')}>
              <AttachmentIcon />
              <span>{ui.uploadFiles}</span>
            </button>
          ) : (
            <>
              <button type="button" role="menuitem" data-ui-variant="quiet" onClick={() => select('file')}>
                <AttachmentIcon />
                <span>{ui.attachFiles}</span>
              </button>
              <button type="button" role="menuitem" data-ui-variant="quiet" onClick={() => select('folder')}>
                <AttachmentIcon folder />
                <span>{ui.attachFolder}</span>
              </button>
              {menuKinds.includes('snapshot') ? (
                <button type="button" role="menuitem" data-ui-variant="quiet" onClick={() => select('snapshot')}>
                  <AttachmentIcon folder />
                  <span>{ui.attachSnapshot}</span>
                </button>
              ) : null}
            </>
          )}
          {onCommands ? <button type="button" role="menuitem" data-ui-variant="quiet" onClick={() => {
            setOpen(false); triggerRef.current?.focus({ preventScroll: true }); onCommands();
          }}><span aria-hidden="true">/</span><span>{ui.commandMenu}</span></button> : null}
          {onCommandPanel ? <button type="button" role="menuitem" data-ui-variant="quiet"
            onClick={() => {
              flushSync(() => setOpen(false));
              triggerRef.current?.focus({ preventScroll: true });
              onCommandPanel();
            }}><span aria-hidden="true">▤</span><span>{commandPanelLabel}</span></button> : null}
          {onStartRecording ? <button type="button" role="menuitem" data-ui-variant="quiet" disabled={!recordingAvailable} onClick={() => {
            flushSync(() => setOpen(false)); triggerRef.current?.focus({ preventScroll: true }); onStartRecording();
          }}><ComposerIcon name="microphone" /><span>{recordingLabel}</span></button> : null}
          {onStartLiveCall || onStartTranslation || onStartVideoCall ? <div className="chat-attachment-menu-separator" role="separator" /> : null}
          {onStartLiveCall ? <button type="button" role="menuitem" data-ui-variant="quiet" onClick={() => {
            flushSync(() => setOpen(false)); triggerRef.current?.focus({ preventScroll: true }); onStartLiveCall();
          }}><PhoneIcon /><span>{liveCallLabel || ui.startLiveCall || 'Start call'}</span></button> : null}
          {onStartTranslation ? <button type="button" role="menuitem" data-ui-variant="quiet" onClick={() => {
            flushSync(() => setOpen(false)); triggerRef.current?.focus({ preventScroll: true }); onStartTranslation();
          }}><TranslationIcon /><span>{translationLabel}</span></button> : null}
          {onStartVideoCall ? <button type="button" role="menuitem" data-ui-variant="quiet" onClick={() => {
            flushSync(() => setOpen(false)); triggerRef.current?.focus({ preventScroll: true }); onStartVideoCall();
          }}><CameraIcon /><span>{videoCallLabel || 'Start video call'}</span></button> : null}
        </div>,
        portalRoot || document.body,
      )}
    </>
  );
}
