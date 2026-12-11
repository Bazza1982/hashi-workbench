import { useCallback, useEffect } from 'react';
import FeedbackBannerHost from './FeedbackBannerHost.jsx';
import WorkbenchExperienceSettings from './WorkbenchExperienceSettings.jsx';
import { syncAppBadge } from './notificationFeedback.js';
import { shareWorkbenchContent } from './shareWorkbenchContent.js';
import { useExperiencePreferences } from './useExperiencePreferences.js';
import { usePwaUpdate } from './usePwaUpdate.js';
import { useWorkbenchFeedback } from './useWorkbenchFeedback.js';

export function useWorkbenchExperience({
  stateMap, agents, activeAgentId, view, language, layoutMode, bridgeOnline,
  onOpenChat, unreadByAgent, ui, offlineRead = null,
}) {
  const { preferences, updatePreferences } = useExperiencePreferences();
  const feedback = useWorkbenchFeedback({
    stateMap, agents, activeAgentId, view, language, preferences, bridgeOnline, onOpenChat, unreadByAgent,
  });
  const pwaUpdate = usePwaUpdate();
  const unreadTotal = Object.values(unreadByAgent || {})
    .reduce((total, item) => total + (Number(item?.count) || 0), 0);

  useEffect(() => {
    void syncAppBadge(preferences.appBadge ? unreadTotal : 0);
  }, [preferences.appBadge, unreadTotal]);

  const shareWorkbench = () => shareWorkbenchContent({
    title: ui.brandName,
    text: ui.brandName,
    url: new URL(import.meta.env.BASE_URL, window.location.origin).href,
    includeUrl: preferences.shareLink,
  });
  const updateBanner = pwaUpdate.ready ? {
    id: 'pwa-update-ready', title: feedback.text.updateAvailable, tone: 'information', persistent: true,
    actionLabel: feedback.text.reload, action: pwaUpdate.activate,
  } : null;
  const dismissBanner = useCallback((id) => {
    if (id === 'pwa-update-ready') pwaUpdate.dismiss();
    else feedback.dismissBanner(id);
  }, [feedback.dismissBanner, pwaUpdate.dismiss]);

  return {
    settings: <WorkbenchExperienceSettings mode={layoutMode} language={language}
      preferences={preferences} updatePreferences={updatePreferences} onShare={shareWorkbench} offlineRead={offlineRead} />,
    banners: <FeedbackBannerHost
      banners={updateBanner ? [...feedback.banners, updateBanner] : feedback.banners}
      onDismiss={dismissBanner}
      text={feedback.text}
    />,
  };
}
