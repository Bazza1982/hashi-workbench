// The saved instances the Remote diagnostics fixture presents: the live backend,
// a second live instance, one that only ever times out (a powered-off PC or a
// stopped WSL) and one the user already ignored. Shared by the browser fixture
// and its local API so the page and the "server" agree on the saved topology.
export const fixtureConnections = Object.freeze([
  {
    id: 'hashi4',
    display_name: 'HASHI4',
    remote_url: 'http://192.0.2.4:8766',
    enabled: true,
    discovery_status: { instance_online: true, gateway_status: 'ready' },
  },
  {
    id: 'hashi6',
    display_name: 'HASHI6',
    remote_url: 'http://192.0.2.6:8767',
    enabled: true,
    discovery_status: { instance_online: true, gateway_status: 'ready' },
  },
  {
    id: 'hashi1',
    display_name: 'HASHI1',
    remote_url: 'http://192.0.2.1:8766',
    enabled: true,
    discovery_status: {
      instance_online: false,
      gateway_status: 'timeout',
      reason_code: 'connection_timeout',
    },
  },
  {
    id: 'hashi5',
    display_name: 'HASHI5',
    remote_url: 'http://192.0.2.5:8768',
    enabled: false,
    discovery_status: {
      instance_online: false,
      gateway_status: 'timeout',
      reason_code: 'connection_timeout',
    },
  },
]);

export const activeConnectionId = 'hashi4';
