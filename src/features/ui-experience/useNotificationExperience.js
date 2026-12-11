import { useCallback, useState } from 'react';
import { notificationCapability, requestSystemNotificationPermission } from './notificationFeedback.js';

export function useNotificationExperience({ preferences, updatePreferences }) {
  const [capability, setCapability] = useState(notificationCapability);

  const enable = useCallback(async () => {
    const permission = await requestSystemNotificationPermission();
    setCapability(notificationCapability());
    updatePreferences({ systemNotifications: permission === 'granted' });
    return permission;
  }, [updatePreferences]);

  const disable = useCallback(() => {
    updatePreferences({ systemNotifications: false });
  }, [updatePreferences]);

  return {
    supported: capability.supported,
    permission: capability.permission,
    enabled: capability.permission === 'granted' && preferences.systemNotifications,
    enable,
    disable,
  };
}
