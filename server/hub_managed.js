export function isHubManaged(env = process.env) {
  return ['1', 'true', 'yes'].includes(
    String(env?.HASHI_HUB_MANAGED || '').trim().toLowerCase(),
  );
}

// The portal address is operator configuration, never user input: it is only
// published for a Hub managed instance and only when it is a plain http(s)
// origin. Anything else stays null so the header renders nothing at all.
export function hubPortalUrl(env = process.env) {
  if (!isHubManaged(env)) return null;
  const raw = String(env?.HASHI_HUB_PORTAL_URL || '').trim();
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname) return null;
  return parsed.href;
}
