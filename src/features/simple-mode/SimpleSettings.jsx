import { useCallback, useEffect, useRef, useState } from 'react';
import { createBrowserCorrelationId } from '../../browserId.js';
import { browserPageStatus } from './browserPageStatus.js';
import { simpleSettingsText } from './simpleSettingsText.js';
import { simpleRequest } from './simpleUpgradeApi.js';
import MemoryPortability from '../workbench-shell/MemoryPortability.jsx';
function settingsRequestId() {
  return createBrowserCorrelationId('settings');
}

function settingsEnvelope(instanceId, agentId, operation, payload = {}) {
  return {
    type: 'hashi.frontend-settings-operation',
    version: 1,
    request_id: settingsRequestId(),
    target: { instance_id: instanceId, agent_id: agentId },
    operation,
    payload,
  };
}

const CATEGORY_DEFINITIONS = Object.freeze([
  ['assistant-configuration', 'settings_assistant_configuration', 'settings_assistant_configuration_summary'],
  ['captions', 'settings_captions', 'settings_captions_note'],
  ['autonomy-risk', 'settings_autonomy_risk', 'settings_activity_permissions_summary'],
  ['privacy', 'privacy_title', 'privacy_section_intro'],
  ['personalisation', 'settings_personal', 'settings_personal_combined_note'],
  ['browser', 'settings_browser', 'settings_browser_note'],
  ['debug', 'debug_menu_title', 'debug_menu_note_herv3'],
  ['help', 'settings_help_device', 'settings_help_herv3_note'],
]);

export function simpleSettingsPageInfo(locale, page = 'home') {
  const copy = simpleSettingsText(locale);
  if (page === 'home') return { title: copy.t('nav_settings'), summary: copy.t('settings_intro') };
  const definition = CATEGORY_DEFINITIONS.find(([key]) => key === page);
  return definition
    ? { title: copy.t(definition[1]), summary: copy.t(definition[2]) }
    : { title: copy.t('nav_settings'), summary: copy.t('settings_intro') };
}

function UnavailableBadge({ copy }) {
  return <span className="simple-unavailable-badge">{copy.t('workbench_unavailable')}</span>;
}

function SettingsSection({ copy, title, note = '', unavailable = false, children }) {
  return (
    <section className="simple-settings-section">
      <header className="simple-section-heading">
        <div>
          <h3>{copy.t(title)}</h3>
          {note ? <p>{copy.t(note)}</p> : null}
        </div>
        {unavailable ? <UnavailableBadge copy={copy} /> : null}
      </header>
      {children}
    </section>
  );
}

function ControlGrid({ children, wide = false }) {
  return <div className={`simple-control-grid${wide ? ' simple-control-grid-wide' : ''}`}>{children}</div>;
}

function SelectControl({ copy, label, options = [], value, disabled = true, onChange }) {
  return (
    <label className="simple-field">
      <span>{copy.t(label)}</span>
      <select value={value} disabled={disabled} onChange={onChange}>
        {options.map(option => {
          const [optionValue, optionLabel] = Array.isArray(option) ? option : [option, option];
          return <option value={optionValue} key={optionValue}>{copy.t(optionLabel)}</option>;
        })}
      </select>
    </label>
  );
}

function ToggleControl({ copy, label, note = '', checked = false, disabled = true, onChange, title }) {
  return (
    <label className="simple-toggle-row">
      <span className="simple-setting-copy">
        <strong>{copy.t(label)}</strong>
        {note ? <small>{copy.t(note)}</small> : null}
      </span>
      <span className="simple-switch">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={onChange} title={title} />
        <span aria-hidden="true" />
      </span>
    </label>
  );
}

function ActionControl({ copy, label, note = '', actionLabel, disabled = false, onClick, primary = false, title }) {
  return (
    <div className="simple-action-row">
      <span className="simple-setting-copy">
        <strong>{copy.t(label)}</strong>
        {note ? <small>{copy.t(note)}</small> : null}
      </span>
      <div className="simple-action-end">
        {disabled ? <UnavailableBadge copy={copy} /> : null}
        <button type="button" className={primary ? 'simple-primary-action' : ''} disabled={disabled} onClick={onClick} title={title}>
          {copy.t(actionLabel)}
        </button>
      </div>
    </div>
  );
}

function ChoiceCards({ copy, options, value = '', disabled = true, onChange }) {
  return (
    <div className="simple-choice-grid">
      {options.map(([optionValue, title, note]) => (
        <label className={`simple-choice-card${value === optionValue ? ' selected' : ''}`} key={optionValue}>
          <input
            type="radio"
            name={`simple-choice-${title}`}
            checked={value === optionValue}
            disabled={disabled}
            onChange={() => onChange?.(optionValue)}
          />
          <span><strong>{copy.t(title)}</strong>{note ? <small>{copy.t(note)}</small> : null}</span>
        </label>
      ))}
    </div>
  );
}

function CopyNote({ copy, text, strong = false }) {
  if (!text) return null;
  return <p className={strong ? 'simple-copy-note simple-copy-note-strong' : 'simple-copy-note'}>{copy.t(text)}</p>;
}

function SettingsConfirmation({ copy, message, onCancel, onConfirm, busy = false }) {
  const confirmationRef = useRef(null);
  useEffect(() => {
    confirmationRef.current?.focus();
  }, [message]);
  return (
    <div ref={confirmationRef} className="simple-confirm-box" role="alertdialog"
      aria-label={message} tabIndex={-1} onKeyDown={event => {
        if (event.key === 'Escape' && !busy) onCancel();
      }}>
      <p>{message}</p>
      <div className="simple-confirm-actions">
        <button type="button" disabled={busy} onClick={onCancel}>{copy.t('cancel')}</button>
        <button type="button" className="simple-danger-btn" disabled={busy} onClick={onConfirm}>
          {copy.t('workbench_confirm')}
        </button>
      </div>
    </div>
  );
}

