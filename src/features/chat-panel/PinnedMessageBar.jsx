import { useEffect, useRef, useState } from 'react';

import { emitDebugUiEvent } from '../../uiObservability.js';

function formatPinnedTime(value) {
  if (!value) return '';
  try {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return '';
  }
}

function exceptionType(error) {
  const candidate = String(error?.constructor?.name || 'Error');
  return /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(candidate) ? candidate : 'Error';
}

export default function PinnedMessageBar({ message, onClear, ui }) {
  const [copyState, setCopyState] = useState('idle');
  const copyTimerRef = useRef(null);

  useEffect(() => {
    setCopyState('idle');
    if (copyTimerRef.current !== null) globalThis.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = null;
  }, [message.messageKey, message.sourceAgentId]);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) globalThis.clearTimeout(copyTimerRef.current);
  }, []);

  const copyMessage = async () => {
    try {
      await globalThis.navigator.clipboard.writeText(message.content);
      setCopyState('copied');
      emitDebugUiEvent('chat.pinned_message_copied', {
        source_agent_id: message.sourceAgentId,
        outcome: 'success',
      });
      if (copyTimerRef.current !== null) globalThis.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = globalThis.setTimeout(() => setCopyState('idle'), 1_500);
    } catch (error) {
      setCopyState('failed');
      emitDebugUiEvent('chat.pinned_message_copy_failed', {
        source_agent_id: message.sourceAgentId,
        outcome: 'failed',
        exception_type: exceptionType(error),
      });
    }
  };

  const copyLabel = copyState === 'copied'
    ? ui.pinnedMessageCopied
    : copyState === 'failed'
      ? ui.pinnedMessageCopyFailed
      : ui.pinnedMessageCopy;
  const pinnedTime = formatPinnedTime(message.timestamp);

  return (
    <section
      className="chat-pinned-message-bar"
      aria-label={ui.pinnedMessage}
      aria-live="polite"
    >
      <div className="chat-pinned-message-body">
        <div className="chat-pinned-message-meta">
          <strong>{ui.pinnedMessage}</strong>
          <span>{message.sourceAgentName}{pinnedTime ? ` · ${pinnedTime}` : ''}</span>
        </div>
        <p dir="auto">{message.content}</p>
      </div>
      <div className="chat-pinned-message-actions">
        <button
          type="button"
          data-ui-variant="quiet"
          className={`chat-pinned-message-copy is-${copyState}`}
          onClick={() => void copyMessage()}
        >
          {copyLabel}
        </button>
        <button
          type="button"
          data-ui-variant="quiet"
          className="chat-pinned-message-clear"
          onClick={onClear}
        >
          {ui.unpinMessage}
        </button>
      </div>
    </section>
  );
}
