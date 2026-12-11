import { EventEmitter } from 'node:events';
import net from 'node:net';
import os from 'node:os';

import { Bonjour } from 'bonjour-service';

const INSTANCE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const MAX_ADVERTISEMENTS = 256;
const MAX_HOSTS_PER_ADVERTISEMENT = 8;
const MAX_INTERFACES = 32;
const DEFAULT_QUERY_INTERVAL_MS = 30_000;

function normalizedInstanceId(value) {
  const instanceId = String(value || '').trim().toLowerCase();
  return INSTANCE_ID.test(instanceId) ? instanceId : '';
}

function normalizedHostIdentity(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/gu, '');
}

function textValue(value) {
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  return String(value || '');
}

function serviceKey(service) {
  return String(service?.fqdn || service?.name || '').trim().toLowerCase();
}

function usableHost(value) {
  const host = String(value || '').trim().replace(/^\[|\]$/gu, '').replace(/\.$/u, '');
  if (!host) return '';
  if (net.isIP(host) === 4) {
    const firstOctet = Number(host.split('.')[0]);
    if (host === '0.0.0.0' || host.startsWith('169.254.') || firstOctet >= 224) return '';
  }
  if (net.isIP(host) === 6 && (host === '::' || host.toLowerCase().startsWith('fe80:'))) return '';
  return host;
}

function localIpv4Interfaces() {
  const addresses = [];
  const seen = new Set();
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of Array.isArray(entries) ? entries : []) {
      const isIpv4 = entry?.family === 4 || entry?.family === 'IPv4';
      const address = isIpv4 ? usableHost(entry.address) : '';
      if (!address || seen.has(address) || addresses.length >= MAX_INTERFACES) continue;
      seen.add(address);
      addresses.push(address);
    }
  }
  return addresses.length > 0 ? addresses : ['127.0.0.1'];
}

function normalizedHashiState(value) {
  const state = String(value || '').trim().toLowerCase();
  return ['active', 'starting', 'inactive'].includes(state) ? state : null;
}

function parseOptionalBool(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return null;
  if (['1', 'true', 'yes'].includes(raw)) return true;
  if (['0', 'false', 'no'].includes(raw)) return false;
  return null;
}

export function mdnsServiceAdvertisement(service, {
  hostIdentity = os.hostname(),
} = {}) {
  const txt = service?.txt && typeof service.txt === 'object' ? service.txt : {};
  const instanceId = normalizedInstanceId(textValue(txt.instance_id));
  const port = Number(service?.port);
  if (!instanceId || !Number.isInteger(port) || port < 1 || port > 65_535) return null;

  const hosts = [];
  const seen = new Set();
  const addHost = (value) => {
    const host = usableHost(value);
    const key = host.toLowerCase();
    if (!host || seen.has(key) || hosts.length >= MAX_HOSTS_PER_ADVERTISEMENT) return;
    seen.add(key);
    hosts.push(host);
  };
  if (
    normalizedHostIdentity(textValue(txt.host_identity))
    && normalizedHostIdentity(textValue(txt.host_identity)) === normalizedHostIdentity(hostIdentity)
  ) {
    addHost('127.0.0.1');
  }
  for (const address of Array.isArray(service?.addresses) ? service.addresses : []) addHost(address);
  addHost(service?.referer?.address);
  addHost(service?.host);
  if (hosts.length === 0) return null;

  const hashiState = normalizedHashiState(textValue(txt.hashi_state));
  const canStartHashi = parseOptionalBool(textValue(txt.can_start_hashi));
  // HASHI Remote publishes its transport in TXT (`tls=0/1`, or `protocol`).
  // When the advertisement says nothing the adapter keeps probing plaintext,
  // and a TLS-shaped transport failure is reported precisely (see
  // transportReasonCode) instead of a generic connection failure.
  const tlsTxt = parseOptionalBool(textValue(txt.tls));
  const protocolTxt = textValue(txt.protocol || txt.scheme).trim().toLowerCase();
  const advertisesTls = tlsTxt !== null
    ? tlsTxt
    : protocolTxt === 'https' ? true : protocolTxt === 'http' ? false : null;
  return {
    instance_id: instanceId,
    display_name: textValue(txt.display_name || txt.display_handle || instanceId.toUpperCase()).trim()
      || instanceId.toUpperCase(),
    port,
    hosts,
    ...(hashiState ? { hashi_state: hashiState } : {}),
    ...(canStartHashi !== null ? { can_start_hashi: canStartHashi } : {}),
    ...(advertisesTls !== null ? { tls: advertisesTls } : {}),
  };
}