function MetricGrid({ copy, items }) {
  return (
    <dl className="simple-device-grid">
      {items.map(([label, value]) => (
        <div key={label}><dt>{copy.t(label)}</dt><dd>{value ?? '\u2014'}</dd></div>
      ))}
    </dl>
  );
}

function hasCommand(commands, name) {
  return commands.some(command => command.name === name);
}

function AssistantPage({ copy, busy, commands, onRunCommand }) {
  const has = name => hasCommand(commands, name);
  return (
    <div className="simple-settings-page-content">
      <div className="simple-page-lede">
        <span>{copy.t('assistant_configuration_eyebrow')}</span>
        <p>{copy.t('assistant_configuration_intro')}</p>
      </div>
      <SettingsSection copy={copy} title="primary_agent_settings_title" note="primary_agent_settings_intro">
        <ActionControl copy={copy} label="primary_agent_model_label" actionLabel="primary_agent_model_apply"
          disabled={!has('model') || busy} onClick={() => onRunCommand('model')} primary />
        <ActionControl copy={copy} label="primary_agent_role_open" actionLabel="primary_agent_role_open"
          disabled={!has('agents') || busy} onClick={() => onRunCommand('agents')} />
      </SettingsSection>

      <SettingsSection copy={copy} title="voice_agent_title" note="voice_agent_intro_v3" unavailable={!has('voice')}>
        <ActionControl copy={copy} label="voice_agent_title" actionLabel="workbench_configure"
          disabled={!has('voice') || busy} onClick={() => onRunCommand('voice')} primary />
      </SettingsSection>

      <SettingsSection copy={copy} title="voice_conversation_model_title" note="voice_conversation_model_intro"
        unavailable={!has('call')}>
        <CopyNote copy={copy} text="voice_model_capabilities_title" strong />
        <CopyNote copy={copy} text="voice_model_capabilities_future" />
        <ActionControl copy={copy} label="voice_conversation_model_title" actionLabel="workbench_configure"
          disabled={!has('call') || busy} onClick={() => onRunCommand('call')} />
      </SettingsSection>

    </div>
  );
}

// Everything on this page acts on the desktop host. A shell that renders a
// control nobody can use is worse than saying what is missing, so the dead
// caption-bar parameter shells and the hearing preset were removed rather than
// greyed out: the in-app caption bar is a separate project.
function AccessibilityPage({
  copy, desktop, native, busy, onDesktopPreference, onDesktopAction,
}) {
  const ready = Boolean(native) && !busy;
  const notificationsOn = desktop?.preferences?.notifications === true;
  // Unknown platform (no desktop bridge yet) is not evidence that Live
  // Captions is missing, so nothing is claimed before the host reports.
  const windowsOnly = desktop?.platform ? desktop.platform !== 'win32' : false;
  const preference = next => { if (ready) onDesktopPreference?.(next); };
  const action = name => { if (ready) onDesktopAction?.(name); };
  return (
    <div className="simple-settings-page-content">
      <div className="simple-page-lede">
        <span>{copy.t('captions_eyebrow')}</span>
        <p>{copy.t('captions_intro')}</p>
      </div>
      <SettingsSection copy={copy} title="captions_notifications_title" note="captions_notifications_note">
        <ToggleControl copy={copy} label="captions_notifications_enabled"
          checked={notificationsOn} disabled={!ready}
          onChange={event => preference({ notifications: event.target.checked })} />
        <ActionControl copy={copy} label="captions_notification_test" actionLabel="captions_notification_send"
          disabled={!ready || !notificationsOn}
          note={notificationsOn ? '' : 'captions_notifications_off_note'}
          onClick={() => action('test-notification')} />
      </SettingsSection>
      <SettingsSection copy={copy} title="captions_windows_title" note="captions_windows_body">
        {windowsOnly ? <CopyNote copy={copy} text="captions_windows_unavailable" /> : null}
        <ActionControl copy={copy} label="captions_windows_open" actionLabel="captions_windows_open_action"
          disabled={!ready || windowsOnly} primary
          title={windowsOnly ? copy.t('captions_windows_unavailable') : undefined}
          onClick={() => action('open-captions')} />
      </SettingsSection>
    </div>
  );
}

