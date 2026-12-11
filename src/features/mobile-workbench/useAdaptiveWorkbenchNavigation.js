import { useEffect } from 'react';
import { requestCanvasNavigation } from '../canvas-mode/canvasPolicy.js';
import { mobileView } from './mobileLayoutPolicy.js';

export function useAdaptiveWorkbenchNavigation({
  adaptive, route, navigate, layout, setLayout, telegramActiveId, setTelegramActiveId,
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

  useEffect(() => {
    if (adaptive && route.agentId && route.agentId !== telegramActiveId) setTelegramActiveId(route.agentId);
  }, [adaptive, route.agentId, telegramActiveId, setTelegramActiveId]);

  return { view, presentedAgentId, openChat, navigateFromMinato };
}
