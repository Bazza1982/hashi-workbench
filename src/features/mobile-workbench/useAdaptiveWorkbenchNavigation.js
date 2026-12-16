import { useEffect } from 'react';
import { requestCanvasNavigation } from '../canvas-mode/canvasPolicy.js';
import { applyLayoutSwitch } from '../blackboard/blackboardNavigation.js';
import { mobileView } from './mobileLayoutPolicy.js';

export function readingDockNavigation({ renderedView, mobile, mobilePage, openChat, blackboardEntry, exitBlackboard, setLayout }) {
  return {
    outsideChat: renderedView !== 'telegram' || (mobile && mobilePage !== 'chat'),
    onOpenAgent(agentId) {
      if (renderedView === 'blackboard' || renderedView === 'supervision') {
        applyLayoutSwitch({ entry: blackboardEntry, exit: exitBlackboard, setLayout, next: 'telegram' });
      }
      openChat(agentId);
    },
  };
}

export function useAdaptiveWorkbenchNavigation({
  adaptive, route, navigate, layout, setLayout, telegramActiveId, setTelegramActiveId, agents,
}) {
  const routeView = adaptive ? mobileView(route) : layout;
  const view = layout === 'simple' ? 'simple' : routeView;
  const presentedAgentId = adaptive && route.agentId ? route.agentId : telegramActiveId;
  const openChat = (agentId) => {
    setTelegramActiveId(agentId);
    if (adaptive) navigate({ tab: 'chats', agentId }); else setLayout('telegram');
  };
  const navigateFromMinato = ({ kind, resourceId }) => {
    if (kind === 'open_canvas') {
      requestCanvasNavigation(resourceId);
      if (adaptive) navigate({ tab: 'canvas' }); else setLayout('canvas');
    } else if (kind === 'open_chat') {
      setTelegramActiveId(resourceId);
      if (adaptive) navigate({ tab: 'chats', agentId: resourceId }); else setLayout('telegram');
    } else if (kind === 'open_workbench') {
      if (adaptive) navigate({ tab: 'workspace' }); else setLayout('workspace');
    }
  };

  const routeAgentAvailable = Boolean(route.agentId)
    && (!Array.isArray(agents) || agents.some((agent) => agent?.id === route.agentId));

  useEffect(() => {
    if (adaptive && routeAgentAvailable && route.agentId !== telegramActiveId) {
      setTelegramActiveId(route.agentId);
    }
  }, [adaptive, route.agentId, routeAgentAvailable, telegramActiveId, setTelegramActiveId]);

  return { view, presentedAgentId, openChat, navigateFromMinato };
}