function browserTimezoneName() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function ActivityPage({ copy, connections, activeConnection, activeAgentId }) {
  const target = useSettingsTarget(connections, activeConnection, activeAgentId);
  const targetKey = JSON.stringify([
    target.selectedConnectionId, target.context.instance_id, target.selectedAgentId,
  ]);
  const enabled = Boolean(target.connection && target.context.instance_id && target.selectedAgentId);
  const capabilities = target.context.settings;
  const operations = Array.isArray(capabilities?.operations) ? capabilities.operations : [];
  const can = operation => operations.includes(operation);
  const activity = useSettingsRead(
    target.connection, target.context.instance_id, target.selectedAgentId, 'activity',
    enabled && can('activity.scheduler.list'),
  );
  const [kind, setKind] = useState('cron');
  const [taskId, setTaskId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [schedule, setSchedule] = useState('0 9 * * *');
  const [cronTimezone] = useState(browserTimezoneName);
  const permissionRead = useSettingsRead(
    target.connection, target.context.instance_id, target.selectedAgentId, 'permissions',
    enabled && can('permissions.read'),
  );
  const permissionState = permissionRead.data?.permissions;
  const [accessScope, setAccessScope] = useState('');
  const [permissionFeedback, setPermissionFeedback] = useState('');
  useEffect(() => {
    setAccessScope(permissionState?.access_scope || '');
  }, [permissionState?.backend, permissionState?.access_scope]);
  const [interval, setInterval] = useState('60');
  const [exitCondition, setExitCondition] = useState('');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [pendingConfirmation, setPendingConfirmation] = useState(null);
  const jobs = Array.isArray(activity.data?.result?.jobs) ? activity.data.result.jobs : [];

  useEffect(() => {
    setPendingConfirmation(null);
  }, [targetKey]);

  async function mutate(operation, path, method, payload) {
    setSaving(true);
    setFeedback('');
    try {
      const body = settingsEnvelope(
        target.context.instance_id, target.selectedAgentId, operation, payload,
      );
      await simpleRequest(target.connection, path, { method, body: JSON.stringify(body) });
      await activity.reload();
      setFeedback(copy.t('settings_saved'));
      return true;
    } catch (error) {
      setFeedback(copy.t('settings_request_failed', { error: String(error?.message || error) }));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function createJob(event) {
    event.preventDefault();
    if (!can('activity.scheduler.create') || !enabled) return;
    const payload = { kind, task_id: taskId.trim(), prompt: prompt.trim(), enabled: true, action: 'enqueue_prompt' };
    if (kind === 'cron') {
      payload.schedule = schedule.trim();
      payload.timezone = cronTimezone;
    } else if (kind === 'heartbeat') {
      payload.interval_seconds = Math.max(1, Number(interval) || 60);
    } else {
      payload.interval_minutes = Math.max(1, Number(interval) || 60);
      payload.exit_condition = exitCondition.trim();
    }
    const created = await mutate(
      'activity.scheduler.create',
      '/settings/' + encodeURIComponent(target.selectedAgentId) + '/activity',
      'POST',
      payload,
    );
    if (created) {
      setTaskId('');
      setPrompt('');
      setExitCondition('');
    }
  }

  async function toggleJob(item) {
    const jobId = encodeURIComponent(item.job_id);
    await mutate(
      'activity.scheduler.update',
      '/settings/' + encodeURIComponent(target.selectedAgentId) + '/activity/jobs/' + jobId,
      'PATCH',
      { kind: item.kind, enabled: !item.enabled },
    );
  }

  async function saveAccessScope(requestedScope = accessScope, confirmed = false) {
    if (!can('permissions.set_access_scope') || !permissionState || !requestedScope) return;
    const rank = { workspace: 0, project: 1, drive: 2 };
    const expanding = rank[requestedScope] > rank[permissionState.access_scope];
    if (expanding && !confirmed) {
      setPendingConfirmation({ kind: 'permissions', targetKey, scope: requestedScope });
      return;
    }
    setSaving(true);
    setPermissionFeedback('');
    try {
      const body = settingsEnvelope(
        target.context.instance_id, target.selectedAgentId, 'permissions.set_access_scope',
        { backend: permissionState.backend, expected_current_scope: permissionState.access_scope,
          access_scope: requestedScope, confirm_scope_expansion: expanding },
      );
      const saved = await simpleRequest(
        target.connection, '/settings/' + encodeURIComponent(target.selectedAgentId) + '/permissions',
        { method: 'PATCH', body: JSON.stringify(body) },
      );
      setAccessScope(saved.permissions?.access_scope || requestedScope);
      await permissionRead.reload();
      setPermissionFeedback(copy.t('settings_saved'));
    } catch (error) {
      setPermissionFeedback(copy.t('settings_request_failed', {
        error: String(error?.message || error),
      }));
      if (String(error?.message || error).includes('permissions_state_changed')) {
        void permissionRead.reload();
      }
    } finally {
      setSaving(false);
    }
  }

  async function deleteJob(item, confirmed = false) {
    if (!confirmed) {
      setPendingConfirmation({
        kind: 'delete-job', targetKey, jobId: item.job_id, jobKind: item.kind,
      });
      return;
    }
    await mutate(
      'activity.scheduler.delete',
      '/settings/' + encodeURIComponent(target.selectedAgentId) + '/activity/jobs/' + encodeURIComponent(item.job_id),
      'DELETE',
      { kind: item.kind, explicit_user_confirmation: true },
    );
  }

  async function confirmPendingAction() {
    const pending = pendingConfirmation;
    setPendingConfirmation(null);
    if (!pending || pending.targetKey !== targetKey) return;
    if (pending.kind === 'permissions') {
      await saveAccessScope(pending.scope, true);
      return;
    }
    await deleteJob({ job_id: pending.jobId, kind: pending.jobKind }, true);
  }

  return (
    <div className="simple-settings-page-content">
      <div className="simple-page-lede">
        <span>{copy.t('agent_activity_eyebrow')}</span>
        <h3>{copy.t('agent_activity_page_title')}</h3>
        <p>{copy.t('settings_activity_hashi_authority')}</p>
      </div>
      <SettingsTargetPicker
        copy={copy}
        connections={target.connections}
        selectedConnectionId={target.selectedConnectionId}
        onConnectionChange={target.setSelectedConnectionId}
        selectedAgentId={target.selectedAgentId}
        onAgentChange={target.setSelectedAgentId}
        targetContext={target.context}
        disabled={saving || Boolean(pendingConfirmation)}
      />
      <SettingsAuthoritySection copy={copy} settings={capabilities} />
      <SettingsSection copy={copy} title="settings_permissions_scope_title"
        note="settings_permissions_scope_intro" unavailable={!can('permissions.read')}>
        {permissionRead.loading ? <p>{copy.t('settings_target_loading')}</p> : null}
        {permissionRead.error ? <p role="alert">{copy.t('settings_request_failed', { error: permissionRead.error })}</p> : null}
        {permissionState ? (
          <>
            <p>{copy.t('settings_permissions_active_backend', { backend: permissionState.backend })}</p>
            <label className="simple-field">
              <span>{copy.t('settings_permissions_access_scope')}</span>
              <select value={accessScope} onChange={event => setAccessScope(event.target.value)}
                disabled={saving || Boolean(pendingConfirmation) || !can('permissions.set_access_scope')}>
                {(permissionState.supported_access_scopes || []).filter(scope =>
                  ['workspace', 'project', 'drive'].includes(scope)).map(scope => (
                  <option value={scope} key={scope}>
                    {copy.t('settings_permissions_scope_' + scope)}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" disabled={saving || Boolean(pendingConfirmation)
              || !can('permissions.set_access_scope')
              || !accessScope || accessScope === permissionState.access_scope}
              onClick={() => void saveAccessScope()}>
              {copy.t('settings_permissions_save')}
            </button>
            {pendingConfirmation?.kind === 'permissions' ? (
              <SettingsConfirmation copy={copy} busy={saving}
                message={copy.t('settings_permissions_expand_confirm', {
                  current: copy.t('settings_permissions_scope_' + permissionState.access_scope),
                  next: copy.t('settings_permissions_scope_' + pendingConfirmation.scope),
                })}
                onCancel={() => setPendingConfirmation(null)}
                onConfirm={() => void confirmPendingAction()} />
            ) : null}
            {permissionFeedback ? <p role="status">{permissionFeedback}</p> : null}
          </>
        ) : null}
      </SettingsSection>
      <SettingsSection copy={copy} title="settings_activity_jobs_title" note="settings_activity_jobs_intro"
        unavailable={!can('activity.scheduler.list')}>
        {activity.loading ? <p>{copy.t('settings_target_loading')}</p> : null}
        {activity.error ? <p role="alert">{copy.t('settings_request_failed', { error: activity.error })}</p> : null}
        {!activity.loading && !activity.error && jobs.length === 0
          ? <p>{copy.t('settings_activity_no_jobs')}</p>
          : null}
        <div className="simple-settings-job-list">
          {jobs.map(item => {
            const job = item.job || {};
            const summary = job.schedule
              ? `${job.schedule} (${job.timezone || 'UTC'})`
              : (job.interval_seconds
              ? copy.t('settings_activity_interval_seconds', { seconds: job.interval_seconds })
              : job.interval_minutes
                ? copy.t('settings_activity_interval_minutes', { minutes: job.interval_minutes })
                : job.exit_condition || job.note || '');
            return (
              <article className="simple-settings-job" key={item.job_id}>
                <div>
                  <strong>{item.job_id}</strong>
                  <small>{copy.t('settings_activity_kind_' + item.kind)} · {summary}</small>
                  {job.note ? <small>{job.note}</small> : null}
                </div>
                <div className="simple-pill-row">
                  <button type="button" disabled={saving || Boolean(pendingConfirmation)
                    || !can('activity.scheduler.update')}
                    onClick={() => void toggleJob(item)}>
                    {copy.t(item.enabled ? 'settings_activity_pause' : 'settings_activity_resume')}
                  </button>
                  <button type="button" disabled={saving || Boolean(pendingConfirmation)
                    || !can('activity.scheduler.delete')}
                    onClick={() => void deleteJob(item)}>
                    {copy.t('settings_activity_delete')}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
        {pendingConfirmation?.kind === 'delete-job' ? (
          <SettingsConfirmation copy={copy} busy={saving}
            message={copy.t('settings_activity_delete_confirm', {
              task: pendingConfirmation.jobId,
            })}
            onCancel={() => setPendingConfirmation(null)}
            onConfirm={() => void confirmPendingAction()} />
        ) : null}
      </SettingsSection>
      <SettingsSection copy={copy} title="settings_activity_create_title" note="settings_activity_create_note"
        unavailable={!can('activity.scheduler.create')}>
        <form onSubmit={createJob}>
          <ControlGrid>
            <label className="simple-field">
              <span>{copy.t('settings_activity_kind')}</span>
              <select value={kind} onChange={event => setKind(event.target.value)}>
                <option value="cron">{copy.t('settings_activity_kind_cron')}</option>
                <option value="heartbeat">{copy.t('settings_activity_kind_heartbeat')}</option>
                <option value="nudge">{copy.t('settings_activity_kind_nudge')}</option>
              </select>
            </label>
            <label className="simple-field">
              <span>{copy.t('settings_activity_task_id')}</span>
              <input value={taskId} onChange={event => setTaskId(event.target.value)} />
            </label>
            {kind === 'cron' ? (
              <label className="simple-field">
                <span>{copy.t('settings_activity_schedule')} ({cronTimezone})</span>
                <input value={schedule} onChange={event => setSchedule(event.target.value)} required />
              </label>
            ) : (
              <label className="simple-field">
                <span>{copy.t(kind === 'heartbeat'
                  ? 'settings_activity_interval_seconds_input'
                  : 'settings_activity_interval')}</span>
                <input type="number" min="1" value={interval}
                  onChange={event => setInterval(event.target.value)} required />
              </label>
            )}
            {kind === 'nudge' ? (
              <label className="simple-field">
                <span>{copy.t('settings_activity_exit_condition')}</span>
                <input value={exitCondition} onChange={event => setExitCondition(event.target.value)} required />
              </label>
            ) : null}
            <label className="simple-field simple-field-wide">
              <span>{copy.t('settings_activity_prompt')}</span>
              <textarea rows={3} value={prompt} onChange={event => setPrompt(event.target.value)}
                required={kind !== 'nudge'} />
              {kind === 'nudge' ? <small>{copy.t('settings_activity_nudge_prompt_optional')}</small> : null}
            </label>
          </ControlGrid>
          <button type="submit" disabled={saving || Boolean(pendingConfirmation)
            || !enabled || !can('activity.scheduler.create')}>
            {copy.t('settings_activity_create')}
          </button>
        </form>
        {feedback ? <p role="status">{feedback}</p> : null}
      </SettingsSection>
    </div>
  );
}
function PrivacyPage({ copy, connections, activeConnection, activeAgentId }) {
  const target = useSettingsTarget(connections, activeConnection, activeAgentId);
  const targetKey = JSON.stringify([
    target.selectedConnectionId, target.context.instance_id, target.selectedAgentId,
  ]);
  const enabled = Boolean(target.connection && target.context.instance_id && target.selectedAgentId);
  const operations = Array.isArray(target.context.settings?.operations)
    ? target.context.settings.operations : [];
  const canRead = operations.includes('privacy.read');
  const canWrite = operations.includes('privacy.set_level');
  const privacyRead = useSettingsRead(
    target.connection, target.context.instance_id, target.selectedAgentId, 'privacy',
    enabled && canRead,
  );
  const privacy = privacyRead.data?.privacy;
  const supported = Array.isArray(privacy?.supported_levels)
    ? privacy.supported_levels.filter(level => [0, 1, 2].includes(level)) : [];
  const [selectedLevel, setSelectedLevel] = useState('');
  const [acceptLevelTwoRisk, setAcceptLevelTwoRisk] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [pendingConfirmation, setPendingConfirmation] = useState(null);

  useEffect(() => {
    if (!privacy) {
      setSelectedLevel('');
      setAcceptLevelTwoRisk(false);
      return;
    }
    setSelectedLevel(String(privacy.current_level));
    setAcceptLevelTwoRisk(false);
    setPendingConfirmation(null);
  }, [targetKey, privacy?.current_level]);

  async function applyPrivacy(event, requestedLevel = selectedLevel, confirmed = false) {
    event?.preventDefault();
    if (!privacy || !canWrite || !enabled) return;
    const level = Number(requestedLevel);
    if (!supported.includes(level) || level === privacy.current_level) return;
    if (level < privacy.current_level && !confirmed) {
      setPendingConfirmation({ targetKey, level });
      return;
    }
    if (level === 2 && privacy.current_level < 2 && !acceptLevelTwoRisk) return;
    setSaving(true);
    setFeedback('');
    try {
      const envelope = settingsEnvelope(
        target.context.instance_id,
        target.selectedAgentId,
        'privacy.set_level',
        {
          level,
          expected_current_level: privacy.current_level,
          confirm_downgrade: level < privacy.current_level,
          accept_level_two_risk: acceptLevelTwoRisk,
        },
      );
      await simpleRequest(
        target.connection,
        '/settings/' + encodeURIComponent(target.selectedAgentId) + '/privacy',
        { method: 'PATCH', body: JSON.stringify(envelope) },
      );
      await privacyRead.reload();
      setFeedback(copy.t('settings_saved'));
    } catch (error) {
      setFeedback(copy.t('settings_request_failed', { error: String(error?.message || error) }));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="simple-settings-page-content">
      <div className="simple-page-lede">
        <p>{copy.t('settings_privacy_hashi_authority')}</p>
      </div>
      <SettingsTargetPicker
        copy={copy}
        connections={target.connections}
        selectedConnectionId={target.selectedConnectionId}
        onConnectionChange={target.setSelectedConnectionId}
        selectedAgentId={target.selectedAgentId}
        onAgentChange={target.setSelectedAgentId}
        targetContext={target.context}
        disabled={saving || Boolean(pendingConfirmation)}
      />
      <SettingsAuthoritySection copy={copy} settings={target.context.settings} />
      <SettingsSection copy={copy} title="privacy_live_title" note="privacy_live_intro"
        unavailable={!privacy || !canRead}>
        {privacyRead.loading ? <p>{copy.t('settings_target_loading')}</p> : null}
        {privacyRead.error ? <p role="alert">{copy.t('settings_request_failed', { error: privacyRead.error })}</p> : null}
        {privacy ? (
          <>
            <div className="simple-inline-status">
              <span>{copy.t('settings_privacy_current')}</span>
              <strong>{copy.t('settings_privacy_level_' + privacy.current_level)}</strong>
            </div>
            <p>{copy.t('settings_privacy_backend', { backend: privacy.backend })}</p>
            <form onSubmit={applyPrivacy}>
              <label className="simple-field">
                <span>{copy.t('settings_privacy_select_level')}</span>
                <select value={selectedLevel} onChange={event => {
                  setSelectedLevel(event.target.value);
                  setAcceptLevelTwoRisk(false);
                }} disabled={!canWrite || saving || Boolean(pendingConfirmation)}>
                  {supported.map(level => (
                    <option value={String(level)} key={level}>
                      {copy.t('settings_privacy_level_' + level)}
                    </option>
                  ))}
                </select>
              </label>
              {Number(selectedLevel) === 2 && privacy.current_level < 2 ? (
                <label className="simple-toggle-row">
                  <span className="simple-setting-copy">
                    <strong>{copy.t('settings_privacy_accept_level_two')}</strong>
                  </span>
                  <span className="simple-switch">
                    <input type="checkbox" checked={acceptLevelTwoRisk}
                      onChange={event => setAcceptLevelTwoRisk(event.target.checked)} />
                    <span aria-hidden="true" />
                  </span>
                </label>
              ) : null}
              <button type="submit" disabled={!canWrite || saving || Boolean(pendingConfirmation)
                || !supported.includes(Number(selectedLevel))
                || Number(selectedLevel) === privacy.current_level
                || (Number(selectedLevel) === 2 && privacy.current_level < 2 && !acceptLevelTwoRisk)}>
                {copy.t('settings_privacy_apply')}
              </button>
            </form>
            {pendingConfirmation ? (
              <SettingsConfirmation copy={copy} busy={saving}
                message={copy.t('settings_privacy_confirm_downgrade')}
                onCancel={() => setPendingConfirmation(null)}
                onConfirm={() => {
                  const pending = pendingConfirmation;
                  setPendingConfirmation(null);
                  if (pending.targetKey === targetKey) {
                    void applyPrivacy(null, pending.level, true);
                  }
                }} />
            ) : null}
          </>
        ) : null}
        {feedback ? <p role="status">{feedback}</p> : null}
      </SettingsSection>
    </div>
  );
}
function PersonalisationPage({ copy, theme, onThemeChange, language, onLanguageChange }) {
  return (
    <div className="simple-settings-page-content">
      <SettingsSection copy={copy} title="theme_title" note="theme_intro">
        <span className="simple-eyebrow">{copy.t('theme_eyebrow')}</span>
        <span className="sr-only">{copy.t('theme_options_legend')}</span>
        <ChoiceCards copy={copy} value={theme} disabled={!onThemeChange} onChange={onThemeChange} options={[
          ['bright', 'theme_bright', 'theme_bright_note'],
          ['dark', 'theme_dark', 'theme_dark_note'],
          ['cli', 'theme_cli', 'theme_cli_note'],
        ]} />
      </SettingsSection>
      <SettingsSection copy={copy} title="language_title" note="language_intro">
        <span className="simple-eyebrow">{copy.t('language_eyebrow')}</span>
        <SelectControl copy={copy} label="language_label" value={language || 'en'} disabled={!onLanguageChange}
          onChange={event => onLanguageChange?.(event.target.value)} options={[
            ['system', 'language_system'],
            ['en', 'language_english'], ['ja', 'language_japanese'],
            ['zh-CN', 'language_chinese_simplified'], ['zh-TW', 'language_chinese_traditional'],
            ['ko', 'language_korean'], ['de', 'language_german'], ['fr', 'language_french'],
            ['ru', 'language_russian'], ['ar', 'language_arabic'],
          ]} />
      </SettingsSection>
    </div>
  );
}

function BrowserPage({ copy, busy, desktop, browserUnavailableReason, onOpenBrowser, onDesktopAction }) {
  const status = browserPageStatus(desktop);
  const needsWorker = status.action === 'configure-worker';
  return (
    <div className="simple-settings-page-content">
      <div className="simple-page-lede"><span>{copy.t('browser_settings_eyebrow')}</span></div>
      <SettingsSection copy={copy} title="browser_settings_title" note="browser_settings_intro">
        <MetricGrid copy={copy} items={[
          ['browser_settings_access', status.available ? copy.t('workbench_available') : copy.t('workbench_unavailable')],
          ['browser_settings_window', copy.t(status.windowStatus)],
          ['browser_settings_bridge', copy.t(status.bridgeStatus)],
          ['browser_settings_agent', copy.t(status.agentStatus)],
        ]} />
        <ActionControl copy={copy} label="browser_open" actionLabel="browser_open"
          disabled={!status.available || busy} title={!status.available ? browserUnavailableReason : undefined}
          onClick={onOpenBrowser} primary={!needsWorker} />
        {needsWorker ? (
          <ActionControl copy={copy} label="workbench_browser_worker" note="workbench_browser_worker_note"
            actionLabel="workbench_configure" disabled={busy || !onDesktopAction}
            title={status.detail || undefined}
            onClick={() => onDesktopAction?.('configure-worker')} primary />
        ) : null}
      </SettingsSection>
    </div>
  );
}

function HelpPage({
  copy, desktop, native, connectionLabel, debugVisible, onDebugVisibleChange, busy, onRefresh,
}) {
  return (
    <div className="simple-settings-page-content">
      <div className="simple-page-lede">
        <span>{copy.t('help_herv3_eyebrow')}</span>
        <p>{copy.t('help_herv3_intro')}</p>
      </div>
      <SettingsSection copy={copy} title="status_title" note="device_status_intro">
        <span className="simple-eyebrow">{copy.t('device_status_eyebrow')}</span>
        <MetricGrid copy={copy} items={[
          ['device_status_services', connectionLabel || copy.t('workbench_device_unavailable')],
          ['device_status_internet', connectionLabel ? copy.t('workbench_device_ready') : copy.t('workbench_device_unavailable')],
          ['device_status_hardware', desktop?.hardware?.name || '—'],
          ['device_status_cpu', desktop?.hardware?.cpu || '—'],
          ['device_status_memory', desktop?.hardware?.memory || '—'],
          ['device_status_graphics', desktop?.hardware?.graphics || '—'],
          ['device_status_software', desktop?.components?.status || '—'],
          ['device_status_os', desktop?.system?.os || '—'],
          ['device_status_architecture', desktop?.system?.architecture || '—'],
          ['device_status_shell_version', desktop?.version || '—'],
          ['device_status_uptime', desktop?.system?.uptime || '—'],
        ]} />
        <button type="button" disabled={busy || !onRefresh} onClick={onRefresh}>{copy.t('btn_refresh')}</button>
      </SettingsSection>
      {/* Only a desktop shell has a tray. In the browser build there is no host
          and nothing keeps running after the tab closes, so a row saying the app
          is "always on" and can be left from the tray would describe a program
          the person is not running. The host's own bridge (globalThis.hashiDesktop)
          decides, which is the same signal every other control on this page uses. */}
      {native ? (
        <SettingsSection copy={copy} title="workbench_desktop_app" note="workbench_keep_running_note">
          {/* The desktop host is resident by design: closing the window only hides
              it and leaving is an explicit tray action, whatever the renderer asks
              for (policy.cjs pins keepRunning). A switch that could never keep its
              promise would be worse than saying what the host enforces, so this row
              reports the state; the note above explains both ways out: hiding the
              window, and leaving from the tray menu. */}
          <div className="simple-inline-status">
            <span>{copy.t('workbench_keep_running')}</span>
            <strong>{copy.t('workbench_keep_running_state')}</strong>
          </div>
        </SettingsSection>
      ) : null}
      <SettingsSection copy={copy} title="debug_menu_control_title" note="debug_menu_control_note">
        <ToggleControl copy={copy} label="debug_menu_show" checked={debugVisible} disabled={false}
          onChange={event => onDebugVisibleChange(event.target.checked)} />
      </SettingsSection>
    </div>
  );
}

function DebugPage({ copy, busy, native, onDesktopAction, confirmAction, onConfirmAction }) {
  const confirmText = confirmAction === 'restart-desktop'
    ? copy.t('workbench_confirm_restart')
    : copy.t('workbench_confirm_quit');
  return (
    <div className="simple-settings-page-content">
      <div className="simple-page-lede">
        <span>{copy.t('debug_herv3_eyebrow')}</span>
        <p>{copy.t('debug_intro_herv3')}</p>
      </div>
      <SettingsSection copy={copy} title="debug_runtime_status" note="debug_runtime_intro">
        <MetricGrid copy={copy} items={[
          ['debug_status_host', native ? copy.t('workbench_device_ready') : copy.t('workbench_device_unavailable')],
        ]} />
      </SettingsSection>
      <SettingsSection copy={copy} title="debug_diagnostics_title" note="debug_diagnostics_intro">
        <div className="simple-settings-action-grid">
          <button type="button" disabled={!native || busy} onClick={() => onDesktopAction('open-logs')}>{copy.t('debug_open_logs')}</button>
          <button type="button" disabled={!native || busy} onClick={() => onDesktopAction('copy-diagnostics')}>{copy.t('debug_copy_diagnostics')}</button>
        </div>
      </SettingsSection>
      <SettingsSection copy={copy} title="debug_desktop_recovery_title" note="debug_desktop_recovery_intro">
        {confirmAction ? (
          <SettingsConfirmation copy={copy} busy={busy} message={confirmText}
            onCancel={() => onConfirmAction(null)} onConfirm={() => {
              const action = confirmAction;
              onConfirmAction(null);
              onDesktopAction(action);
            }} />
        ) : (
          <div className="simple-settings-action-grid">
            <button type="button" disabled={!native || busy} onClick={() => onDesktopAction('reload-interface')}>{copy.t('debug_reload_interface')}</button>
            <button type="button" disabled={!native || busy} onClick={() => onConfirmAction('restart-desktop')}>{copy.t('debug_restart_desktop')}</button>
            <button type="button" className="simple-danger-btn" disabled={!native || busy} onClick={() => onConfirmAction('quit')}>{copy.t('workbench_quit_desktop')}</button>
          </div>
        )}
      </SettingsSection>
      <SettingsSection copy={copy} title="workbench_browser_worker" note="workbench_browser_worker_note">
        <ActionControl copy={copy} label="workbench_browser_worker" actionLabel="workbench_configure" disabled={!native || busy}
          onClick={() => onDesktopAction('configure-worker')} />
      </SettingsSection>
    </div>
  );
}

function SettingsHome({ copy, debugVisible, onPageChange }) {
  return (
    <div className="simple-settings-grid">
      {CATEGORY_DEFINITIONS.filter(([key]) => key !== 'debug' || debugVisible).map(([key, title, summary]) => (
        <button type="button" className="simple-settings-link" key={key} onClick={() => onPageChange(key)}>
          <span className="simple-settings-link-heading"><strong>{copy.t(title)}</strong></span>
          <span>{copy.t(summary)}</span>
        </button>
      ))}
    </div>
  );
}

export default function SimpleSettings({
  locale,
  page,
  onPageChange,
  busy,
  native,
  desktop,
  browserUnavailableReason,
  connectionLabel,
  connections = [],
  activeConnection,
  agentId,
  memoryAgents,

  commands = [],
  onRunCommand,
  onOpenBrowser,
  onDesktopPreference,
  onDesktopAction,
  onRefreshDesktop,
  theme,
  onThemeChange,
  language,
  onLanguageChange,
  debugVisible,
  onDebugVisibleChange,
  confirmAction,
  onConfirmAction,
}) {
  const copy = simpleSettingsText(locale);
  const pageProps = { copy, busy, commands, onRunCommand };
  let content;
  if (page === 'home') content = <SettingsHome copy={copy} debugVisible={debugVisible} onPageChange={onPageChange} />;
  else if (page === 'assistant-configuration') content = <AssistantPage {...pageProps} />;
  else if (page === 'captions') {
    content = (
      <AccessibilityPage copy={copy} desktop={desktop} native={native} busy={busy}
        onDesktopPreference={onDesktopPreference} onDesktopAction={onDesktopAction} />
    );
  }
  else if (page === 'autonomy-risk') content = <ActivityPage copy={copy} connections={connections} activeConnection={activeConnection} activeAgentId={agentId} />;
  else if (page === 'privacy') content = <>
    {memoryAgents ? <MemoryPortability language={locale} agents={memoryAgents} activeAgentId={agentId}
      connectionId={activeConnection?.id} connectionScope={activeConnection?.remote_url}
      instanceLabel={connectionLabel} disabled={busy} /> : null}
    <PrivacyPage copy={copy} connections={connections} activeConnection={activeConnection} activeAgentId={agentId} />
  </>;

  else if (page === 'personalisation') content = <PersonalisationPage copy={copy} theme={theme} onThemeChange={onThemeChange} language={language} onLanguageChange={onLanguageChange} />;
  else if (page === 'browser') content = <BrowserPage copy={copy} busy={busy} desktop={desktop} browserUnavailableReason={browserUnavailableReason} onOpenBrowser={onOpenBrowser} onDesktopAction={onDesktopAction} />;
  else if (page === 'help') content = <HelpPage copy={copy} desktop={desktop} native={native} connectionLabel={connectionLabel} debugVisible={debugVisible} onDebugVisibleChange={onDebugVisibleChange} busy={busy} onRefresh={onRefreshDesktop} />;
  else if (page === 'debug') content = <DebugPage {...pageProps} native={native} onDesktopAction={onDesktopAction} confirmAction={confirmAction} onConfirmAction={onConfirmAction} />;
  else content = <SettingsHome copy={copy} debugVisible={debugVisible} onPageChange={onPageChange} />;

  return (
    <>
      {content}
    </>
  );
}
function useSettingsRead(connection, instanceId, agentId, section, enabled) {
  const sequence = useRef(0);
  const requestKey = [connection?.id, connection?.remote_url, connection?.authorization_namespace,
    connection?.authenticated_instance_id, connection?.connection_epoch, instanceId, agentId, section].join('|');
  const [state, setState] = useState({ key: '', loading: false, data: null, error: '' });
  const load = useCallback(async () => {
    const current = ++sequence.current;
    if (!enabled || !connection?.id || (section !== 'context' && (!instanceId || !agentId))) {
      setState({ key: requestKey, loading: false, data: null, error: '' });
      return null;
    }
    setState({ key: requestKey, loading: true, data: null, error: '' });
    try {
      const suffix = section === 'context'
        ? ''
        : '?' + new URLSearchParams({ instance_id: instanceId }).toString();
      const data = await simpleRequest(
        connection,
        section === 'context'
          ? '/settings/context'
          : '/settings/' + encodeURIComponent(agentId) + '/' + section + suffix,
      );
      if (current === sequence.current) setState({ key: requestKey, loading: false, data, error: '' });
      return data;
    } catch (error) {
      if (current === sequence.current) {
        setState({ key: requestKey, loading: false, data: null, error: String(error?.message || error) });
      }
      return null;
    }
  }, [connection?.id, connection?.remote_url, connection?.authorization_namespace,
    connection?.authenticated_instance_id, connection?.connection_epoch,
    instanceId, agentId, section, enabled, requestKey]);
  useEffect(() => {
    void load();
    return () => { sequence.current += 1; };
  }, [load]);
  const matches = state.key === requestKey;
  return {
    loading: matches ? state.loading : Boolean(enabled),
    data: matches ? state.data : null,
    error: matches ? state.error : '',
    reload: load,
  };
}

function useSettingsTarget(connections, activeConnection, activeAgentId) {
  const availableConnections = Array.isArray(connections) ? connections : [];
  const [selectedConnectionId, setSelectedConnectionId] = useState(activeConnection?.id || '');
  useEffect(() => {
    if (availableConnections.some(item => item.id === selectedConnectionId)) return;
    setSelectedConnectionId(activeConnection?.id || availableConnections[0]?.id || '');
  }, [availableConnections, activeConnection?.id, selectedConnectionId]);
  const connection = availableConnections.find(item => item.id === selectedConnectionId)
    || (activeConnection?.id === selectedConnectionId ? activeConnection : null);
  const context = useSettingsRead(connection, '', '', 'context', Boolean(connection));
  const agents = Array.isArray(context.data?.agents) ? context.data.agents : [];
  const [selectedAgentId, setSelectedAgentId] = useState(activeAgentId || '');
  useEffect(() => {
    if (agents.some(item => item.agent_id === selectedAgentId)) return;
    const preferred = agents.find(item => item.agent_id === activeAgentId)?.agent_id;
    setSelectedAgentId(preferred || agents[0]?.agent_id || '');
  }, [context.data?.instance_id, context.data?.agents, activeAgentId, selectedAgentId]);
  return {
    connections: availableConnections,
    selectedConnectionId,
    setSelectedConnectionId,
    connection,
    selectedAgentId,
    setSelectedAgentId,
    context: {
      ...context,
      instance_id: context.data?.instance_id || '',
      agents,
      settings: context.data?.settings || null,
    },
  };
}
function SettingsTargetPicker({
  copy, connections, selectedConnectionId, onConnectionChange, selectedAgentId, onAgentChange,
  targetContext, disabled = false,
}) {
  const agents = Array.isArray(targetContext?.agents) ? targetContext.agents : [];
  return (
    <SettingsSection copy={copy} title="settings_target_title" note="settings_target_intro">
      <ControlGrid>
        <label className="simple-field">
          <span>{copy.t('settings_target_instance')}</span>
          <select value={selectedConnectionId} onChange={event => onConnectionChange(event.target.value)}
            disabled={disabled || !connections.length}>
            {connections.map(item => (
              <option value={item.id} key={item.id}>
                {item.label || item.name || item.remote_url || item.id}
              </option>
            ))}
          </select>
        </label>
        <label className="simple-field">
          <span>{copy.t('settings_target_agent')}</span>
          <select value={selectedAgentId} onChange={event => onAgentChange(event.target.value)}
            disabled={disabled || !agents.length || targetContext?.loading}>
            {agents.map(item => (
              <option value={item.agent_id} key={item.agent_id}>
                {item.display_name || item.agent_id}
              </option>
            ))}
          </select>
        </label>
      </ControlGrid>
      <small className="simple-settings-target-state">
        {targetContext?.loading
          ? copy.t('settings_target_loading')
          : targetContext?.error
            ? copy.t('settings_target_unavailable')
            : targetContext?.instance_id
              ? copy.t('settings_target_connected', { instance: targetContext.instance_id })
              : copy.t('settings_target_unavailable')}
      </small>
    </SettingsSection>
  );
}

const SETTINGS_OPERATION_LABELS = Object.freeze({
  'privacy.read': 'settings_permission_privacy_read',
  'privacy.set_level': 'settings_permission_privacy_write',
  'permissions.read': 'settings_permission_scope_read',
  'permissions.set_access_scope': 'settings_permission_scope_write',
  'activity.scheduler.list': 'settings_permission_activity_read',
  'activity.scheduler.create': 'settings_permission_activity_create',
  'activity.scheduler.update': 'settings_permission_activity_update',
  'activity.scheduler.delete': 'settings_permission_activity_delete',
});

function SettingsAuthoritySection({ copy, settings }) {
  const operations = Array.isArray(settings?.operations) ? settings.operations : [];
  return (
    <SettingsSection copy={copy} title="settings_authority_title" note="settings_authority_intro"
      unavailable={!operations.length}>
      <div className="simple-pill-row">
        {operations.map(operation => SETTINGS_OPERATION_LABELS[operation]
          ? <span className="simple-unavailable-badge" key={operation}>
            {copy.t(SETTINGS_OPERATION_LABELS[operation])}
          </span>
          : null)}
      </div>
      <CopyNote copy={copy} text="settings_authority_no_ladder" />
    </SettingsSection>
  );
}
