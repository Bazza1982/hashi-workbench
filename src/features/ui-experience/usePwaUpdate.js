import { useCallback, useEffect, useState } from 'react';
import { activateWaitingWorker, PWA_UPDATE_EVENT } from './pwaRegistration.js';

export function usePwaUpdate() {
  const [registration, setRegistration] = useState(null);

  useEffect(() => {
    const onReady = (event) => setRegistration(event.detail?.registration || null);
    window.addEventListener(PWA_UPDATE_EVENT, onReady);
    return () => window.removeEventListener(PWA_UPDATE_EVENT, onReady);
  }, []);

  const activate = useCallback(() => {
    if (!registration) return false;
    navigator.serviceWorker?.addEventListener('controllerchange', () => window.location.reload(), { once: true });
    return activateWaitingWorker(registration);
  }, [registration]);
  const dismiss = useCallback(() => setRegistration(null), []);

  return { ready: Boolean(registration), activate, dismiss };
}
