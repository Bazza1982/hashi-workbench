import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_DIST = fileURLToPath(new URL('../../dist-demo/', import.meta.url));
export const DEFAULT_PROFILE = fileURLToPath(new URL('../../demo-profile.json', import.meta.url));
function origin(value, field, upstream = false) {
  let u;
  try { u = new URL(value); } catch { throw new Error(`Invalid ${field}`); }
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname);
  if (u.username || u.password || u.search || u.hash || u.pathname !== '/' ||
      !['http:', 'https:'].includes(u.protocol) ||
      (upstream ? !['127.0.0.1', '[::1]'].includes(u.hostname) : u.protocol !== 'https:' && !loopback))
    throw new Error(`Unsafe ${field}`);
  return u.origin;
}
export function loadDemoConfig(env = process.env) {
  const publicOrigin = origin(env.HASHI_DEMO_PUBLIC_ORIGIN, 'HASHI_DEMO_PUBLIC_ORIGIN');
  const apiOrigin = origin(env.HASHI_DEMO_API_ORIGIN, 'HASHI_DEMO_API_ORIGIN', true);
  if (apiOrigin === publicOrigin) throw new Error('Demo public and backend origins must differ');
  const token = env.HASHI_DEMO_SERVICE_TOKEN || '';
  if (!/^[A-Za-z0-9._~-]{32,256}$/.test(token) || /example|replace|change.?me|your.?token/i.test(token))
    throw new Error('Configure a dedicated HASHI_DEMO_SERVICE_TOKEN');
  const host = env.HASHI_DEMO_HOST || '127.0.0.1';
  if (!['127.0.0.1', '::1'].includes(host)) throw new Error('Demo must listen on loopback');
  const port = Number(env.HASHI_DEMO_PORT || 3182);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid HASHI_DEMO_PORT');
  const configuredProfile = env.HASHI_DEMO_PROFILE;
  if (configuredProfile !== undefined &&
      (typeof configuredProfile !== 'string' || configuredProfile.includes('\0') || !path.isAbsolute(configuredProfile))) {
    throw new Error('Invalid HASHI_DEMO_PROFILE');
  }
  return Object.freeze({ publicOrigin, publicHost: new URL(publicOrigin).host, apiOrigin, token, host, port,
    dist: path.resolve(env.HASHI_DEMO_DIST || DEFAULT_DIST),
    profilePath: configuredProfile || DEFAULT_PROFILE, profileRequired: Boolean(configuredProfile), maxActive: 256,
    upstreamTimeoutMs: 25000, maxStreamsPerVisitor: 3 });
}
