function finiteNonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function voiceOnly(value) {
  return value?.scope === 'voice_media'
    && Array.isArray(value.excludes)
    && value.excludes.includes('backend_text_model');
}

export function formatVoiceCost(cost, estimated = true) {
  const value = finiteNonNegative(cost);
  if (value === null) return '';
  const digits = value < 0.001 ? 5 : value < 0.01 ? 4 : 2;
  return `${estimated ? '≈ ' : ''}US$${value.toFixed(digits)}`;
}

export function phoneVoiceCost(elapsedMs, descriptor, usage = null) {
  if (!voiceOnly(descriptor) || descriptor.meter !== 'session_second') return null;
  const rate = finiteNonNegative(descriptor.usd_per_minute);
  if (rate === null) return null;
  const reportedSeconds = ['billable_seconds', 'session_seconds', 'duration_seconds', 'seconds']
    .map(key => finiteNonNegative(usage?.[key])).find(value => value !== null);
  const seconds = reportedSeconds ?? Math.max(0, Number(elapsedMs) || 0) / 1000;
  const cost = seconds * rate / 60;
  return { cost, estimated: descriptor.estimated !== false || reportedSeconds === undefined,
    label: formatVoiceCost(cost, descriptor.estimated !== false || reportedSeconds === undefined) };
}

export function callVoiceCost(billing) {
  if (!voiceOnly(billing) || billing.currency !== 'USD') return null;
  const cost = finiteNonNegative(billing.cost_usd);
  if (cost === null) return null;
  const estimated = billing.estimated !== false || billing.incomplete === true;
  return { cost, estimated, label: formatVoiceCost(cost, estimated) };
}
