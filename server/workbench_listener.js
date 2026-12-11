import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { isIPv4 } from 'node:net';

import { classifyClientAddress } from './diag_logs.js';

const DEFAULT_WORKBENCH_LISTEN_HOST = '127.0.0.1';

export function resolveWorkbenchListenHost(
  value = process.env.HASHI_WORKBENCH_HOST,
) {
  return String(value || '').trim() || DEFAULT_WORKBENCH_LISTEN_HOST;
}

export function resolveWorkbenchLanHttps(env = process.env) {
  const originValue = String(env.HASHI_WORKBENCH_LAN_HTTPS_ORIGIN || '').trim();
  const host = String(env.HASHI_WORKBENCH_LAN_HTTPS_BIND || '').trim();
  const certFile = String(env.HASHI_WORKBENCH_LAN_HTTPS_CERT || '').trim();
  const keyFile = String(env.HASHI_WORKBENCH_LAN_HTTPS_KEY || '').trim();
  if (!originValue && !host && !certFile && !keyFile) return null;

  const url = URL.parse(originValue);
  if (!url || url.protocol !== 'https:' || url.username || url.password
      || url.pathname !== '/' || url.search || url.hash || url.port === '0') {
    throw new Error('HASHI_WORKBENCH_LAN_HTTPS_ORIGIN must be an HTTPS origin.');
  }
  if (!isIPv4(host) || classifyClientAddress(host) !== 'lan' || !certFile || !keyFile) {
    throw new Error('LAN HTTPS needs a specific private IPv4 bind address and certificate and key files.');
  }
  return { host, port: Number(url.port || 443), origin: url.origin, certFile, keyFile };
}

export function createWorkbenchLanHttpsServer({ certFile, keyFile }, handler) {
  return createServer({
    cert: readFileSync(certFile),
    key: readFileSync(keyFile),
    minVersion: 'TLSv1.2',
  }, handler);
}
