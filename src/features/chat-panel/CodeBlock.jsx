import { useEffect, useRef, useState } from 'react';
import { writeResourceClipboard } from './messageClipboardPolicy.js';

/** Shared inert code presentation for Markdown and the safe Telegram parser. */
export function CodeBlock({ code, language = '', ui }) {
  const codeRef = useRef(null);
  const timerRef = useRef(null);
  const attemptRef = useRef(0);
  const [status, setStatus] = useState('idle');
  useEffect(() => {
    setStatus('idle');
    return () => {
      attemptRef.current += 1;
      clearTimeout(timerRef.current);
    };
  }, [code]);

  async function copy() {
    const attempt = ++attemptRef.current;
    clearTimeout(timerRef.current);
    setStatus('idle');
    // A text/plain ClipboardItem keeps a code body whose first line is a drive
    // path out of the native URL flavour, which would paste as %5C/%0A escapes.
    // The shared path also keeps the click's user activation and falls back to
    // native execCommand copy when a plain LAN origin exposes no clipboard API.
    let copied = false;
    try { copied = await writeResourceClipboard(code); } catch { copied = false; }
    if (attemptRef.current !== attempt) return;
    if (copied) {
      setStatus('copied');
      timerRef.current = setTimeout(() => setStatus('idle'), 1600);
      return;
    }
    setStatus('failed');
    const selection = window.getSelection();
    if (codeRef.current && selection) {
      const range = document.createRange();
      range.selectNodeContents(codeRef.current);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }

  return <section className="chat-code-block">
    <div className="chat-code-toolbar" data-copy-exclude="true">
      <span>{language}</span>
      <button type="button" data-ui-variant="quiet" onClick={copy}>
        {status === 'copied' ? ui.chatCodeCopied : ui.chatCodeCopy}
      </button>
    </div>
    <pre className="md-pre chat-code-scroll" tabIndex={0} aria-label={ui.chatCodeLabel}>
      <code ref={codeRef}>{code}</code>
    </pre>
    <span className="chat-code-status" role="status" data-copy-exclude="true">
      {status === 'failed' ? ui.chatCodeCopyFailed : ''}
    </span>
  </section>;
}
