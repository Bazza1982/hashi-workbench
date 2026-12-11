import { collectMinatoModuleActions } from '../../../../shared/minato_module_contract.js';

export const MINATO_TRUSTED_HOST_CAPABILITIES = Object.freeze([
  'minato.accessibility.announce',
  'minato.event.subscribe',
  'minato.operation.invoke',
]);

const SUBSCRIBABLE_EVENTS = new Set([
  'canvas.events.reset',
  'minato.surface.invalidated',
]);

export function createMinatoModuleHostSdk({
  module,
  onAnnounce,
  onInvoke,
  subscribe,
} = {}) {
  const actions = new Map(collectMinatoModuleActions(module)
    .map((action) => [action.id, action]));
  return Object.freeze({
    contract: 'hashi_minato_host_sdk/v1',
    capabilities: MINATO_TRUSTED_HOST_CAPABILITIES,
    invoke(actionOrId, displayTitle = '') {
      const actionId = typeof actionOrId === 'string' ? actionOrId : actionOrId?.id;
      const action = actions.get(String(actionId || ''));
      if (!action || typeof onInvoke !== 'function') return false;
      onInvoke(action, String(displayTitle || '').slice(0, 240));
      return true;
    },
    announce(message) {
      if (typeof onAnnounce !== 'function') return false;
      const value = String(message || '').trim().slice(0, 500);
      if (!value) return false;
      onAnnounce(value);
      return true;
    },
    subscribe(eventNames, listener) {
      if (typeof subscribe !== 'function' || typeof listener !== 'function') return () => {};
      const names = [...new Set((Array.isArray(eventNames) ? eventNames : [eventNames])
        .map(String)
        .filter((eventName) => SUBSCRIBABLE_EVENTS.has(eventName)))];
      if (!names.length) return () => {};
      return subscribe(names, listener);
    },
  });
}
