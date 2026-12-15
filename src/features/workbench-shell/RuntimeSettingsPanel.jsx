import { getSystemSettingsText } from './systemSettingsText.js';
import {
  useRuntimeSettings,
  classifyRuntimeSettingsFailure,
  buildUpdates,
  dirtyKeys,
} from './runtimeSettingsApi.js';

const zh = (language) => String(language || '').toLowerCase().startsWith('zh');

function textFor(setting, language) {
  if (zh(language)) {
    return {
      label: setting.label_zh || setting.label_en || setting.key,
      description: setting.description_zh || setting.description_en || '',
    };
  }
  return {
    label: setting.label_en || setting.label_zh || setting.key,
    description: setting.description_en || setting.description_zh || '',
  };
}

/**
 * Schema-driven Runtime Settings panel. Everything shown - groups, fields,
 * bounds, units, labels - comes from the GET response; this component knows
 * no setting key. Saving carries the snapshot revision for optimistic
 * concurrency (409 shows a conflict banner); resetting works per key, per
 * group and for all overrides.
 */
export function RuntimeSettingsPanel({ language = 'en', connectionId = '', transport }) {
  const {
    snapshot, drafts, loading, pending, result,
    setDraft, discardDraft, save, reset, refresh, revision,
  } = useRuntimeSettings({ enabled: Boolean(connectionId), connectionId, transport });
  const text = getSystemSettingsText(language);
  const dirty = dirtyKeys(drafts, snapshot);
  const settings = snapshot?.settings || [];

  const keyDirty = (key) => dirty.has(key);
  // A key is resettable when the operator has a draft on it, or the instance
  // reports it overridden. A clean draft still resets an overridden setting.
  const keyResettable = (key, setting) => Boolean(keyDirty(key) || setting?.overridden);
  const groupDirty = (groupId) => settings.some(
    (setting) => setting.group === groupId && keyDirty(setting.key),
  );
  const groupResettable = (groupId) => settings.some(
    (setting) => setting.group === groupId
      && Boolean(keyDirty(setting.key) || setting.overridden),
  );
  const allResettable = settings.some(
    (setting) => Boolean(keyDirty(setting.key) || setting.overridden),
  );

  // Failed states speak in the failure's own words: auth, unsupported,
  // conflict and validation each get a distinct message, and a 400/422
  // carries the backend's validation/constraint text through.
  const saveFailureMessage = () => {
    const kind = result?.kind || classifyRuntimeSettingsFailure(result);
    if (kind === 'unauthorized') return text.runtimeSettingsAuthFailed;
    if (kind === 'unsupported') return text.runtimeSettingsUnsupported;
    if (kind === 'conflict') return text.runtimeSettingsConflict;
    if (kind === 'validation') return result?.message || text.runtimeSettingsValidationFailed;
    return result?.message || text.runtimeSettingsSaveFailed;
  };

  const saveDrafts = async () => {
    const updates = buildUpdates(drafts, snapshot);
    if (!Object.keys(updates).length) return;
    await save(updates, revision);
  };

  if (!connectionId) {
    return <p className="system-settings-note">{text.runtimeSettingsNoConnection}</p>;
  }
  if (loading && !snapshot) {
    return <p className="system-settings-note">{text.runtimeSettingsLoading}</p>;
  }
  if (!snapshot) {
    const kind = result?.kind || classifyRuntimeSettingsFailure(result);
    if (kind === 'unauthorized') return <p className="system-settings-note">{text.runtimeSettingsUnauthorized}</p>;
    if (kind === 'unsupported') return <p className="system-settings-note">{text.runtimeSettingsUnsupported}</p>;
    if (kind === 'conflict') return <p className="system-settings-note">{text.runtimeSettingsConflict}</p>;
    if (kind === 'validation') return <p className="system-settings-note">{result?.message || text.runtimeSettingsValidationFailed}</p>;
    return <p className="system-settings-note">{result ? text.runtimeSettingsReadFailed : text.runtimeSettingsUnavailable}</p>;
  }
  if (!snapshot.groups.length) {
    return <p className="system-settings-note">{text.runtimeSettingsEmpty}</p>;
  }

  return (
    <div className="system-settings-block runtime-settings-panel">
      <header>
        <strong>{text.runtimeSettingsTitle}</strong>
        <span>{text.runtimeSettingsHint}</span>
      </header>
      {result?.kind === 'saved' ? (
        <p className="system-settings-note">{text.runtimeSettingsSaved}</p>
      ) : null}
      {result && result.ok === false ? (
        <div className="system-settings-banner is-error" role="alert">
          <p>{saveFailureMessage()}</p>
          {result.kind === 'conflict' ? (
            <button type="button" onClick={() => refresh()}>{text.runtimeSettingsRefresh}</button>
          ) : null}
        </div>
      ) : null}
      {snapshot.groups.map((group) => (
        <section key={group.id}>
          <div className="runtime-settings-group-head">
            <strong>{group.id}</strong>
            <button
              type="button"
              className="system-settings-secondary"
              disabled={pending || !groupResettable(group.id)}
              onClick={() => reset('group', group.id, revision)}
            >
              {text.runtimeSettingsResetGroup}
            </button>
          </div>
          {settings.filter((setting) => setting.group === group.id).map((setting) => {
            const copy = textFor(setting, language);
            const draftValue = drafts[setting.key] ?? setting.value;
            const step = setting.type === 'int' ? 1 : 'any';
            const rangeHint = [setting.min, setting.max].every((bound) => Number.isFinite(bound))
              ? `${setting.min}–${setting.max}${setting.unit}`
              : '';
            return (
              <label key={setting.key} className="runtime-settings-field">
                <span className="runtime-settings-field-head">
                  <span>{copy.label}</span>
                  {setting.overridden ? <em>{text.runtimeSettingsOverridden}</em> : null}
                  {setting.hot_reload ? <em>{text.runtimeSettingsHotReload}</em> : null}
                </span>
                <span className="runtime-settings-field-controls">
                  <input
                    type="number"
                    value={draftValue ?? ''}
                    min={setting.min}
                    max={setting.max}
                    step={step}
                    disabled={pending}
                    onChange={(event) => setDraft(setting.key, event.target.value)}
                  />
                  {setting.unit ? <b className="runtime-settings-unit">{setting.unit}</b> : null}
                  <button
                    type="button"
                    className="system-settings-secondary"
                    disabled={!keyResettable(setting.key, setting)}
                    onClick={() => reset('key', setting.key, revision).then(() => discardDraft(setting.key))}
                  >
                    {text.runtimeSettingsResetKey}
                  </button>
                </span>
                <small>
                  {copy.description}
                  {rangeHint ? ` · ${text.runtimeSettingsRange} ${rangeHint}` : ''}
                  {Number.isFinite(setting.default) ? ` · ${text.runtimeSettingsDefault} ${setting.default}${setting.unit}` : ''}
                </small>
              </label>
            );
          })}
        </section>
      ))}
      <footer className="runtime-settings-footer">
        <button
          type="button"
          className="system-settings-primary"
          disabled={pending || dirty.size === 0}
          onClick={() => saveDrafts()}
        >
          {text.runtimeSettingsSave}
        </button>
        <button
          type="button"
          className="system-settings-secondary"
          disabled={pending}
          onClick={() => refresh()}
        >
          {text.runtimeSettingsRefresh}
        </button>
        <button
          type="button"
          className="system-settings-secondary is-danger"
          disabled={pending || !allResettable}
          onClick={() => reset('all', null, revision)}
        >
          {text.runtimeSettingsResetAll}
        </button>
      </footer>
    </div>
  );
}

export default RuntimeSettingsPanel;
