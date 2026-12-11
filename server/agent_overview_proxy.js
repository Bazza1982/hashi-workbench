const FORWARDED_HEADERS = Object.freeze([
  'authorization',
  'x-workbench-session',
]);

function forwardedHeaders(requestHeaders) {
  const headers = {};
  for (const name of FORWARDED_HEADERS) {
    const value = requestHeaders?.[name];
    if (typeof value === 'string' && value.trim()) headers[name] = value;
  }
  return headers;
}

/**
 * Read one instance endpoint and keep *why* it failed.
 *
 * A missing health projection is not the same fact as "nothing is wrong":
 * collapsing an HTTP 503/401 into `null` made the caller project an online
 * Agent as perfectly healthy. The outcome object keeps the distinction so
 * health can be reported as unknown/unavailable while the online status from
 * the roster stays independently visible.
 */
async function fetchHealthSnapshot({
  bridgeApi, bridgeRequest, path = '/api/health', requestHeaders, fetchImpl, signal,
}) {
  const options = { headers: forwardedHeaders(requestHeaders), cache: 'no-store', ...(signal ? { signal } : {}) };
  let response;
  try {
    response = bridgeRequest
      ? await bridgeRequest(path, options)
      : await fetchImpl(`${String(bridgeApi).replace(/\/$/u, '')}${path}`, options);
  } catch {
    return { available: false, status: null, authFailure: false, data: null };
  }
  const status = Number(response?.status) || 0;
  if (!response?.ok) {
    return {
      available: false,
      status,
      // Authentication/authorization failures keep their own meaning instead
      // of being flattened into a generic "unavailable".
      authFailure: status === 401 || status === 403,
      data: null,
    };
  }
  try {
    const data = await response.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { available: false, status, authFailure: false, data: null };
    }
    return { available: true, status, authFailure: false, data };
  } catch {
    return { available: false, status, authFailure: false, data: null };
  }
}

async function fetchInstanceJson({ bridgeApi, bridgeRequest, path, requestHeaders, fetchImpl, signal }) {
  const options = { headers: forwardedHeaders(requestHeaders), cache: 'no-store', ...(signal ? { signal } : {}) };
  const response = bridgeRequest
    ? await bridgeRequest(path, options)
    : await fetchImpl(`${String(bridgeApi).replace(/\/$/u, '')}${path}`, options);
  if (!response.ok) return null;
  return response.json();
}

function hasNonEmptyRequestMeta(meta) {
  if (!meta) return false;
  if (typeof meta === 'string') return meta.trim() !== '';
  if (Array.isArray(meta)) return meta.length > 0;
  return Object.keys(meta).length > 0;
}

function isAgentBusy(agentData) {
  if (!agentData) return false;
  if (agentData.is_generating === true) return true;
  if (hasNonEmptyRequestMeta(agentData.current_request_meta)) return true;
  const phase = String(agentData.worker_phase || '').trim().toLowerCase();
  // 'active' is the function-worker host lifecycle state (in-service), not a generation state.
  if (['busy', 'working', 'generating', 'running'].includes(phase)) return true;
  return Number(agentData.queue_depth) > 0;
}

function isDeliveryBlocked(agentData) {
  const status = String(agentData?.status || '').trim().toLowerCase();
  if (status) return status === 'delivery-blocked';
  return agentData?.telegram_delivery_blocked === true;
}

function agentScopedIssue(issue) {
  return Array.isArray(issue?.details?.agents)
    && issue.details.agents.length > 0;
}

function healthUnavailableProjection(health) {
  const unauthorized = health?.authFailure === true;
  const status = Number(health?.status) || null;
  return {
    state: 'unavailable',
    ready: false,
    degraded: true,
    status: unauthorized ? 'unauthorized' : 'unavailable',
    issue_code: unauthorized ? 'health_unauthorized' : 'health_unavailable',
    issue_component: 'health',
    issue_summary: unauthorized
      ? 'The instance rejected the health request, so health is unknown.'
      : 'The instance health response could not be read, so health is unknown.',
    issue_cause: null,
    issue_impact: null,
    issue_reason: null,
    issue_unaffected: [],
    last_activity_at: null,
    last_error_at: null,
    last_error_summary: null,
    health_http_status: status,
  };
}

