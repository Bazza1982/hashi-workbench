import assert from 'node:assert/strict';
import test from 'node:test';

import { mdnsServiceAdvertisement } from './hashi_mdns_discovery.js';

function service(txt) {
  return {
    name: 'LAB._hashi-remote._tcp.local',
    host: 'hashi-lab.local',
    port: 8788,
    addresses: ['192.0.2.80'],
    txt: { instance_id: 'lab', display_name: 'LAB', ...txt },
  };
}

test('mDNS TXT tls=1 selects https and tls=0 selects http', () => {
  assert.equal(mdnsServiceAdvertisement(service({ tls: '1' })).tls, true);
  assert.equal(mdnsServiceAdvertisement(service({ tls: '0' })).tls, false);
});

test('mDNS TXT protocol decides the transport when tls is absent', () => {
  assert.equal(mdnsServiceAdvertisement(service({ protocol: 'https' })).tls, true);
  assert.equal(mdnsServiceAdvertisement(service({ protocol: 'http' })).tls, false);
});

test('an advertisement without a transport hint leaves TLS undecided', () => {
  const advertisement = mdnsServiceAdvertisement(service({}));
  assert.equal(Object.hasOwn(advertisement, 'tls'), false);
  assert.equal(advertisement.instance_id, 'lab');
  assert.equal(advertisement.port, 8788);
});
