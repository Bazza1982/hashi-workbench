/**
 * Read-only bridge for HASHI's authoritative command catalog (Stage 2B API).
 *
 * The catalog is metadata only: it grants no execution authority, and the
 * commands themselves still travel through the existing command path with its
 * identity, admission and confirmation rules.
 */

const AGENT_ID = /^[A-Za-z0-9._-]{1,160}$/u;
const LOCALE = /^[A-Za-z0-9_-]{2,24}$/u;
const PANELS = new Set(['agent', 'global']);

function fail(code, status = 400) {
  return Object.assign(new Error(code), { code, status });
}

/** Build the HASHI query for one panel, rejecting anything it must not send. */
export function commandCatalogTarget({ panel, agentId = '', locale = '' } = {}) {
  const selected = String(panel ?? '').trim().toLowerCase();
  if (!PANELS.has(selected)) throw fail('command_catalog_panel_invalid');
  const params = new URLSearchParams({ panel: selected });
  if (selected === 'agent') {
    const id = String(agentId ?? '').trim();
    if (!AGENT_ID.test(id)) throw fail('command_catalog_agent_invalid');
    // The per-Agent panel asks HASHI to judge availability for that Agent. The
    // global panel deliberately omits it: one Agent's policy must not shrink
    // the instance-wide list.
    params.set('agent_id', id);
  }
  const language = String(locale ?? '').trim();
  if (LOCALE.test(language)) params.set('locale', language);
  return `/api/commands/catalog?${params.toString()}`;
}

/** Copy only the credentials the browser already holds; never invent any. */
export function commandCatalogHeaders(request, adminToken = '') {
  const headers = { Accept: 'application/json', 'Cache-Control': 'no-store' };
  const authorization = String(request?.headers?.authorization || '').trim();
  const workbenchSession = String(request?.headers?.['x-workbench-session'] || '').trim();
  const requestToken = String(request?.headers?.['x-workbench-token'] || '').trim();
  if (authorization) headers.Authorization = authorization;
  if (workbenchSession) headers['X-Workbench-Session'] = workbenchSession;
  if (adminToken || requestToken) headers['X-Workbench-Token'] = adminToken || requestToken;
  return headers;
}

export async function handleCommandCatalogProxy(req, res, { gateway, adminToken = '' } = {}) {
  const reply = (status, payload) => res.status(status)
    .set('Cache-Control', 'no-store')
    .json(payload);
  let target;
  try {
    target = commandCatalogTarget({
      panel: req?.query?.panel, agentId: req?.query?.agent_id, locale: req?.query?.locale,
    });
  } catch (error) {
    return reply(Number(error.status) || 400, { ok: false, error_code: error.code });
  }
  try {
    const response = await gateway.request(target, { headers: commandCatalogHeaders(req, adminToken) });
    const body = await response.text();
    let parsed = null;
    try { parsed = JSON.parse(body); } catch { parsed = null; }
    if (response.status === 404) {
      // An instance without the catalog route answers 404. Anything else 404
      // (a real "agent_not_found") must still reach the panel unchanged.
      if (parsed?.error_code && parsed.error_code !== 'command_catalog_unsupported') {
        return reply(404, parsed);
      }
      return reply(501, { ok: false, error_code: 'command_catalog_unsupported' });
    }
    res.set('Cache-Control', 'no-store');
    return res.status(response.status)
      .type(response.headers.get('content-type') || 'application/json')
      .send(parsed === null ? body : JSON.stringify(parsed));
  } catch (error) {
    return reply(Number(error.status) || 503, {
      ok: false,
      error_code: String(error.code || 'command_catalog_unavailable'),
    });
  }
}
