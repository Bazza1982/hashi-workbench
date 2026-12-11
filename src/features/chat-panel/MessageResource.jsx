import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { MOBILE_MEDIA_QUERY } from '../mobile-workbench/mobileLayoutPolicy.js';
import { writeResourceClipboard } from './messageClipboardPolicy.js';

const CompactResources = createContext(false);
export function MessageResourceScope({ children }) {
  const [compact, setCompact] = useState(() => Boolean(globalThis.window?.matchMedia?.(MOBILE_MEDIA_QUERY).matches));
  useEffect(() => {
    const media = window.matchMedia?.(MOBILE_MEDIA_QUERY);
    if (!media) return undefined;
    const update = () => setCompact(media.matches);
    update();
    if (media.addEventListener) {
      media.addEventListener('change', update);
      return () => media.removeEventListener('change', update);
    }
    media.addListener?.(update);
    return () => media.removeListener?.(update);
  }, []);
  return <CompactResources.Provider value={compact}>{children}</CompactResources.Provider>;
}

export function ResourceCopy({ target, children, ui, desktop }) {
  const compact = useContext(CompactResources);
  const [result, setResult] = useState(null);
  const attempt = useRef(0);
  useEffect(() => {
    attempt.current += 1; setResult(null);
    return () => { attempt.current += 1; };
  }, [target]);
  if (!compact) return desktop;
  const copy = async event => {
    event.preventDefault(); event.stopPropagation();
    const current = ++attempt.current;
    setResult(null);
    const copied = await writeResourceClipboard(target);
    if (current === attempt.current) setResult(copied);
  };
  return <span className="msg-resource-action">
    <button type="button" className="msg-resource-copy" data-resource-copy
      title={ui.chatCodeCopy} aria-label={ui.chatCodeCopy}
      onPointerDown={event=>event.stopPropagation()} onClick={copy}>
      {children}<span className="msg-resource-copy-icon" aria-hidden="true" data-copy-exclude>⧉</span>
    </button>
    {result !== null ? <span className={result ? 'msg-resource-copied' : 'msg-resource-error'} role="status">
      {result ? ui.messageCopied : ui.messageCopyFailed}
    </span> : null}
  </span>;
}
