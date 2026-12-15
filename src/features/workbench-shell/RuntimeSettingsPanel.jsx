import { getSystemSettingsText } from './systemSettingsText.js';
import {
  useRuntimeSettings,
  classifyRuntimeSettingsFailure,
  buildUpdates,
} from './runtimeSettingsApi.js';

/**
 * Schema-driven Runtime Settings panel (HASHI PR #460).
 *
 * Every group and field is rendered from the GET /api/runtime-settings
 * snapshot - this component knows nothing about individual setting keys, so
 * new backend settings appear here without any frontend change.
 */

function pickLocalized(item, language) {
  if (!item) return '';
  const zhValue = typeof item.label_zh === 'string' ? item.label_zh.trim() : '';
  const enValue = typeof item.label_en === 'string' ? item.label_en.trim() : '';
  return String(language).startsWith('zh') ? (zhValue || enValue) : (enValue || zhValue);
}

function formatValue(setting, value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return String(value ?? '');
  if (setting?.type === 'int') return String(Math.round(numeric));
  return String(Number(numeric.toFixed(6)));
}

function rangeHint(setting, language) {
  if (!setting || !Number.isFinite(Number(setting.min)) || !Number.isFinite(Number(setting.max))) return '';
  const unit = String(setting.unit || '');
  const separator = language === 'zh' ? '～' : '–';
  return `${setting.min}${separator}${setting.max}${unit ? ` ${unit}` : ''}`;
}

function stepFor(setting) {
  return setting?.type === 'int' ? 1 : 'any';
}

function groupLabel(group, language, fallbackId) {
  return pickLocalized(group, language) || fallbackId;
}

