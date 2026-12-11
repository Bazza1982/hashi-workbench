export function notificationCapability({
  NotificationRef = globalThis.Notification,
  navigatorRef = globalThis.navigator,
  electronBridge = globalThis.window?.hashiWorkbench,
} = {}) {
  if (electronBridge || !NotificationRef || !navigatorRef?.serviceWorker) {
    return { supported: false, permission: 'unsupported' };
  }
  return { supported: true, permission: NotificationRef.permission || 'default' };
}

export async function requestSystemNotificationPermission(options = {}) {
  const NotificationRef = options.NotificationRef || globalThis.Notification;
  const capability = notificationCapability({ ...options, NotificationRef });
  if (!capability.supported) return 'unsupported';
  if (capability.permission === 'granted' || capability.permission === 'denied') return capability.permission;
  try {
    return await NotificationRef.requestPermission();
  } catch {
    return 'unsupported';
  }
}

export async function showSystemNotification({ title, body, tag, url } = {}, {
  NotificationRef = globalThis.Notification,
  navigatorRef = globalThis.navigator,
  electronBridge = globalThis.window?.hashiWorkbench,
} = {}) {
  const capability = notificationCapability({ NotificationRef, navigatorRef, electronBridge });
  if (!capability.supported || capability.permission !== 'granted') return false;
  const options = { body, tag, data: { url }, renotify: false };
  try {
    const registration = await navigatorRef.serviceWorker.getRegistration?.();
    if (registration?.showNotification) {
      await registration.showNotification(title, options);
      return true;
    }
    if (typeof NotificationRef === 'function') {
      new NotificationRef(title, options);
      return true;
    }
  } catch {
    // Notification APIs vary by installed/browser context; absence is normal.
  }
  return false;
}

export async function syncAppBadge(count, navigatorRef = globalThis.navigator) {
  const safeCount = Math.max(0, Math.min(999, Number.isFinite(Number(count)) ? Math.trunc(Number(count)) : 0));
  try {
    if (safeCount > 0 && typeof navigatorRef?.setAppBadge === 'function') {
      await navigatorRef.setAppBadge(safeCount);
      return true;
    }
    if (safeCount === 0 && typeof navigatorRef?.clearAppBadge === 'function') {
      await navigatorRef.clearAppBadge();
      return true;
    }
  } catch {
    // Badging is an optional installed-app enhancement.
  }
  return false;
}
