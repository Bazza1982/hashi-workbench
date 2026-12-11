import { useEffect, useRef, useState } from 'react';
import { getSystemSettingsText } from './systemSettingsText.js';
import {
  buildHerProviderPayload,
  emptyHerProviderForm,
  herProviderErrorText,
  herProviderFormFromView,
  herProviderTestText,
  keyStatusLabel,
  mergeDiscoveredModels,
  toggleListValue,
  REASONING_TIERS,
  DEFAULT_HER_PROVIDER_ENGINES,
} from './herProviderPolicy.js';

const INERT_SETTINGS = {
  connectionKey: '',
  providers: [],
  engines: [],
  reasoningStyles: [],
  statuses: [],
  loading: false,
  saving: false,
  testing: false,
  deleting: '',
  requestError: '',
  notice: '',
  testResult: null,
  // Fail closed: without a server answer nothing can be written.
  refresh: async () => {},
  save: async () => ({ ok: false, error_code: 'provider_request_failed' }),
  test: async () => ({ ok: false, error_code: 'provider_request_failed' }),
  remove: async () => ({ ok: false, error_code: 'provider_request_failed' }),
  clearSecret: async () => ({ ok: false, error_code: 'provider_request_failed' }),
  clearTestResult: () => {},
  clearNotice: () => {},
};

function noticeText(settings, text) {
  if (settings.requestError) {
    return herProviderErrorText({ error_code: settings.requestError }, text);
  }
  if (settings.notice === 'savedRestart') return text.herProvidersSavedRestart;
  if (settings.notice === 'saved') return text.herProvidersSaved;
  if (settings.notice === 'deletedRestart') return text.herProvidersDeletedRestart;
  if (settings.notice === 'deleted') return text.herProvidersDeleted;
  if (settings.notice === 'clearedRestart') return text.herProvidersClearedRestart;
  if (settings.notice === 'cleared') return text.herProvidersCleared;
  return '';
}

