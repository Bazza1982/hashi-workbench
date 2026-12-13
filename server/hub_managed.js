export function isHubManaged(env = process.env) {
  return ['1', 'true', 'yes'].includes(
    String(env?.HASHI_HUB_MANAGED || '').trim().toLowerCase(),
  );
}

export function sanitizeHubPortalUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function hubPortalUrl(env = process.env) {
  if (!isHubManaged(env)) return null;
  return sanitizeHubPortalUrl(env?.HASHI_HUB_PORTAL_URL);
}
