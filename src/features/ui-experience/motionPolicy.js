export const NAV_MOTION_DIRECTIONS = Object.freeze(['none', 'forward', 'back', 'switch']);
export const NAV_MOTION_KINDS = Object.freeze(['none', 'detail', 'switch']);

export function mobileRouteDepth(route = {}) {
  if (route.tab === 'chats') {
    if (!route.agentId) return 0;
    return route.pane && route.pane !== 'chat' ? 2 : 1;
  }
  if (route.tab === 'workspace') return 1;
  return 0;
}

function sameRoute(left = {}, right = {}) {
  return left.tab === right.tab
    && (left.agentId || null) === (right.agentId || null)
    && (left.pane || 'chat') === (right.pane || 'chat');
}

export function classifyWorkbenchNavigation(previous = {}, next = {}, { intent = 'auto' } = {}) {
  if (sameRoute(previous, next)) return { direction: 'none', kind: 'none' };

  const settingsWorkspacePair = (
    (previous.tab === 'settings' && next.tab === 'workspace')
    || (previous.tab === 'workspace' && next.tab === 'settings')
  );
  if (settingsWorkspacePair) {
    const direction = intent === 'back' || previous.tab === 'workspace' ? 'back' : 'forward';
    return { direction, kind: 'detail' };
  }

  if (previous.tab !== next.tab) {
    return { direction: intent === 'back' ? 'back' : 'switch', kind: 'switch' };
  }

  const previousDepth = mobileRouteDepth(previous);
  const nextDepth = mobileRouteDepth(next);
  if (intent === 'back' || nextDepth < previousDepth) return { direction: 'back', kind: 'detail' };
  if (nextDepth > previousDepth) return { direction: 'forward', kind: 'detail' };

  if (previous.tab === 'chats') {
    if ((previous.agentId || null) !== (next.agentId || null)) {
      return { direction: 'switch', kind: 'detail' };
    }
    if ((previous.pane || 'chat') !== (next.pane || 'chat')) {
      return { direction: intent === 'back' ? 'back' : 'forward', kind: 'detail' };
    }
  }

  return { direction: intent === 'back' ? 'back' : 'switch', kind: 'switch' };
}

export function detailMotionProfile(layoutMode = 'wide') {
  if (layoutMode === 'regular') {
    return {
      duration: 280,
      keyframes: [
        { opacity: 0.2, transform: 'translateX(36px)' },
        { opacity: 1, transform: 'translateX(0)' },
      ],
    };
  }
  return {
    duration: 260,
    keyframes: [
      { opacity: 0.25, transform: 'translateX(28px)' },
      { opacity: 1, transform: 'translateX(0)' },
    ],
  };
}

export function shouldUseWorkbenchViewTransition({
  compact = false,
  visibilityState = 'hidden',
  supported = false,
  reducedMotion = false,
} = {}) {
  return compact
    && visibilityState === 'visible'
    && supported
    && !reducedMotion;
}

export function prefersReducedWorkbenchMotion(target = globalThis) {
  try {
    return typeof target?.matchMedia === 'function'
      && target.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}
