import { useCallback, useEffect, useState } from 'react';

export function readStandaloneState(windowRef = globalThis.window, navigatorRef = globalThis.navigator) {
  try {
    if (windowRef?.hashiWorkbench || /\bElectron\/\d/.test(navigatorRef?.userAgent || '')) return true;
    return Boolean(navigatorRef?.standalone || windowRef?.matchMedia?.('(display-mode: standalone)').matches);
  } catch {
    return false;
  }
}

export function useInstallExperience() {
  const [installPrompt, setInstallPrompt] = useState(null);
  const [installed, setInstalled] = useState(readStandaloneState);

  useEffect(() => {
    const onPrompt = (event) => {
      event.preventDefault();
      setInstallPrompt(event);
    };
    const onInstalled = () => {
      setInstalled(true);
      setInstallPrompt(null);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const requestInstall = useCallback(async () => {
    if (!installPrompt) return { status: installed ? 'installed' : 'instructions' };
    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      if (choice?.outcome === 'accepted') setInstallPrompt(null);
      return { status: choice?.outcome || 'dismissed' };
    } catch {
      return { status: 'unavailable' };
    }
  }, [installPrompt, installed]);

  return { installed, promptable: Boolean(installPrompt), requestInstall };
}
