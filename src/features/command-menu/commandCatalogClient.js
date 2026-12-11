/** Fetch one panel's command catalog from the local Workbench proxy. */
export const CATALOG_UNSUPPORTED = 'unsupported';

export async function requestCommandCatalog({ panel, agentId = '', locale = '' },
  { fetchImpl = fetch, signal } = {}) {
  const params = new URLSearchParams({ panel: String(panel || '') });
  if (String(panel) === 'agent') params.set('agent_id', String(agentId || ''));
  if (locale) params.set('locale', String(locale));
  const response = await fetchImpl(`/api/command-catalog?${params.toString()}`, {
    method: 'GET', headers: { Accept: 'application/json' }, cache: 'no-store',
    ...(signal ? { signal } : {}),
  });
  let payload = null;
  try { payload = await response.json(); } catch { payload = null; }
  if (response.status === 501 || payload?.error_code === 'command_catalog_unsupported') {
    return { ok: false, reason: CATALOG_UNSUPPORTED, status: response.status };
  }
  if (!response.ok || payload?.ok === false) {
    return {
      ok: false,
      reason: String(payload?.error_code || 'command_catalog_unavailable').slice(0, 64),
      status: response.status,
    };
  }
  return { ok: true, payload, status: response.status };
}
