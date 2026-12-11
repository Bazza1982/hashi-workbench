const SYSTEM_PROMPT_SLOTS = /^(?:[1-9]|10)$/u;
const JOB_ID = /^\S+$/u;


export function systemPromptToggleAction(prompt) {
  const slot = String(prompt?.slot ?? '').trim();
  const state = String(prompt?.state || '').trim().toLowerCase();
  if (!SYSTEM_PROMPT_SLOTS.test(slot) || !['on', 'off'].includes(state)) return null;
  const targetState = state === 'on' ? 'off' : 'on';
  return {
    key: `sys:${slot}`,
    command: `/sys ${slot} ${targetState}`,
    targetState,
    kind: 'configure',
  };
}


export function parkedTopicRestoreAction(topic) {
  const slot = Number(topic?.slot);
  if (!Number.isSafeInteger(slot) || slot < 1) return null;
  return { key: `parked:${slot}`, command: `/load ${slot}`, kind: 'execute' };
}


export function schedulerJobActions(job) {
  const kind = String(job?.kind || '').trim().toLowerCase();
  const id = String(job?.id || '').trim();
  if (!['cron', 'heartbeat', 'nudge'].includes(kind) || !JOB_ID.test(id)) return [];
  const prefix = `job:${kind}:${id}`;
  if (kind === 'nudge') {
    return [
      ...(job?.enabled === true ? [{
        type: 'pause', key: `${prefix}:pause`, command: `/nudge stop ${id}`, kind: 'configure',
      }] : []),
      { type: 'manage', key: `${prefix}:manage`, command: '/nudge list', kind: 'configure' },
    ];
  }
  return [
    { type: 'run', key: `${prefix}:run`, command: `/${kind} run ${id}`, kind: 'execute' },
    { type: 'manage', key: `${prefix}:manage`, command: '/jobs', kind: 'configure' },
  ];
}
