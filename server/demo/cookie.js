import { DemoError } from '../../shared/demo_protocol.js';
export const COOKIE = '__Host-hashi-demo';
export function validVisitor(value) { return typeof value === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(value); }
export function readVisitor(header = '') {
  const values = header.split(';').map(s => s.trim()).filter(s => s.startsWith(COOKIE + '='));
  if (!values.length) return null;
  const value = values[0].slice(COOKIE.length + 1);
  if (values.length !== 1 || !validVisitor(value)) throw new DemoError('demo_identity_required');
  return value;
}
export function visitorCookie(value, expiresAt, now = Date.now()) {
  if (!validVisitor(value)) throw new DemoError('demo_protocol_mismatch');
  const remaining = Math.floor((Date.parse(expiresAt) - now) / 1000);
  if (!Number.isFinite(remaining) || remaining <= 0) throw new DemoError('demo_expired');
  return `${COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${Math.min(86400, remaining)}`;
}
export function clearVisitorCookie() { return `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`; }
