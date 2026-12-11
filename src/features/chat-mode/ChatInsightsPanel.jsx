import { useEffect, useRef, useState } from 'react';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { AGENT_NOTEPAD_EVENT } from '../../../shared/agent_notepad_contract.js';
import { chatPinScopeFingerprint } from '../../../shared/chat_pin_contract.js';
import { subscribeWorkbenchEvent } from '../workbench-runtime/workbenchEvents.js';
import { pinnedMessageScope } from './pinnedMessageSync.js';
import { canManageJob, canManageParkedTopic, hasDeletionRevision, InsightsManagementDialog, useInsightsManagement } from './InsightsManagement.jsx';
import { WorkzoneManagementDialog, useWorkzoneManagement } from './WorkzoneManagement.jsx';
import { useInsightSections } from './useInsightSections.js';
import { useAgentOverview } from './useAgentOverview.js';

import HashiStatusSection from './HashiStatusSection.jsx';
import {
  parkedTopicRestoreAction,
  schedulerJobActions,
  systemPromptToggleAction,
} from './chatInsightsActions.js';
import {
  insightAgentDisplayName,
  insightMissingText,
  resolveAgentWorkzone,
} from './chatInsightsPolicy.js';


function formatTokens(value) {
  const count = Math.max(0, Number(value) || 0);
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`;
  return String(count);
}


function formatCost(value) {
  return `$${Math.max(0, Number(value) || 0).toFixed(4)}`;
}


function formatJobInterval(value) {
  const seconds = Math.max(0, Number(value) || 0);
  if (!seconds) return '—';
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}


function jobScheduleText(job, ui) {
  if (job.kind === 'heartbeat') {
    return ui.insightsJobEvery.replace('{interval}', formatJobInterval(job.interval_seconds));
  }
  if (job.kind === 'nudge' && !job.schedule) return '';
  return ui.insightsJobSchedule.replace('{schedule}', job.schedule || '—');
}


function jobTimezoneText(job, ui) {
  return job.timezone
    ? ui.insightsJobTimezone.replace('{timezone}', job.timezone)
    : '';
}


function UsagePeriod({ data, label, ui }) {
  if (!data) return null;
  return (
    <article className="chat-insights-usage-card">
      <header>
        <span>{label}</span>
        <strong>{formatTokens(data.total)} {ui.insightsTokens}</strong>
      </header>
      <dl className="chat-insights-token-breakdown">
        <div><dt>{ui.insightsInput}</dt><dd>{formatTokens(data.input)}</dd></div>
        <div><dt>{ui.insightsOutput}</dt><dd>{formatTokens(data.output)}</dd></div>
        {data.thinking > 0 ? (
          <div><dt>{ui.insightsThinking}</dt><dd>{formatTokens(data.thinking)}</dd></div>
        ) : null}
      </dl>
      <footer>
        <span>{data.requests} {ui.insightsRequests}</span>
        <strong>{formatCost(data.cost_usd)}</strong>
      </footer>
    </article>
  );
}


function promptStateLabel(state, ui) {
  if (state === 'on') return ui.insightsOn;
  if (state === 'off') return ui.insightsOff;
  return ui.insightsEmpty;
}


function promptToggleStateLabel(state, ui) {
  if (state === 'on') return ui.insightsPromptStateEnabled || ui.insightsOn;
  if (state === 'off') return ui.insightsPromptStateDisabled || ui.insightsOff;
  return promptStateLabel(state, ui);
}


function jobKindLabel(kind, ui) {
  if (kind === 'heartbeat') return ui.insightsJobHeartbeat;
  if (kind === 'nudge') return ui.insightsJobNudge;
  return ui.insightsJobCron;
}


function jobActionLabel(type, ui) {
  if (type === 'run') return ui.insightsJobRunNow;
  if (type === 'pause') return ui.insightsJobPause;
  return ui.insightsJobManage;
}


function parkedStatusLabel(status, ui) {
  if (status === 'completed') return ui.insightsTopicCompleted;
  if (status === 'scheduled') return ui.insightsTopicScheduled;
  return status;
}


function agentStatusPresentation(value, online, ui) {
  const status = String(value || '').trim().toLowerCase();
  if (status === 'delivery-blocked') {
    return { label: ui.insightsAgentDeliveryBlocked, tone: 'is-blocked' };
  }
  if (status === 'local') {
    return online
      ? { label: ui.insightsAgentOnline, tone: 'is-online' }
      : { label: ui.insightsAgentOffline, tone: 'is-offline' };
  }
  if (status === 'online') return { label: ui.insightsAgentOnline, tone: 'is-online' };
  if (status === 'offline' || status === 'inactive' || !online) {
    return { label: ui.insightsAgentOffline, tone: 'is-offline' };
  }
  return { label: status || ui.insightsAgentOffline, tone: 'is-offline' };
}


export default function ChatInsightsPanel({
  agent,
  connectionId,
  connectionScope = '',
  language,
  onRunCommand,
  refreshMode = 'normal',
  refreshSignal = '',
  onOpenNotepad,
  notepadLabel,
  ui,
  hidden = false,
  panelToggle = null,
  id,
}) {
  const panelRef = useRef(null);
  const noteScope = onOpenNotepad ? pinnedMessageScope(connectionId, agent.id, connectionScope) : null;
  const [noteCount, setNoteCount] = useState(null);
  useEffect(() => {
    if (!noteScope) return;
    const controller = new AbortController();
    const fingerprint = chatPinScopeFingerprint(noteScope);
    let sequence = 0;
    const refresh = async () => {
      const request = ++sequence;
      try {
        const response = await fetch('/api/chat/notepad/' + encodeURIComponent(noteScope) + '/count',
          { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) return;
        const { count } = await response.json();
        if (request === sequence && !controller.signal.aborted && Number.isSafeInteger(count) && count >= 0) {
          setNoteCount({ scope: noteScope, count });
        }
      } catch { /* The button stays available when the count cannot load. */ }
    };
    void refresh();
    const unsubscribe = subscribeWorkbenchEvent([AGENT_NOTEPAD_EVENT, 'canvas.events.reset'], event => {
      try {
        if (event.type === 'canvas.events.reset' || JSON.parse(event.data).surface_id === fingerprint) void refresh();
      } catch { /* Ignore invalid event payloads. */ }
    }, { onOpen: refresh });
    return () => { controller.abort(); unsubscribe(); };
  }, [noteScope]);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [pendingAction, setPendingAction] = useState('');
  const [actionError, setActionError] = useState('');
  const { sections, setSection, error: sectionsSyncError } = useInsightSections({
    connectionId, connectionScope, agentId: agent.id,
  });
  // Collapsed section headers still expose current counts, status and workzone
  // actions, so their owner data remains needed while the panel is visible.
  const { insight, failed } = useAgentOverview({
    agentId: agent.id, connectionId, connectionScope, refreshMode, refreshSignal, refreshVersion,
  });
  const actionScopeRef = useRef('');
  actionScopeRef.current = JSON.stringify([connectionId || '', connectionScope || '', agent.id || '']);

  useEffect(() => {
    setPendingAction('');
    setActionError('');
  }, [agent.id, connectionId, connectionScope]);

  const overviewAgent = insight?.agent;
  const agentId = overviewAgent?.id || agent.id || agent.name;
  const displayName = insightAgentDisplayName(agent, overviewAgent);
  const status = overviewAgent?.status || agent.status || (agent.online ? 'online' : 'offline');
  const online = overviewAgent?.online ?? agent.online;
  const statusPresentation = agentStatusPresentation(status, online, ui);
  const hashiStatus = insight?.hashi_status;
  const usage = insight?.usage;
  const jobs = insight?.jobs;
  const prompts = insight?.system_prompts;
  const parked = insight?.parked_topics;
  const workzone = insight?.workzone;
  const workzones = resolveAgentWorkzone(agent, workzone);
  const hasWorkzone = workzones.length > 0;
  const explicitWorkzone = workzones[0]?.explicit === true;
  const pendingText = failed ? ui.insightsUnavailableValue : ui.insightsLoading;
  const missingText = insightMissingText(insight?.agent ? insight : null, failed, ui);
  const promptCounts = ui.insightsPromptCounts
    .replace('{active}', String(prompts?.active_count ?? 0))
    .replace('{configured}', String(prompts?.configured_count ?? 0))
    .replace('{total}', String(prompts?.total_count ?? 10));
  const jobCounts = ui.insightsJobCounts
    .replace('{active}', String(jobs?.active_count ?? 0))
    .replace('{total}', String(jobs?.configured_count ?? 0));
  const jobSummary = jobs?.available
    ? jobCounts
    : (insight ? ui.insightsUnavailableValue : pendingText);
  const commandAvailable = typeof onRunCommand === 'function';
  // Execution commands (run a job now, restore a parked topic) genuinely need a
  // live Agent runtime; configuration commands (system prompt toggle, nudge
  // pause, manage views) only need a reachable HASHI connection and must not be
  // gated on the Agent's transient online signal.
  const actionAvailable = (action) => (action?.kind === 'execute'
    ? (commandAvailable && online)
    : commandAvailable);
  const management = useInsightsManagement({
    agentId: agent.id, connectionId, connectionScope, language, online,
    refresh: () => setRefreshVersion((value) => value + 1),
  });
  const workzoneManager = useWorkzoneManagement({
    agentId:agent.id, connectionId, connectionScope, language, online,
    workzone, registryState:agent.workzone_state,
    refresh:() => setRefreshVersion((value) => value + 1),
  });
  const jobItems = jobs?.available && Array.isArray(jobs.items) ? jobs.items : [];
  const disabledJobs = jobItems.filter(job => job.enabled !== true);
  const configuredPrompts = (prompts?.slots || []).filter(prompt => ['on', 'off'].includes(prompt.state));
  const canDeleteItems = (items, kind) => items.length > 0 && items.every(item =>
    hasDeletionRevision(item) && (kind !== 'job' || canManageJob(item)));

  const runInsightAction = async (action) => {
    if (!action || !actionAvailable(action) || pendingAction || management.busy) return;
    const scope = actionScopeRef.current;
    setPendingAction(action.key);
    setActionError('');
    try {
      await onRunCommand(agent.id, action.command);
      if (actionScopeRef.current === scope) setRefreshVersion((value) => value + 1);
    } catch {
      if (actionScopeRef.current === scope) {
        setActionError(ui.insightsActionFailed);
        setRefreshVersion((value) => value + 1);
      }
    } finally {
      if (actionScopeRef.current === scope) setPendingAction('');
    }
  };

  return (
    <aside ref={panelRef} id={id} className="chat-insights" aria-labelledby="chat-insights-title" hidden={hidden || undefined}>
      <header className="chat-insights-header">
        <div>
          <span className="chat-insights-eyebrow">{ui.insightsEyebrow}</span>
          <h2 id="chat-insights-title">{displayName}</h2>
          {agentId ? (
            <span className="chat-insights-agent-id" dir="ltr">
              {ui.insightsAgentId}: <code>{agentId}</code>
            </span>
          ) : null}
        </div>
        <div className="chat-insights-header-actions">
          {panelToggle}
          <span className={`chat-insights-status ${statusPresentation.tone}`}>{statusPresentation.label}</span>
          {onOpenNotepad ? <button type="button" className="agent-notepad-entry" data-ui-variant="quiet"
            onClick={event => onOpenNotepad(agent, event.currentTarget)}>
            {notepadLabel}{noteCount?.scope === noteScope && noteCount?.count > 0 ? ` (${noteCount.count})` : ''}
          </button> : null}
        </div>
      </header>

      {failed ? <p className="chat-insights-error" role="status">{ui.insightsUnavailable}</p> : null}
      {actionError ? <p className="chat-insights-error" role="alert">{actionError}</p> : null}
      {management.message ? <p className="chat-insights-error" role="status">{management.message}</p> : null}
      {sectionsSyncError ? <p className="chat-insights-error" role="status">{management.text.sectionSyncFailed}</p> : null}

      <section className="chat-insights-section is-workzone">
        <details className="chat-insights-disclosure" open={Boolean(sections.workzone)}
          onToggle={(event) => setSection('workzone', event.currentTarget.open)}>
          <summary>
            <h3>{ui.insightsWorkzone}</h3>
            {hasWorkzone ? (
              <span className={`chat-insights-workzone-mode ${explicitWorkzone ? 'is-explicit' : 'is-default'}`}>
                {explicitWorkzone ? ui.insightsExplicitWorkzone : ui.insightsDefaultWorkzone}
              </span>
            ) : null}
            {workzoneManager.visible ? <button type="button" data-ui-density="compact" data-ui-variant="secondary"
              disabled={!workzoneManager.available || !workzoneManager.canAdd || workzoneManager.busy}
              onClick={event => { event.preventDefault(); event.stopPropagation(); workzoneManager.open('add'); }}>
              {workzoneManager.text.add}
            </button> : null}
          </summary>
          <div className="chat-insights-disclosure-body">
            {hasWorkzone ? (
              <ul className="chat-insights-list is-workzone">
                {workzones.map((zone) => (
                  <li key={zone.slot_id || zone.path} className={zone.isMain ? 'is-main' : 'is-secondary'}>
                    <div className="chat-insights-workzone-content">
                      {zone.isMain || zone.slot_id ? (
                        <div className="chat-insights-item-heading">
                          <span className={zone.isMain ? 'chat-insights-workzone-kind is-main' : 'chat-insights-workzone-kind'}>
                            {zone.isMain ? ui.insightsMainWorkzone : zone.slot_id}
                          </span>
                          {zone.enabled === false ? <span>{ui.insightsWorkzoneDisabled}</span> : null}
                          {zone.available === false ? <span>{ui.insightsWorkzoneUnavailable}</span> : null}
                        </div>
                      ) : null}
                      <span className="chat-insights-workzone-path" title={zone.path}>{zone.path}</span>
                    </div>
                    {workzoneManager.visible ? <div className="chat-insights-actions">
                      <button type="button" data-ui-density="compact" data-ui-variant="secondary"
                        disabled={!workzoneManager.canEdit(zone) || workzoneManager.busy}
                        aria-label={`${workzoneManager.text.edit}: ${zone.slot_id}`}
                        onClick={() => workzoneManager.open('edit', zone)}>{workzoneManager.text.edit}</button>
                      <button type="button" data-ui-density="compact" data-ui-variant="danger"
                        disabled={!workzoneManager.canEdit(zone) || workzoneManager.busy}
                        aria-label={`${workzoneManager.text.remove}: ${zone.slot_id}`}
                        onClick={() => workzoneManager.open('remove', zone)}>{workzoneManager.text.remove}</button>
                    </div> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="chat-insights-path">
                {!insight ? pendingText : ui.insightsNoWorkzone}
              </p>
            )}
          </div>
        </details>
        {workzone?.pending_activation === true ?
          <p className="chat-insights-path" role="status">{ui.insightsWorkzonePending}</p> : null}
      </section>

      <HashiStatusSection
        language={language}
        open={Boolean(sections.status)}
        onToggle={(event) => setSection('status', event.currentTarget.open)}
        pendingText={hashiStatus?.available === true ? pendingText : missingText}
        status={hashiStatus}
        ui={ui}
      />

      <section className="chat-insights-section is-usage">
        <details className="chat-insights-disclosure" open={Boolean(sections.usage)}
          onToggle={(event) => setSection('usage', event.currentTarget.open)}>
          <summary><h3>{ui.insightsUsage}</h3></summary>
          <div className="chat-insights-disclosure-body">
            {usage?.all_time?.requests > 0 ? (
              <div className="chat-insights-usage-stack">
                {usage.session?.requests > 0 ? (
                  <UsagePeriod data={usage.session} label={ui.insightsSession} ui={ui} />
                ) : null}
                <UsagePeriod data={usage.all_time} label={ui.insightsAllTime} ui={ui} />
                {usage.by_model?.length ? (
                  <details className="chat-insights-models">
                    <summary>{ui.insightsByModel} <span>{usage.by_model.length}</span></summary>
                    <ul>
                      {usage.by_model.map((model) => (
                        <li key={model.model}>
                          <strong title={model.model}>{model.model}</strong>
                          <span>{formatTokens(model.total)} · {formatCost(model.cost_usd)}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </div>
            ) : <p className="chat-insights-empty">{insight?.agent ? ui.insightsNoUsage : pendingText}</p>}
          </div>
        </details>
      </section>

      <section className="chat-insights-section is-jobs">
        <details
          className="chat-insights-disclosure"
          open={Boolean(sections.jobs)}
          onToggle={(event) => setSection('jobs', event.currentTarget.open)}
        >
          <summary>
            <h3>{ui.insightsJobs}</h3>
            <span>{jobSummary}</span>
          </summary>
          <div className="chat-insights-disclosure-body">
            {jobItems.length ? (
              <div className="chat-insights-actions">
                <button type="button" data-ui-density="compact"
                  disabled={!management.available || management.busy || Boolean(pendingAction) || !canDeleteItems(jobItems, 'job')}
                  onClick={() => management.open('job', jobItems)}>{management.text.deleteAll}</button>
                <button type="button" data-ui-density="compact"
                  disabled={!management.available || management.busy || Boolean(pendingAction) || !canDeleteItems(disabledJobs, 'job')}
                  onClick={() => management.open('job', disabledJobs, true)}>{management.text.deleteDisabled}</button>
              </div>
            ) : null}
            {jobItems.some(job => !hasDeletionRevision(job)) ? (
              <p className="chat-insights-empty">{management.text.unavailable}</p>
            ) : null}
            {jobs?.available && jobs.items?.length ? (
              <ul className="chat-insights-list is-jobs">
                {jobs.items.map((job) => {
                  const enabled = job.enabled === true;
                  const label = job.note || job.id;
                  const timezone = jobTimezoneText(job, ui);
                  const schedule = jobScheduleText(job, ui);
                  const actions = schedulerJobActions(job).filter(action => action.type !== 'pause');
                  return (
                    <li key={`${job.kind}:${job.id}`} className={`is-${enabled ? 'on' : 'off'}`}>
                      <div className="chat-insights-item-heading">
                        <span className={`chat-insights-job-kind is-${job.kind}`}>
                          {jobKindLabel(job.kind, ui)}
                        </span>
                        <span className={`chat-insights-state is-${enabled ? 'on' : 'off'}`}>
                          {enabled ? ui.insightsOn : ui.insightsOff}
                        </span>
                      </div>
                      <strong className="chat-insights-job-title" title={label}>{label}</strong>
                      {job.note && job.note !== job.id ? (
                        <span className="chat-insights-job-id">{job.id}</span>
                      ) : null}
                      <div className="chat-insights-job-meta">
                        {schedule ? <span>{schedule}</span> : null}
                        {timezone ? <span>{timezone}</span> : null}
                        {job.action && job.action !== 'enqueue_prompt' ? <span>{job.action}</span> : null}
                      </div>
                      {actions.length || canManageJob(job) ? (
                        <div className="chat-insights-actions">
                          {canManageJob(job) ? (
                            <>
                              <button type="button" data-ui-density="compact"
                                disabled={!management.available || management.busy || Boolean(pendingAction)}
                                aria-label={`${enabled ? management.text.pause : management.text.resume}: ${label}`}
                                onClick={() => void management.toggle(job)}>
                                {enabled ? management.text.pause : management.text.resume}
                              </button>
                              <button type="button" data-ui-density="compact" data-ui-variant="danger"
                                disabled={!management.available || management.busy || Boolean(pendingAction) || !hasDeletionRevision(job)}
                                aria-label={`${management.text.delete}: ${label}`}
                                onClick={() => management.open('job', [job])}>{management.text.delete}</button>
                            </>
                          ) : null}
                          {actions.map((action) => (
                            <button
                              key={action.key}
                              type="button"
                              data-ui-density="compact"
                              data-ui-variant={action.type === 'run' ? 'primary' : 'secondary'}
                              disabled={!actionAvailable(action) || Boolean(pendingAction) || management.busy}
                              aria-busy={pendingAction === action.key}
                              onClick={() => void runInsightAction(action)}
                            >
                              {pendingAction === action.key ? ui.insightsWorking : jobActionLabel(action.type, ui)}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="chat-insights-empty">
                {jobs?.available ? ui.insightsNoJobs : jobSummary}
              </p>
            )}
          </div>
        </details>
      </section>

      <section className="chat-insights-section is-system-prompts">
        <details
          className="chat-insights-disclosure"
          open={Boolean(sections.systemPrompts)}
          onToggle={(event) => setSection('systemPrompts', event.currentTarget.open)}
        >
          <summary>
            <h3>{ui.insightsSystemPrompts}</h3>
            <span>{prompts ? promptCounts : missingText}</span>
          </summary>
          <div className="chat-insights-disclosure-body">
            {configuredPrompts.some(prompt => !hasDeletionRevision(prompt)) ? (
              <p className="chat-insights-empty">{management.text.unavailable}</p>
            ) : null}
            {prompts?.slots?.length ? (
              <ul className="chat-insights-list is-sys">
                {prompts.slots.map((prompt) => {
                  if (prompt.state === 'empty') return null;
                  const action = systemPromptToggleAction(prompt);
                  const actionLabel = action?.targetState === 'on'
                    ? ui.insightsPromptTurnOn
                    : ui.insightsPromptTurnOff;
                  const accessibleLabel = actionLabel.replace('{slot}', String(prompt.slot));
                  return (
                    <li key={prompt.slot} className={`is-${prompt.state}`}>
                      <div className="chat-insights-item-heading">
                        <strong>SYS {prompt.slot}</strong>
                        {action ? (
                          <div className="chat-insights-prompt-toggle">
                            <span
                              className={`chat-insights-prompt-state is-${prompt.state}`}
                              aria-live="polite"
                            >
                              {promptToggleStateLabel(prompt.state, ui)}
                            </span>
                            <button
                              type="button"
                              className={`chat-insights-prompt-switch is-${prompt.state}`}
                              role="switch"
                              disabled={!actionAvailable(action) || Boolean(pendingAction) || management.busy}
                              aria-busy={pendingAction === action.key}
                              aria-checked={prompt.state === 'on'}
                              aria-label={accessibleLabel}
                              title={accessibleLabel}
                              onClick={() => void runInsightAction(action)}
                            >
                              <span className="chat-insights-prompt-switch-track" aria-hidden="true">
                                <span className="chat-insights-prompt-switch-thumb" />
                              </span>
                            </button>
                          </div>
                        ) : (
                          <span className={`chat-insights-state is-${prompt.state}`}>
                            {promptStateLabel(prompt.state, ui)}
                          </span>
                        )}
                      </div>
                      <span>{prompt.preview || ui.insightsEmptySlot}</span>
                      <div className="chat-insights-actions">
                        <button type="button" data-ui-density="compact" data-ui-variant="danger"
                          disabled={!management.available || management.busy || Boolean(pendingAction) || !hasDeletionRevision(prompt)}
                          aria-label={`${management.text.delete}: SYS ${prompt.slot}`}
                          onClick={() => management.open('prompt', [prompt])}>{management.text.delete}</button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : <p className="chat-insights-empty">{missingText}</p>}
            <div className="chat-insights-actions">
              <button type="button" data-ui-density="compact"
                disabled={!commandAvailable || Boolean(pendingAction) || management.busy}
                onClick={() => void runInsightAction({ key: 'prompts:manage', command: '/sys', kind: 'configure' })}>
                {management.text.addOrEditPrompt}
              </button>
              {configuredPrompts.length ? (
                <button type="button" data-ui-density="compact" data-ui-variant="danger"
                  disabled={!management.available || management.busy || Boolean(pendingAction) || !canDeleteItems(configuredPrompts, 'prompt')}
                  onClick={() => management.open('prompt', configuredPrompts)}>{management.text.deleteAll}</button>
              ) : null}
            </div>
          </div>
        </details>
      </section>

      <section className="chat-insights-section is-parked-topics">
        <details
          className="chat-insights-disclosure"
          open={Boolean(sections.parkedTopics)}
          onToggle={(event) => setSection('parkedTopics', event.currentTarget.open)}
        >
          <summary>
            <h3>{ui.insightsParked}</h3>
            <span>{parked ? parked.count : missingText}</span>
          </summary>
          <div className="chat-insights-disclosure-body">
            {parked?.topics?.length ? (
              <ul className="chat-insights-list is-parked">
                {parked.topics.map((topic) => {
                  const followupStatus = String(topic.followup?.status || '').toLowerCase();
                  const status = followupStatus === 'loaded' ? '' : followupStatus;
                  const action = parkedTopicRestoreAction(topic);
                  return (
                    <li key={topic.slot}>
                      <div className="chat-insights-item-heading">
                        <strong>#{topic.slot} {topic.title}</strong>
                        {status ? <span>{parkedStatusLabel(status, ui)}</span> : null}
                      </div>
                      {topic.summary_short ? <span>{topic.summary_short}</span> : null}
                      {action || hasDeletionRevision(topic) ? (
                        <div className="chat-insights-actions">
                          {action ? <button
                            type="button"
                            data-ui-density="compact"
                            data-ui-variant="primary"
                            disabled={!actionAvailable(action) || Boolean(pendingAction) || management.busy}
                            aria-busy={pendingAction === action.key}
                            onClick={() => void runInsightAction(action)}
                          >
                            {pendingAction === action.key ? ui.insightsWorking : ui.insightsRestoreTopic}
                          </button> : null}
                          {hasDeletionRevision(topic) ? <button type="button"
                            data-ui-density="compact" data-ui-variant="danger"
                            disabled={!management.available || management.busy || Boolean(pendingAction) || !canManageParkedTopic(topic)}
                            aria-label={`${management.text.delete}: #${topic.slot} ${topic.title || ''}`}
                            onClick={() => management.open('parked', [topic])}>{management.text.delete}</button> : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : <p className="chat-insights-empty">{parked ? ui.insightsNoneParked : missingText}</p>}
          </div>
        </details>
      </section>
      <InsightsManagementDialog management={management} ui={ui} portalRoot={panelRef.current?.closest('.app')} />
      <WorkzoneManagementDialog management={workzoneManager} portalRoot={panelRef.current?.closest('.app')} />
    </aside>
  );
}
