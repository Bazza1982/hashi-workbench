function formatMode(value) {
  const mode = String(value || '').trim().replaceAll('_', ' ');
  return mode ? mode.toUpperCase() : '—';
}


function safeCount(value) {
  return Math.max(0, Number(value) || 0);
}


function formatRelativeTime(value, language) {
  if (!value) return '';
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return '';
  const deltaSeconds = (timestamp - Date.now()) / 1_000;
  const absoluteSeconds = Math.abs(deltaSeconds);
  let divisor = 1;
  let unit = 'second';
  if (absoluteSeconds >= 86_400) {
    divisor = 86_400;
    unit = 'day';
  } else if (absoluteSeconds >= 3_600) {
    divisor = 3_600;
    unit = 'hour';
  } else if (absoluteSeconds >= 60) {
    divisor = 60;
    unit = 'minute';
  }
  try {
    return new Intl.RelativeTimeFormat(language || 'en', {
      numeric: 'auto',
      style: 'short',
    }).format(Math.round(deltaSeconds / divisor), unit);
  } catch {
    return new Date(timestamp).toLocaleString(language || 'en');
  }
}


function StatusPill({ active, children, tone = 'neutral' }) {
  return (
    <span className={`chat-insights-runtime-state is-${active ? tone : 'off'}`}>
      {children}
    </span>
  );
}


function healthProblemText(health, ui) {
  if (health.issue_code === 'agent_telegram_unavailable') {
    return {
      summary: health.issue_reason === 'invalid_token'
        ? ui.insightsHealthTelegramInvalidToken
        : ui.insightsHealthTelegramUnavailable,
      detail: ui.insightsHealthTelegramUnavailableDetail,
    };
  }
  if (health.issue_code === 'remote_already_running_degraded') {
    return {
      summary: ui.insightsHealthRemoteDegraded,
      detail: ui.insightsHealthRemoteDegradedDetail,
    };
  }
  if (health.issue_summary) {
    return {
      summary: health.issue_summary,
      detail: health.issue_impact || health.issue_cause || '',
    };
  }
  if (health.state === 'attention') {
    return {
      summary: ui.insightsHealthUnknown,
      detail: '',
    };
  }
  return null;
}


export default function HashiStatusSection({
  language,
  open,
  onToggle,
  pendingText,
  status,
  ui,
}) {
  const available = status?.available === true;
  const activity = status?.activity || {};
  const channels = status?.channels || {};
  const delivery = status?.delivery || {};
  const health = status?.health || {};
  const busy = activity.state === 'busy';
  const activityLabel = busy ? ui.insightsStatusBusy : ui.insightsStatusIdle;
  const summary = available
    ? `${activityLabel} · ${formatMode(status.mode)}`
    : pendingText;
  // 'unavailable' means the instance health read failed; it must never be
  // rendered with the healthy pill just because the Agent itself is online.
  const healthAttention = health.state === 'attention' || health.state === 'unavailable';
  const healthProblem = healthProblemText(health, ui);
  const healthAge = formatRelativeTime(
    healthAttention ? health.last_error_at : health.last_activity_at,
    language,
  );
  const deliveryRecovery = delivery.status === 'recovery_due'
    ? ui.insightsStatusDeliveryDue
    : formatRelativeTime(delivery.blocked_until, language);
  const deliveryDetail = [
    delivery.failover_agent
      ? ui.insightsStatusDeliveryVia.replace('{agent}', delivery.failover_agent)
      : '',
    deliveryRecovery && delivery.status !== 'recovery_due'
      ? ui.insightsStatusDeliveryRecovery.replace('{age}', deliveryRecovery)
      : deliveryRecovery,
  ].filter(Boolean).join(' · ');

  return (
    <section className="chat-insights-section is-hashi-status">
      <details
        className="chat-insights-disclosure"
        open={open}
        onToggle={onToggle}
      >
        <summary>
          <h3>{ui.insightsHashiStatus}</h3>
          <span>{summary}</span>
        </summary>
        <div className="chat-insights-disclosure-body">
          {available ? (
            <>
              {delivery.blocked ? (
                <div className="chat-insights-delivery-warning" role="status">
                  <strong>{ui.insightsStatusDeliveryBlocked}</strong>
                  {deliveryDetail ? <span>{deliveryDetail}</span> : null}
                </div>
              ) : null}

              <dl className="chat-insights-status-grid">
                <div>
                  <dt>{ui.insightsStatusMode}</dt>
                  <dd><strong>{formatMode(status.mode)}</strong></dd>
                </div>
                <div>
                  <dt>{ui.insightsStatusActivity}</dt>
                  <dd>
                    <StatusPill active tone={busy ? 'busy' : 'idle'}>{activityLabel}</StatusPill>
                    <span>{ui.insightsStatusQueue} <strong>{safeCount(activity.queue_depth)}</strong></span>
                  </dd>
                </div>
                <div>
                  <dt>{ui.insightsStatusChannels}</dt>
                  <dd>
                    <span>Telegram <strong className={channels.telegram ? 'is-on' : 'is-off'}>{channels.telegram ? ui.insightsOn : ui.insightsOff}</strong></span>
                    <span>WhatsApp <strong className={channels.whatsapp ? 'is-on' : 'is-off'}>{channels.whatsapp ? ui.insightsOn : ui.insightsOff}</strong></span>
                  </dd>
                </div>
                <div>
                  <dt>{ui.insightsStatusHealth}</dt>
                  <dd>
                    <StatusPill active tone={healthAttention ? 'attention' : 'healthy'}>
                      {healthAttention ? ui.insightsStatusAttention : ui.insightsStatusHealthy}
                    </StatusPill>
                    {healthProblem ? (
                      <span className="chat-insights-health-detail" title={healthProblem.detail || healthProblem.summary}>
                        <strong>{ui.insightsHealthProblem}:</strong> {healthProblem.summary}
                        {healthProblem.detail ? ` ${healthProblem.detail}` : ''}
                      </span>
                    ) : health.last_error_summary ? (
                      <span className="chat-insights-health-detail" title={health.last_error_summary}>
                        {health.last_error_summary}
                      </span>
                    ) : null}
                    {healthAge ? (
                      <span>
                        {(healthAttention ? ui.insightsStatusLastError : ui.insightsStatusLastActivity)
                          .replace('{age}', healthAge)}
                      </span>
                    ) : null}
                  </dd>
                </div>
              </dl>
            </>
          ) : <p className="chat-insights-empty">{pendingText}</p>}
        </div>
      </details>
    </section>
  );
}
