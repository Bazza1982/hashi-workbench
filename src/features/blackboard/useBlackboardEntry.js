import { useCallback, useEffect, useState } from 'react';

import {
  clearBlackboardEntry,
  readBlackboardEntryFromLocation,
  subscribeBlackboardNavigation,
} from './blackboardNavigation.js';

function readLocationEntry() {
  if (typeof window === 'undefined' || !window.location) return null;
  return readBlackboardEntryFromLocation(window.location.pathname);
}

/**
 * The single source of truth for "is Blackboard open, and on what".
 *
 * A reload or a pasted `/blackboard/<instance>/<id>` link boots straight into
 * the mode; an in-app click arrives through the navigation store; back/forward
 * follows the browser. While Blackboard is open, its entry overrides the layout
 * view — Chat and Canvas are untouched, only not rendered.
 */
export function useBlackboardEntry() {
  const [entry, setEntry] = useState(readLocationEntry);

  useEffect(() => {
    const unsubscribe = subscribeBlackboardNavigation((next) => {
      setEntry(next);
      if (typeof window === 'undefined' || !window.history || !window.history.pushState) return;
      const href = `/blackboard/${encodeURIComponent(next.instance)}/${encodeURIComponent(next.blackboardId)}`;
      if (window.location.pathname !== href) window.history.pushState({ blackboard: next }, '', href);
    });
    const onPopState = () => setEntry(readLocationEntry());
    if (typeof window !== 'undefined') window.addEventListener('popstate', onPopState);
    return () => {
      unsubscribe();
      if (typeof window !== 'undefined') window.removeEventListener('popstate', onPopState);
    };
  }, []);

  const exit = useCallback(() => {
    clearBlackboardEntry();
    setEntry(null);
    if (typeof window === 'undefined' || !window.history || !window.history.pushState) return;
    if (window.location.pathname.startsWith('/blackboard/')) window.history.pushState({}, '', '/');
  }, []);

  return { entry, exit };
}