export class HashiMdnsDiscovery {
  constructor({
    createBonjour = (onError, interfaceAddress) => new Bonjour({ interface: interfaceAddress }, onError),
    interfaceAddresses = localIpv4Interfaces(),
    hostIdentity = os.hostname(),
    onChange = () => {},
    onError = () => {},
    queryIntervalMs = DEFAULT_QUERY_INTERVAL_MS,
  } = {}) {
    this.createBonjour = createBonjour;
    this.interfaceAddresses = [...new Set(interfaceAddresses.map(usableHost).filter(Boolean))]
      .slice(0, MAX_INTERFACES);
    this.hostIdentity = hostIdentity;
    this.onChange = onChange;
    this.onError = onError;
    this.queryIntervalMs = Math.max(1_000, Math.min(Number(queryIntervalMs) || DEFAULT_QUERY_INTERVAL_MS, 300_000));
    this.services = new Map();
    this.bonjourInstances = [];
    this.browsers = [];
    this.timer = null;
  }

  advertisements() {
    const merged = new Map();
    for (const advertisement of this.services.values()) {
      const key = `${advertisement.instance_id}|${advertisement.port}`;
      const current = merged.get(key);
      if (!current) {
        merged.set(key, { ...advertisement, hosts: [...advertisement.hosts] });
        continue;
      }
      for (const host of advertisement.hosts) {
        if (!current.hosts.includes(host) && current.hosts.length < MAX_HOSTS_PER_ADVERTISEMENT) {
          current.hosts.push(host);
        }
      }
      if (advertisement.hashi_state) current.hashi_state = advertisement.hashi_state;
      if (typeof advertisement.can_start_hashi === 'boolean') {
        current.can_start_hashi = advertisement.can_start_hashi;
      }
    }
    return [...merged.values()];
  }

  start() {
    if (this.browsers.length > 0) return false;
    for (const interfaceAddress of this.interfaceAddresses) {
      try {
        const bonjour = this.createBonjour((error) => this.onError(error), interfaceAddress);
        const browser = bonjour.find({ type: 'hashi', protocol: 'tcp' });
        browser.on('up', (service) => this.#upsert(service, interfaceAddress));
        browser.on('srv-update', (service) => this.#upsert(service, interfaceAddress));
        browser.on('txt-update', (service) => this.#upsert(service, interfaceAddress));
        browser.on('down', (service) => this.#remove(service, interfaceAddress));
        if (browser instanceof EventEmitter) {
          browser.on('error', (error) => this.onError(error));
        }
        this.bonjourInstances.push(bonjour);
        this.browsers.push(browser);
      } catch (error) {
        this.onError(error);
      }
    }
    if (this.browsers.length === 0) return false;
    this.timer = setInterval(() => {
      try {
        for (const browser of this.browsers) {
          browser.expire?.();
          browser.update?.();
        }
      } catch (error) {
        this.onError(error);
      }
    }, this.queryIntervalMs);
    this.timer.unref?.();
    return true;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const browser of this.browsers) {
      try {
        browser.stop?.();
      } catch (error) {
        this.onError(error);
      }
    }
    for (const bonjour of this.bonjourInstances) {
      try {
        bonjour.destroy?.();
      } catch (error) {
        this.onError(error);
      }
    }
    this.browsers = [];
    this.bonjourInstances = [];
    this.services.clear();
  }

  #upsert(service, interfaceAddress) {
    const identity = serviceKey(service);
    if (!identity) return;
    const key = `${interfaceAddress}|${identity}`;
    const advertisement = mdnsServiceAdvertisement(service, { hostIdentity: this.hostIdentity });
    if (!advertisement) return;
    const previous = this.services.get(key);
    if (!previous && this.services.size >= MAX_ADVERTISEMENTS) return;
    if (previous && JSON.stringify(previous) === JSON.stringify(advertisement)) return;
    this.services.set(key, advertisement);
    this.onChange(this.advertisements());
  }

  #remove(service, interfaceAddress) {
    const identity = serviceKey(service);
    if (!identity) return;
    const key = `${interfaceAddress}|${identity}`;
    if (!this.services.delete(key)) return;
    this.onChange(this.advertisements());
  }
}