function projectHealth(health, agentId, agentData) {
  if (!health || health.available !== true) {
    // An unreadable health projection must never be rendered as healthy, and
    // it must not take the Agent's online status down with it.
    return healthUnavailableProjection(health);
  }
  const healthData = health.data;
  const allIssues = Array.isArray(healthData?.issues)
    ? healthData.issues.filter((issue) => issue && typeof issue === 'object')
    : [];
  const issues = allIssues.filter((issue) => agentScopedIssue(issue)
    && issue.details.agents.includes(agentId)
    && !(issue.code === 'agent_telegram_unavailable'
      && agentData?.channels?.telegram === true));
  const primaryIssue = issues[0] || {};
  const servicesReady = healthData?.startup?.services_ready === true
    && Number(healthData?.failed_agents ?? healthData?.startup?.failed_agents ?? 0) === 0;
  const runtimeReady = typeof agentData?.online === 'boolean'
    ? agentData.online
    : healthData?.ready === true || servicesReady;
  const healthy = runtimeReady && issues.length === 0;
  const telegramIssue = primaryIssue.code === 'agent_telegram_unavailable';

  return {
    state: healthy ? 'healthy' : 'attention',
    ready: runtimeReady,
    degraded: !healthy,
    status: healthy ? 'ready' : agentData?.status || healthData?.status || null,
    issue_code: primaryIssue.code || null,
    issue_component: primaryIssue.component || null,
    issue_summary: telegramIssue ? null : primaryIssue.summary || null,
    issue_cause: primaryIssue.cause || null,
    issue_impact: primaryIssue.impact || null,
    issue_reason: telegramIssue
      ? agentData?.telegram_connector_permanent_failure || null
      : null,
    issue_unaffected: Array.isArray(primaryIssue.unaffected)
      ? primaryIssue.unaffected.filter((value) => typeof value === 'string')
      : [],
    last_activity_at: null,
    last_error_at: null,
    last_error_summary: null,
  };
}

function projectSchedulerJob(record) {
  const definition = record?.job && typeof record.job === 'object' ? record.job : {};
  const id = record?.job_id || record?.id || definition.id || record?.name || definition.name || null;
  return {
    id,
    kind: record?.kind || definition.kind || (record?.interval_seconds || definition.interval_seconds ? 'heartbeat' : 'cron'),
    enabled: (record?.enabled ?? definition.enabled) === true,
    schedule: record?.schedule || record?.cron_expression || definition.schedule || definition.cron_expression || null,
    interval_seconds: record?.interval_seconds ?? definition.interval_seconds ?? null,
    timezone: record?.timezone || definition.timezone || null,
    action: record?.action || definition.action || 'enqueue_prompt',
    note: record?.note || record?.description || definition.note || definition.description || id,
    deletion_revision: /^[a-f0-9]{64}$/u.test(record?.deletion_revision || '')
      ? record.deletion_revision : null,
  };
}

export async function fetchAgentOverview({
  bridgeApi,
  bridgeRequest,
  agentId,
  requestHeaders = {},
  fetchImpl = globalThis.fetch,
  section = 'all',
  signal,
}) {
  if (!['all', 'core', 'status', 'jobs'].includes(section)) {
    throw Object.assign(new Error('Unknown Agent overview section'), {status:400});
  }
  if (section !== 'all') return fetchOverviewSection({
    bridgeApi, bridgeRequest, agentId, requestHeaders, fetchImpl, section, signal,
  });
  const apiPath = `/api/agents/${encodeURIComponent(agentId)}/overview`;
  const options = {
    headers: forwardedHeaders(requestHeaders),
    cache: 'no-store',
    ...(signal ? { signal } : {}),
  };
  
  const overviewPromise = bridgeRequest
    ? bridgeRequest(apiPath, options)
    : fetchImpl(`${String(bridgeApi).replace(/\/$/u, '')}${apiPath}`, options);

  const fetchArgs = { bridgeApi, bridgeRequest, requestHeaders, fetchImpl, signal };
  
  const [overviewRes, healthRes, agentsRes, schedulerRes] = await Promise.allSettled([
    overviewPromise,
    fetchHealthSnapshot({ ...fetchArgs, path: '/api/health' }),
    fetchInstanceJson({ ...fetchArgs, path: '/api/agents' }),
    fetchInstanceJson({ ...fetchArgs, path: `/api/agents/${encodeURIComponent(agentId)}/scheduler/jobs` }),
  ]);

  if (overviewRes.status !== 'fulfilled') {
    throw overviewRes.reason;
  }

  const response = overviewRes.value;
  if (!response.ok) {
    return {
      status: response.status,
      contentType: response.headers.get('content-type') || 'application/json',
      body: await response.text(),
    };
  }

  let parsedBody;
  try {
    parsedBody = await response.json();
  } catch (err) {
    parsedBody = { ok: false, error: 'invalid JSON response' };
  }

  if (parsedBody && typeof parsedBody === 'object' && parsedBody.overview) {
    const healthOutcome = healthRes.status === 'fulfilled' && healthRes.value
      ? healthRes.value
      : { available: false, status: null, authFailure: false, data: null };
    const agentsData = agentsRes.status === 'fulfilled' ? agentsRes.value : null;
    const schedulerData = schedulerRes.status === 'fulfilled' ? schedulerRes.value : null;

    let agentData = null;
    if (agentsData && Array.isArray(agentsData.agents)) {
      agentData = agentsData.agents.find((a) => a.id === agentId);
    }

    parsedBody.overview.hashi_status = projectAgentRuntime(agentData, healthOutcome, agentId);
    parsedBody.overview.jobs = projectSchedulerJobs(schedulerData);
  }

  return {
    status: response.status,
    contentType: response.headers.get('content-type') || 'application/json',
    body: JSON.stringify(parsedBody),
  };
}