export function RuntimeSettingsPanel({ connectionId = '', language = 'zh-CN', transport }) {
  const text = getSystemSettingsText(language);
  const settings = useRuntimeSettings({ enabled: Boolean(connectionId), transport });
  const { snapshot, drafts, loading, pending, result, revision } = settings;

  if (!connectionId) {
    return (
      <div className="system-settings-runtime-settings is-empty">
        <p className="system-settings-hint">{text.runtimeSettingsNoConnection}</p>
      </div>
    );
  }

  if (loading && !snapshot) {
    return (
      <div className="system-settings-runtime-settings">
        <p className="system-settings-hint" role="status">{text.runtimeSettingsLoading}</p>
      </div>
    );
  }

  if (!snapshot) {
    // A failed load never produced a snapshot, so classify the failure kind
    // directly instead of round-tripping through a status that may be absent.
    const kind = result?.kind || classifyRuntimeSettingsFailure({ status: Number(result?.status ?? 0) });
    const message = kind === 'unsupported'
      ? text.runtimeSettingsUnsupported
      : kind === 'unauthorized'
        ? text.runtimeSettingsUnauthorized
        : kind === 'unavailable'
          ? text.runtimeSettingsUnavailable
          : text.runtimeSettingsReadFailed;
    return (
      <div className="system-settings-runtime-settings is-error" role="status">
        <p className="system-settings-hint is-error">{message}</p>
        <button type="button" className="system-settings-secondary" onClick={settings.refresh}>
          {text.settingsRetry}
        </button>
      </div>
    );
  }

  const groups = Array.isArray(snapshot.groups) ? snapshot.groups : [];
  const allSettings = Array.isArray(snapshot.settings) ? snapshot.settings : [];
  const dirty = new Set();
  for (const [key, raw] of Object.entries(drafts)) {
    const setting = allSettings.find((item) => item.key === key);
    const value = Number(raw);
    if (setting && Number.isFinite(value) && Math.abs(value - Number(setting.value)) > 1e-9) dirty.add(key);
  }

  return (
    <div className="system-settings-runtime-settings" data-testid="runtime-settings-panel">
      <header className="system-settings-section-header">
        <h4 className="system-settings-section-title">{text.runtimeSettingsTitle}</h4>
        <p className="system-settings-hint">{text.runtimeSettingsHint}</p>
      </header>

      {result && !result.ok ? (
        <p className={`system-settings-result${result.ok ? '' : ' is-error'}`} role="status">
          {result.kind === 'conflict'
            ? text.runtimeSettingsConflict
            : result.kind === 'validation'
              ? text.runtimeSettingsValidationFailed
              : text.runtimeSettingsSaveFailed}
          <button type="button" className="system-settings-secondary" onClick={settings.refresh}>
            {text.runtimeSettingsRefresh}
          </button>
        </p>
      ) : null}
      {result && result.ok ? (
        <p className="system-settings-result" role="status">{text.runtimeSettingsSaved}</p>
      ) : null}

      {groups.length === 0 ? (
        <p className="system-settings-hint">{text.runtimeSettingsEmpty}</p>
      ) : null}

      {groups.map((group) => {
        const items = allSettings.filter((setting) => setting.group === group.id);
        if (items.length === 0) return null;
        return (
          <section key={group.id} className="system-settings-runtime-group" data-testid={`runtime-settings-group-${group.id}`}>
            <header className="system-settings-group-header">
              <h5 className="system-settings-group-title">{groupLabel(group, language, group.id)}</h5>
              <button
                type="button"
                className="system-settings-secondary"
                disabled={pending}
                onClick={() => settings.reset('group', group.id, revision)}
              >
                {text.runtimeSettingsResetGroup}
              </button>
            </header>
            {items.map((setting) => {
              const draft = drafts[setting.key];
              const value = draft === undefined ? setting.value : draft;
              const isDirty = dirty.has(setting.key);
              const label = pickLocalized({ label_zh: setting.label_zh, label_en: setting.label_en }, language) || setting.key;
              const description = pickLocalized(
                { label_zh: setting.description_zh, label_en: setting.description_en },
                language,
              ) || '';
              const range = rangeHint(setting, language);
              const defaultValue = setting.default;
              return (
                <div key={setting.key} className="system-settings-runtime-field" data-testid={`runtime-setting-${setting.key}`}>
                  <div className="system-settings-field-head">
                    <label className="system-settings-label" htmlFor={`runtime-setting-input-${setting.key}`}>
                      {label}
                    </label>
                    {setting.overridden ? (
                      <span className="system-settings-badge is-overridden" title={text.runtimeSettingsOverriddenHint}>
                        {text.runtimeSettingsOverridden}
                      </span>
                    ) : null}
                    {setting.hot_reload ? (
                      <span className="system-settings-badge is-hot">{text.runtimeSettingsHotReload}</span>
                    ) : null}
                  </div>
                  {description ? <p className="system-settings-hint">{description}</p> : null}
                  <div className="system-settings-field-controls">
                    <input
                      id={`runtime-setting-input-${setting.key}`}
                      type="number"
                      inputMode={setting.type === 'int' ? 'numeric' : 'decimal'}
                      step={stepFor(setting)}
                      min={Number.isFinite(Number(setting.min)) ? setting.min : undefined}
                      max={Number.isFinite(Number(setting.max)) ? setting.max : undefined}
                      value={value}
                      onChange={(event) => settings.setDraft(setting.key, event.target.value)}
                    />
                    {setting.unit ? <span className="system-settings-unit">{setting.unit}</span> : null}
                    <button
                      type="button"
                      className="system-settings-secondary"
                      disabled={!isDirty || pending}
                      onClick={() => settings.reset('key', setting.key, revision)}
                    >
                      {text.runtimeSettingsResetKey}
                    </button>
                  </div>
                  <p className="system-settings-hint is-meta">
                    {range ? `${text.runtimeSettingsRange}: ${range}` : ''}
                    {range && defaultValue !== undefined && defaultValue !== null
                      ? ' · '
                      : ''}
                    {defaultValue !== undefined && defaultValue !== null
                      ? `${text.runtimeSettingsDefault}: ${formatValue(setting, defaultValue)}`
                      : ''}
                  </p>
                </div>
              );
            })}
          </section>
        );
      })}

      <footer className="system-settings-runtime-footer">
        <button
          type="button"
          className="system-settings-primary"
          disabled={pending || dirty.size === 0}
          onClick={() => {
            const updates = buildUpdates(drafts, snapshot);
            settings.save(updates, revision);
          }}
        >
          {text.runtimeSettingsSave}
        </button>
        <button
          type="button"
          className="system-settings-secondary is-danger"
          disabled={pending}
          onClick={() => settings.reset('all', null, revision)}
        >
          {text.runtimeSettingsResetAll}
        </button>
      </footer>
    </div>
  );
}

export default RuntimeSettingsPanel;