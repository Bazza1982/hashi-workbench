export function isHubManaged(env = process.env) {
  return ['1', 'true', 'yes'].includes(
    String(env?.HASHI_HUB_MANAGED || '').trim().toLowerCase(),
  );
}