function projectAgentRuntime(agentData, healthOutcome, agentId) {
  if (!agentData) {
    // A missing roster entry means the Agent state is unknown, not "available & idle".
    return {
      available: false,
      mode: 'unknown',
      activity: { state: 'unknown', queue_depth: null },
      memory_plus: { enabled: false, open_items: 0 },
      context: { active_skill_count: 0, recall_on: false, fyi_state: 'clear' },
      channels: { telegram: false, whatsapp: false },
      delivery: { blocked: false, status: 'unknown', blocked_until: null, failover_agent: '' },
      health: {
        state: 'attention',
        ready: false,
        degraded: true,
        status: null,
        issue_code: 'agent_not_in_roster',
        issue_component: null,
        issue_summary: null,
        issue_cause: null,
        issue_impact: null,
        issue_reason: null,
        issue_unaffected: [],
        last_activity_at: null,
        last_error_at: null,
        last_error_summary: null,
      },
    };
  }
  const deliveryBlocked = isDeliveryBlocked(agentData);
  return {
    available: true,
    mode: agentData?.mode || agentData?.type || healthOutcome?.data?.agent_type || 'unknown',
    activity: {
      state: isAgentBusy(agentData) ? 'busy' : 'idle',
      queue_depth: agentData?.queue_depth ?? 0,
    },
    memory_plus: { enabled: false, open_items: 0 },
    context: { active_skill_count: 0, recall_on: false, fyi_state: 'clear' },
    channels: {
      telegram: agentData?.channels?.telegram ?? false,
      whatsapp: agentData?.channels?.whatsapp ?? false,
    },
    delivery: {
      blocked: deliveryBlocked,
      status: deliveryBlocked ? 'blocked' : 'healthy',
      blocked_until: agentData?.telegram_delivery_blocked_until || null,
      failover_agent: agentData?.telegram_delivery_failover_agent || '',
    },
    health: projectHealth(healthOutcome, agentId, agentData),
  };
}

function projectSchedulerJobs(schedulerData) {
  const jobItems = Array.isArray(schedulerData?.jobs) ? schedulerData.jobs : [];
  return {
    available: Array.isArray(schedulerData?.jobs),
    active_count: jobItems.filter((j) => projectSchedulerJob(j).enabled).length,
    configured_count: jobItems.length,
    heartbeat_count: jobItems.filter((j) => projectSchedulerJob(j).kind === 'heartbeat').length,
    cron_count: jobItems.filter((j) => projectSchedulerJob(j).kind === 'cron').length,
    items: jobItems.map(projectSchedulerJob),
  };
}

async function fetchOverviewSection({bridgeApi, bridgeRequest, agentId, requestHeaders, fetchImpl, section, signal}) {
  const options = {headers: forwardedHeaders(requestHeaders), cache: 'no-store', ...(signal ? { signal } : {})};
  const get = path => bridgeRequest
    ? bridgeRequest(path, options)
    : fetchImpl(`${String(bridgeApi).replace(/\/$/u, '')}${path}`, options);
  const passthrough = async response => ({
    status: response.status,
    contentType: response.headers.get('content-type') || 'application/json',
    body: await response.text(),
  });
  const result = (overview, status = 200, error_code = null) => ({
    status, contentType: 'application/json',
    body: JSON.stringify(status === 200 ? {ok:true, overview} : {ok:false, error_code}),
  });
  if (section === 'core') {
    return passthrough(await get(`/api/agents/${encodeURIComponent(agentId)}/overview`));
  }
  if (section === 'jobs') {
    const response = await get(`/api/agents/${encodeURIComponent(agentId)}/scheduler/jobs`);
    if (!response.ok) return passthrough(response);
    let data;
    try { data = await response.json(); } catch { return result(null, 502, 'agent_overview_invalid_response'); }
    if (!Array.isArray(data?.jobs)) return result(null, 502, 'agent_overview_invalid_response');
    return result({jobs: projectSchedulerJobs(data)});
  }
  const [roster, health] = await Promise.allSettled([
    get('/api/agents'),
    fetchHealthSnapshot({bridgeApi, bridgeRequest, requestHeaders, fetchImpl, path:'/api/health', signal}),
  ]);
  // A temporary roster read failure (network exception or an upstream 5xx) is
  // surfaced distinctly so the frontend can drop any stale healthy/idle result.
  if (roster.status !== 'fulfilled') return result(null, 503, 'agent_overview_roster_unavailable');
  if (!roster.value.ok) {
    // Authentication/authorization failures must stay visible as failures and
    // must never be converted into a fabricated status or an "unavailable".
    if (roster.value.status === 401 || roster.value.status === 403) return passthrough(roster.value);
    return result(null, 503, 'agent_overview_roster_unavailable');
  }
  let agents;
  try { agents = await roster.value.json(); } catch { return result(null, 502, 'agent_overview_invalid_response'); }
  if (!Array.isArray(agents?.agents)) return result(null, 502, 'agent_overview_invalid_response');
  const agentData = agents.agents.find(agent => agent.id === agentId);
  if (!agentData) return result(null, 404, 'agent_not_found');
  const healthOutcome = health.status === 'fulfilled' && health.value
    ? health.value
    : { available: false, status: null, authFailure: false, data: null };
  return result({hashi_status: projectAgentRuntime(agentData, healthOutcome, agentId)});
}
