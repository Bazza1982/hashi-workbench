import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { writeWorkbenchHistoryEntry } from '../chat-panel/imageViewerHistory.js';
import {
  ADAPTIVE_MEDIA_QUERY,
  MOBILE_MEDIA_QUERY,
  SHORT_SURFACE_MEDIA_QUERY,
  mobileRouteHash,
  readMobileRoute,
  workbenchLayoutMode,
} from './mobileLayoutPolicy.js';
import {
  classifyWorkbenchNavigation,
  prefersReducedWorkbenchMotion,
  shouldUseWorkbenchViewTransition,
} from '../ui-experience/motionPolicy.js';

function currentLayoutMode() {
  if (typeof window === 'undefined') return 'wide';
  return workbenchLayoutMode(
    window.innerWidth, window.innerHeight, window.screen?.width, window.screen?.height,
  );
}

export function useMobileWorkbench() {
  const [layoutMode, setLayoutMode] = useState(currentLayoutMode);
  const [route, setRoute] = useState(() => readMobileRoute(
    typeof window !== 'undefined' ? window.location.hash : '',
  ));
  const routeRef = useRef(route);
  const pendingIntentRef = useRef('auto');
  const transitionSequenceRef = useRef(0);
  const [navigationMotion, setNavigationMotion] = useState({
    direction: 'none',
    kind: 'none',
    sequence: 0,
  });

  useEffect(() => {
    if (typeof document === 'undefined' || typeof document.startViewTransition !== 'function') return undefined;
    const root = document.documentElement;
    root.dataset.workbenchViewTransitionSupported = 'true';
    return () => { delete root.dataset.workbenchViewTransitionSupported; };
  }, []);

  const commitRoute = useCallback((nextRoute, intent = 'auto') => {
    const previousRoute = routeRef.current;
    const same = previousRoute.tab === nextRoute.tab
      && (previousRoute.agentId || null) === (nextRoute.agentId || null)
      && (previousRoute.pane || 'chat') === (nextRoute.pane || 'chat');
    if (same) return;

    const motion = classifyWorkbenchNavigation(previousRoute, nextRoute, { intent });
    // Mark the accepted route before a View Transition callback runs. Hash
    // history emits both popstate and hashchange; the second event must see
    // the same route instead of starting a duplicate transition.
    routeRef.current = nextRoute;
    const applyRoute = () => {
      setNavigationMotion((current) => ({
        ...motion,
        sequence: current.sequence + 1,
      }));
      setRoute(nextRoute);
    };

    const canUseViewTransition = shouldUseWorkbenchViewTransition({
      compact: layoutMode === 'compact',
      visibilityState: typeof document !== 'undefined' ? document.visibilityState : 'hidden',
      supported: typeof document !== 'undefined'
        && typeof document.startViewTransition === 'function',
      reducedMotion: prefersReducedWorkbenchMotion(),
    });
    if (!canUseViewTransition) {
      applyRoute();
      return;
    }

    const sequence = transitionSequenceRef.current + 1;
    transitionSequenceRef.current = sequence;
    const root = document.documentElement;
    root.dataset.workbenchViewTransition = 'active';
    root.dataset.workbenchMotionDirection = motion.direction;
    root.dataset.workbenchMotionKind = motion.kind;

    let applied = false;
    const applyOnce = () => {
      if (applied) return;
      applied = true;
      flushSync(applyRoute);
    };

    try {
      const transition = document.startViewTransition(applyOnce);
      Promise.resolve(transition.finished).catch(() => undefined).finally(() => {
        if (transitionSequenceRef.current !== sequence) return;
        delete root.dataset.workbenchViewTransition;
        delete root.dataset.workbenchMotionDirection;
        delete root.dataset.workbenchMotionKind;
      });
    } catch {
      delete root.dataset.workbenchViewTransition;
      delete root.dataset.workbenchMotionDirection;
      delete root.dataset.workbenchMotionKind;
      applyOnce();
    }
  }, [layoutMode]);

  useEffect(() => {
    const compactMedia = window.matchMedia(MOBILE_MEDIA_QUERY);
    const adaptiveMedia = window.matchMedia(ADAPTIVE_MEDIA_QUERY);
    const shortMedia = window.matchMedia(SHORT_SURFACE_MEDIA_QUERY);
    const update = () => setLayoutMode(currentLayoutMode());
    update();
    compactMedia.addEventListener('change', update);
    adaptiveMedia.addEventListener('change', update);
    shortMedia.addEventListener('change', update);
    window.addEventListener('resize', update);
    window.screen?.orientation?.addEventListener?.('change', update);
    return () => {
      compactMedia.removeEventListener('change', update);
      adaptiveMedia.removeEventListener('change', update);
      shortMedia.removeEventListener('change', update);
      window.removeEventListener('resize', update);
      window.screen?.orientation?.removeEventListener?.('change', update);
    };
  }, []);

  const mobile = layoutMode === 'compact';
  const regular = layoutMode === 'regular';
  const adaptive = mobile || regular;

  useEffect(() => {
    const update = () => {
      const nextRoute = readMobileRoute(window.location.hash);
      const intent = pendingIntentRef.current;
      pendingIntentRef.current = 'auto';
      commitRoute(nextRoute, intent);
    };
    window.addEventListener('popstate', update);
    window.addEventListener('hashchange', update);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener('hashchange', update);
    };
  }, [commitRoute]);

  const navigate = useCallback((next, { replace = false, motionIntent = 'auto' } = {}) => {
    const hash = mobileRouteHash(next);
    const nextRoute = readMobileRoute(hash);
    if (hash !== window.location.hash) {
      // Mark only entries pushed by this mounted app. Direct links get a safe
      // in-app fallback rather than blindly sending the user off-site on Back.
      const state = { ...window.history.state, workbenchMobileEntry: !replace };
      writeWorkbenchHistoryEntry(window, state, hash, { replace });
    }
    commitRoute(nextRoute, motionIntent);
  }, [commitRoute]);

  const back = useCallback((fallback = { tab: 'chats' }) => {
    if (window.history.state?.workbenchMobileEntry) {
      pendingIntentRef.current = 'back';
      window.history.back();
    } else {
      navigate(fallback, { replace: true, motionIntent: 'back' });
    }
  }, [navigate]);

  return {
    mobile, regular, adaptive, layoutMode, route, navigate, back, navigationMotion,
  };
}
