import { emitDebugUiEvent } from '../../uiObservability.js';

export const PWA_UPDATE_EVENT = 'hashi:pwa-update-ready';
const WORKBENCH_BUILD_ID = typeof __WORKBENCH_BUILD_ID__ === 'string' ? __WORKBENCH_BUILD_ID__ : 'development';

function pwaDiagnostic(event, details = {}) {
  try { emitDebugUiEvent(`pwa.${event}`, details); }
  catch { /* PWA behavior must not depend on telemetry */ }
}

export function pwaRegistrationAllowed({
  production = Boolean(import.meta.env?.PROD),
  navigatorRef = globalThis.navigator,
  electronBridge = globalThis.window?.hashiWorkbench,
} = {}) {
  return Boolean(production && navigatorRef?.serviceWorker && !electronBridge);
}

function announceUpdate(registration, windowRef = globalThis.window, source = 'unknown') {
  pwaDiagnostic('update_ready', {
    source,
    waiting: Boolean(registration?.waiting),
    installing: Boolean(registration?.installing),
    active: Boolean(registration?.active),
    scope: registration?.scope || '',
  });
  try {
    windowRef?.dispatchEvent(new CustomEvent(PWA_UPDATE_EVENT, { detail: { registration } }));
  } catch (error) {
    pwaDiagnostic('update_announcement_failed', {
      source,
      exception_type: error?.constructor?.name || 'Error',
    });
  }
}

export async function registerWorkbenchServiceWorker({
  production = Boolean(import.meta.env?.PROD),
  navigatorRef = globalThis.navigator,
  windowRef = globalThis.window,
  electronBridge = globalThis.window?.hashiWorkbench,
  baseUrl = import.meta.env?.BASE_URL || '/',
} = {}) {
  if (!pwaRegistrationAllowed({ production, navigatorRef, electronBridge })) {
    pwaDiagnostic('registration_skipped', {
      production: Boolean(production),
      service_worker_available: Boolean(navigatorRef?.serviceWorker),
      electron: Boolean(electronBridge),
    });
    return { status: 'skipped', registration: null };
  }
  const started = globalThis.performance?.now?.() ?? Date.now();
  try {
    const workerUrlObject = new URL('workbench-sw.js', new URL(baseUrl, windowRef.location.origin));
    workerUrlObject.searchParams.set('build', WORKBENCH_BUILD_ID);
    const workerUrl = workerUrlObject.href;
    pwaDiagnostic('registration_started', { worker_path: new URL(workerUrl).pathname, base_url: baseUrl });
    const registration = await navigatorRef.serviceWorker.register(workerUrl, { scope: baseUrl });
    pwaDiagnostic('registered', {
      duration_ms: Math.max(0, (globalThis.performance?.now?.() ?? Date.now()) - started),
      scope: registration.scope || '',
      waiting: Boolean(registration.waiting),
      installing: Boolean(registration.installing),
      active: Boolean(registration.active),
      controlled: Boolean(navigatorRef.serviceWorker.controller),
    });
    if (registration.waiting) announceUpdate(registration, windowRef, 'registration_waiting');
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      pwaDiagnostic('update_found', { scope: registration.scope || '', installing: Boolean(worker) });
      worker?.addEventListener('statechange', () => {
        pwaDiagnostic('worker_state_changed', {
          scope: registration.scope || '',
          worker_state: worker.state,
          controlled: Boolean(navigatorRef.serviceWorker.controller),
        });
        if (worker.state === 'installed' && navigatorRef.serviceWorker.controller) {
          announceUpdate(registration, windowRef, 'worker_installed');
        }
      });
    });
    navigatorRef.serviceWorker.addEventListener?.('controllerchange', () => {
      pwaDiagnostic('controller_changed', {
        controlled: Boolean(navigatorRef.serviceWorker.controller),
        controller_state: navigatorRef.serviceWorker.controller?.state || '',
      });
    });
    const checkForUpdate = () => {
      if (windowRef?.document?.visibilityState === 'hidden') return;
      void registration.update().catch((error) => pwaDiagnostic('update_check_failed', {
        exception_type: error?.constructor?.name || 'Error',
      }));
    };
    const updateTimer = windowRef.setInterval?.(checkForUpdate, 5 * 60 * 1000);
    windowRef.document?.addEventListener?.('visibilitychange', checkForUpdate);
    windowRef.addEventListener?.('pagehide', () => {
      if (updateTimer) windowRef.clearInterval?.(updateTimer);
      windowRef.document?.removeEventListener?.('visibilitychange', checkForUpdate);
    }, { once: true });
    checkForUpdate();
    return { status: 'registered', registration };
  } catch (error) {
    console.debug('[workbench.ui] service worker registration unavailable', {
      exception_type: error?.constructor?.name || 'Error',
    });
    pwaDiagnostic('registration_failed', {
      exception_type: error?.constructor?.name || 'Error',
      error_message: String(error?.message || error).slice(0, 1000),
      duration_ms: Math.max(0, (globalThis.performance?.now?.() ?? Date.now()) - started),
    });
    return { status: 'failed', registration: null };
  }
}

export function activateWaitingWorker(registration) {
  const worker = registration?.waiting;
  if (!worker) {
    pwaDiagnostic('activation_rejected', { reason: 'no_waiting_worker' });
    return false;
  }
  pwaDiagnostic('activation_requested', { worker_state: worker.state || '', scope: registration?.scope || '' });
  worker.postMessage({ type: 'SKIP_WAITING' });
  return true;
}
