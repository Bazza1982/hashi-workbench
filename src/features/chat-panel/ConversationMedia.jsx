import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { attachmentSourceUrl } from './attachmentViewerPolicy.js';
import { conversationMediaKey, createConversationMediaCache } from './conversationMediaCache.js';

const MediaContext = createContext(null);
const ScopeContext = createContext({});

export function ConversationMediaProvider({ namespace, persistent = false, offline = false, onStorageError, children }) {
  const storageErrorRef = useRef(onStorageError);
  storageErrorRef.current = onStorageError;
  const resource = useMemo(() => ({
    cache: createConversationMediaCache({
      persistent, onStorageError: (...args) => storageErrorRef.current?.(...args),
    }),
    owners: 0,
  }), [namespace]);
  const cache = resource.cache;
  useLayoutEffect(() => { cache.setPersistent(persistent); }, [cache, persistent]);
  useEffect(() => {
    resource.owners += 1;
    return () => {
      resource.owners -= 1;
      // React StrictMode replays effects on the same instance. Dispose only
      // after that replay, while still cancelling a genuinely departed scope.
      queueMicrotask(() => { if (!resource.owners) cache.dispose(); });
    };
  }, [cache, resource]);
  const value = useMemo(() => ({ cache, namespace, offline, persistent }), [cache, namespace, offline, persistent]);
  return <MediaContext.Provider value={value}>{children}</MediaContext.Provider>;
}

export function ConversationMediaScope({ agentId, sessionId, contextGeneration, visible = true, children }) {
  const value = useMemo(() => ({ agentId, sessionId, contextGeneration, visible }),
    [agentId, sessionId, contextGeneration, visible]);
  return <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>;
}

export function useConversationImage(agentId, attachment, enabled = true) {
  const media = useContext(MediaContext);
  const scope = useContext(ScopeContext);
  const source = attachmentSourceUrl(agentId, attachment);
  const installationFile = Boolean(attachment?.file_share_id && source);
  const key = conversationMediaKey(media?.namespace, agentId, scope.sessionId, scope.contextGeneration,
    source, attachment?.sha256 || attachment?.digest || '');
  const [loaded, setLoaded] = useState(null);
  useEffect(() => {
    if (installationFile || !media || !key || !enabled || scope.visible === false || source.startsWith('data:')) return undefined;
    let cancelled = false;
    let lease;
    void media.cache.acquire(key, source, { offline: media.offline }).then(result => {
      if (cancelled) { result?.release(); return; }
      lease = result;
      setLoaded({ cache: media.cache, key, src: result?.src || '' });
    }).catch(() => {
      if (!cancelled) setLoaded({ cache: media.cache, key, src: '' });
    });
    return () => { cancelled = true; lease?.release(); };
  }, [media?.cache, media?.offline, media?.persistent, key, scope.visible, source, enabled, installationFile]);
  // File Share belongs to this installation, outside any selected Agent/Session cache.
  if (installationFile || !media || source.startsWith('data:')) return source;
  // A missing identity must not issue a request against whichever connection
  // happens to be selected on the server while the client is changing views.
  if (!key) return '';
  return media.cache.peek(key) || (loaded?.cache === media.cache && loaded.key === key ? loaded.src : undefined);
}

export function ConversationImage({ agentId, attachment, ...props }) {
  const ref = useRef(null);
  const [nearViewport, setNearViewport] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (nearViewport || typeof IntersectionObserver === 'undefined' || !ref.current) return undefined;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setNearViewport(true);
    }, { rootMargin: '400px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [nearViewport]);
  const src = useConversationImage(agentId, attachment, nearViewport);
  return <img {...props} ref={ref} src={src || undefined} />;
}
