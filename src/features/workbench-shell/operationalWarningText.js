function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function renderWarning(warning, ui) {
  if (warning?.code === 'agent_telegram_unavailable'
      && Array.isArray(warning.affected_agents)
      && warning.affected_agents.length) {
    const agents = warning.affected_agents.map(text).filter(Boolean).join(', ');
    if (agents) {
      const summary = text(ui?.operationalTelegramUnavailable).replace('{agents}', agents);
      const impact = text(ui?.operationalWarningLocalAvailable);
      return [summary, impact].filter(Boolean).join(' ');
    }
  }
  if (warning?.code === 'remote_catch_up_failed') {
    const summary = text(ui?.operationalRemoteCatchUpFailed)
      || text(warning?.summary)
      || 'Could not confirm that HASHI Remote followed the last restart.';
    const impact = text(ui?.operationalWarningLocalAvailable);
    return [summary, impact].filter(Boolean).join(' ');
  }
  return text(warning?.summary)
    || [text(ui?.operationalWarningGeneric), text(warning?.code)].filter(Boolean).join(': ');
}

export function composeOperationalFooterMessages({
  warnings = [],
  announcements = [],
  ui = {},
  enabled = true,
} = {}) {
  const custom = announcements.map(text).filter(Boolean);
  if (!enabled) return custom;
  const rendered = warnings
    .map(warning => renderWarning(warning, ui))
    .filter(Boolean)
    .map(message => `⚠ ${message}`);
  return [...new Set(rendered), ...custom];
}