export function HerProviderSettings({
  language = 'en',
  readOnly = false,
  settings = INERT_SETTINGS,
}) {
  const text = getSystemSettingsText(language);
  const [form, setForm] = useState(null);
  const [mode, setMode] = useState('create');
  const [editingName, setEditingName] = useState('');
  const [formError, setFormError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState('');
  const [confirmClearKey, setConfirmClearKey] = useState(false);
  const [modelDraft, setModelDraft] = useState('');
  const [testEcho, setTestEcho] = useState(null);
  // The API key is not part of the generic form object: it is the one value
  // that must never travel with a draft that belonged to another connection.
  const [apiKey, setApiKey] = useState('');
  // Identity of the draft on screen. A probe answer is only applied to the
  // draft that asked for it, at the address it asked about — closing, opening
  // another draft or editing the address makes an older answer worthless.
  const formTokenRef = useRef(0);

  const connectionKey = settings.connectionKey || '';
  const nextFormToken = () => {
    formTokenRef.current += 1;
    return formTokenRef.current;
  };
  const resetDraft = () => {
    nextFormToken();
    setForm(null);
    setMode('create');
    setEditingName('');
    setFormError('');
    setModelDraft('');
    setTestEcho(null);
    setApiKey('');
    setConfirmDelete('');
    setConfirmClearKey(false);
  };

  useEffect(() => {
    // A different instance is a different authority: drop the draft, the
    // pending confirmation and any test answer captured from the previous one.
    resetDraft();
    settings.clearNotice?.();
    settings.clearTestResult?.();
  }, [connectionKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const engines = settings.engines?.length ? settings.engines : DEFAULT_HER_PROVIDER_ENGINES;
  const styles = settings.reasoningStyles?.length ? settings.reasoningStyles : ['openai_effort', 'none'];
  const statusValues = settings.statuses?.length ? settings.statuses : ['stable', 'provisional', 'disabled'];
  const disabled = readOnly || settings.saving || settings.loading;
  const status = noticeText(settings, text);

  const openCreate = () => {
    nextFormToken();
    setMode('create');
    setEditingName('');
    setForm(emptyHerProviderForm());
    setApiKey('');
    setFormError('');
    setModelDraft('');
    setTestEcho(null);
    setConfirmClearKey(false);
    settings.clearTestResult?.();
  };

  const openEdit = (view) => {
    nextFormToken();
    setMode('edit');
    setEditingName(String(view?.name || ''));
    setForm(herProviderFormFromView(view));
    setApiKey('');
    setFormError('');
    setModelDraft('');
    setTestEcho(null);
    setConfirmClearKey(false);
    settings.clearTestResult?.();
  };

  const close = () => {
    nextFormToken();
    setForm(null);
    setEditingName('');
    setApiKey('');
    setFormError('');
    setModelDraft('');
    setTestEcho(null);
    setConfirmClearKey(false);
    settings.clearNotice?.();
    // A probe started from this draft must not land in the next one.
    settings.clearTestResult?.();
  };

  const patch = (changes) => setForm((current) => ({ ...(current || emptyHerProviderForm()), ...changes }));

  // The address is half of what a probe answer describes, so editing it
  // retires any answer already shown or in flight.
  const patchAddress = (value) => {
    nextFormToken();
    setTestEcho(null);
    settings.clearTestResult?.();
    patch({ base_url: value });
  };

  const addModel = () => {
    const value = modelDraft.trim();
    if (!value) return;
    patch({ models: mergeDiscoveredModels(form?.models, [value]) });
    setModelDraft('');
  };

  const runTest = async () => {
    if (!settings.test) return;
    const token = formTokenRef.current;
    const address = String(form?.base_url || '').trim();
    const result = await settings.test(
      { ...form, api_key: apiKey },
      { mode, target: editingName, token },
    );
    // Answer for a draft that is gone, was replaced, or was re-pointed at a
    // different address: drop it instead of writing it into the current form.
    if (formTokenRef.current !== token) return;
    if (result?.stale) {
      setFormError(text.herProvidersConnectionChanged);
      return;
    }
    setTestEcho(result || null);
    if (result?.models?.length) {
      setForm((current) => {
        if (!current) return current;
        if (formTokenRef.current !== token) return current;
        if (String(current.base_url || '').trim() !== address) return current;
        return { ...current, models: mergeDiscoveredModels(current.models, result.models) };
      });
    }
  };

  const submit = async (event) => {
    event?.preventDefault?.();
    const built = buildHerProviderPayload({ ...form, api_key: apiKey }, { mode });
    if (!built.ok) {
      setFormError(text.herProvidersInvalid);
      return;
    }
    // A save belongs to the draft that sent it. Leaving and coming back to the
    // same instance produces a new draft, so an older answer — success or
    // failure alike — must not close it, report into it, or touch its key.
    const token = formTokenRef.current;
    const result = await settings.save(built.payload, { mode, target: editingName });
    if (formTokenRef.current !== token) return;
    if (result?.ok) {
      resetDraft();
      return;
    }
    setFormError(
      result?.stale ? text.herProvidersConnectionChanged : herProviderErrorText(result, text),
    );
  };

  const removeProvider = async (name) => {
    setConfirmDelete('');
    await settings.remove(name);
  };

  const clearStoredKey = async () => {
    setConfirmClearKey(false);
    if (!settings.clearSecret) return;
    const token = formTokenRef.current;
    const result = await settings.clearSecret(editingName);
    if (formTokenRef.current !== token) return;
    if (result?.ok) {
      setApiKey('');
      setConfirmClearKey(false);
    }
  };

  return (
    <section className="system-settings-her-providers" data-ui="her-providers">
      <div className="system-settings-desktop-copy">
        <strong>{text.herProvidersTitle}</strong>
        <small>{text.herProvidersHint}</small>
      </div>

      <p className={`system-settings-mode-hint${settings.requestError ? ' is-error' : ''}`} role="status">
        {settings.loading ? text.herProvidersLoading : status || '\u00a0'}
      </p>

      {settings.providers.length ? (
        <ul className="system-settings-her-provider-list">
          {settings.providers.map((provider) => (
            <li key={provider.name} className="system-settings-her-provider" data-provider-name={provider.name}>
              <div className="system-settings-her-provider-head">
                <strong>{provider.name}</strong>
                <span className="system-settings-her-provider-engine">{provider.engine}</span>
              </div>
              <small className="system-settings-her-provider-url">{provider.base_url}</small>
              <small className="system-settings-her-provider-facts">
                {`${provider.models?.length || 0} ${text.herProvidersModelsShort}`}
                {' \u00b7 '}
                {`${text.herProvidersReasoningShort} ${provider.default_reasoning || provider.efforts?.[0] || '\u2014'}`}
                {' \u00b7 '}
                {keyStatusLabel(provider, text)}
              </small>
              <div className="system-settings-her-provider-actions">
                <button type="button" className="system-settings-her-action" data-ui-variant="secondary"
                  disabled={disabled} onClick={() => openEdit(provider)}>
                  {text.herProvidersEdit}
                </button>
                {confirmDelete === provider.name ? (
                  <>
                    <button type="button" className="system-settings-her-action is-danger" data-ui-variant="secondary"
                      disabled={disabled || settings.deleting === provider.name}
                      onClick={() => void removeProvider(provider.name)}>
                      {text.herProvidersConfirmDelete}
                    </button>
                    <button type="button" className="system-settings-her-action" data-ui-variant="secondary"
                      onClick={() => setConfirmDelete('')}>
                      {text.herProvidersCancel}
                    </button>
                  </>
                ) : (
                  <button type="button" className="system-settings-her-action" data-ui-variant="secondary"
                    disabled={disabled} onClick={() => setConfirmDelete(provider.name)}>
                    {text.herProvidersDelete}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        !settings.loading ? <p className="system-settings-mode-hint">{text.herProvidersEmpty}</p> : null
      )}

      {form ? (
        <form className="system-settings-her-form" onSubmit={(event) => void submit(event)}>
          <label className="system-settings-field" htmlFor="her-provider-name">
            <span>{text.herProvidersName}</span>
            <input id="her-provider-name" type="text" value={form.name}
              aria-label={text.herProvidersName}
              disabled={disabled || mode === 'edit'}
              onChange={(event) => patch({ name: event.target.value })} />
          </label>
          <label className="system-settings-field" htmlFor="her-provider-engine">
            <span>{text.herProvidersEngine}</span>
            <select id="her-provider-engine" value={form.engine} aria-label={text.herProvidersEngine}
              disabled={disabled} onChange={(event) => patch({ engine: event.target.value })}>
              {engines.map((engine) => <option key={engine} value={engine}>{engine}</option>)}
            </select>
          </label>
          <label className="system-settings-field" htmlFor="her-provider-base-url">
            <span>{text.herProvidersBaseUrl}</span>
            <input id="her-provider-base-url" type="text" value={form.base_url}
              aria-label={text.herProvidersBaseUrl} placeholder="http://10.0.0.5:8000/v1"
              disabled={disabled} onChange={(event) => patchAddress(event.target.value)} />
          </label>
          <label className="system-settings-field" htmlFor="her-provider-api-key">
            <span>{text.herProvidersApiKey}</span>
            <input id="her-provider-api-key" type="password" value={apiKey}
              aria-label={text.herProvidersApiKey} autoComplete="new-password"
              placeholder={mode === 'edit' ? text.herProvidersApiKeyKeep : ''}
              disabled={disabled} onChange={(event) => setApiKey(event.target.value)} />
          </label>

          {mode === 'edit' && editingName ? (
            <div className="system-settings-her-key-actions">
              {confirmClearKey ? (
                <>
                  <button type="button" className="system-settings-her-action is-danger" data-ui-variant="secondary"
                    disabled={disabled} onClick={() => void clearStoredKey()}>
                    {text.herProvidersConfirmClearKey}
                  </button>
                  <button type="button" className="system-settings-her-action" data-ui-variant="secondary"
                    onClick={() => setConfirmClearKey(false)}>
                    {text.herProvidersCancel}
                  </button>
                </>
              ) : (
                <button type="button" className="system-settings-her-action" data-ui-variant="secondary"
                  disabled={disabled} onClick={() => setConfirmClearKey(true)}>
                  {text.herProvidersClearKey}
                </button>
              )}
            </div>
          ) : null}

          <div className="system-settings-her-models">
            <span>{text.herProvidersModels}</span>
            <div className="system-settings-her-models-row">
              <input type="text" value={modelDraft} aria-label={text.herProvidersModelAdd}
                placeholder={text.herProvidersModelAdd} disabled={disabled}
                onChange={(event) => setModelDraft(event.target.value)} />
              <button type="button" className="system-settings-her-action" data-ui-variant="secondary"
                disabled={disabled} onClick={addModel}>{text.herProvidersAddModel}</button>
            </div>
            {form.models.length ? (
              <ul className="system-settings-her-model-list">
                {form.models.map((model) => (
                  <li key={model}>
                    <span>{model}</span>
                    <button type="button" aria-label={`${text.herProvidersRemoveModel} ${model}`}
                      disabled={disabled} onClick={() => patch({ models: form.models.filter((m) => m !== model) })}>
                      {'\u00d7'}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <label className="system-settings-field" htmlFor="her-provider-default-model">
              <span>{text.herProvidersDefaultModel}</span>
              <select id="her-provider-default-model" value={form.default_model}
                aria-label={text.herProvidersDefaultModel} disabled={disabled}
                onChange={(event) => patch({ default_model: event.target.value })}>
                <option value="">{'\u2014'}</option>
                {form.models.map((model) => <option key={model} value={model}>{model}</option>)}
              </select>
            </label>
          </div>

          <fieldset className="system-settings-her-tiers">
            <legend>{text.herProvidersReasoningTiers}</legend>
            {REASONING_TIERS.map((tier) => (
              <label key={tier}>
                <input type="checkbox" checked={form.efforts.includes(tier)} disabled={disabled}
                  aria-label={tier}
                  onChange={() => patch({ efforts: toggleListValue(form.efforts, tier) })} />
                <span>{tier}</span>
              </label>
            ))}
          </fieldset>

          <label className="system-settings-field" htmlFor="her-provider-default-reasoning">
            <span>{text.herProvidersDefaultReasoning}</span>
            <select id="her-provider-default-reasoning" value={form.default_reasoning}
              aria-label={text.herProvidersDefaultReasoning} disabled={disabled}
              onChange={(event) => patch({ default_reasoning: event.target.value })}>
              <option value="">{'\u2014'}</option>
              {REASONING_TIERS.map((tier) => <option key={tier} value={tier}>{tier}</option>)}
            </select>
          </label>

          <label className="system-settings-field" htmlFor="her-provider-reasoning-style">
            <span>{text.herProvidersReasoningStyle}</span>
            <select id="her-provider-reasoning-style" value={form.reasoning_style}
              aria-label={text.herProvidersReasoningStyle} disabled={disabled}
              onChange={(event) => patch({ reasoning_style: event.target.value })}>
              <option value="">{'\u2014'}</option>
              {styles.map((style) => <option key={style} value={style}>{style}</option>)}
            </select>
          </label>

          <label className="system-settings-field" htmlFor="her-provider-status">
            <span>{text.herProvidersStatus}</span>
            <select id="her-provider-status" value={form.status}
              aria-label={text.herProvidersStatus} disabled={disabled}
              onChange={(event) => patch({ status: event.target.value })}>
              {statusValues.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>

          {testEcho || settings.testResult ? (
            <p className="system-settings-mode-hint" role="status">
              {herProviderTestText(testEcho || settings.testResult, text)}
            </p>
          ) : null}
          {formError ? <p className="system-settings-mode-hint is-error" role="alert">{formError}</p> : null}

          <div className="system-settings-her-form-actions">
            <button type="button" className="system-settings-her-action" data-ui-variant="secondary"
              disabled={disabled || settings.testing} onClick={() => void runTest()}>
              {settings.testing ? text.herProvidersTesting : text.herProvidersTest}
            </button>
            <button type="submit" className="system-settings-her-action" data-ui-variant="primary" disabled={disabled}>
              {settings.saving ? text.herProvidersSaving : text.herProvidersSave}
            </button>
            <button type="button" className="system-settings-her-action" data-ui-variant="secondary"
              onClick={close}>{text.herProvidersCancel}</button>
          </div>
        </form>
      ) : (
        <button type="button" className="system-settings-her-action" data-ui-variant="secondary"
          disabled={disabled} onClick={openCreate}>
          {text.herProvidersAdd}
        </button>
      )}
    </section>
  );
}

export default HerProviderSettings;
