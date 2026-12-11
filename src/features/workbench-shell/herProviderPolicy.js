/**
 * Pure helpers for the HERV3 Provider panel.
 *
 * Everything that decides *what is sent* or *what the user is told* lives here
 * so it can be tested without a DOM, and so the component never has to guess
 * whether a blank API-key field means "keep the stored key".
 */

export const DEFAULT_HER_PROVIDER_ENGINES = Object.freeze([
  'openai-compatible-api',
  'ollama-api',
  'deepseek-api',
  'openrouter-api',
  'hashi-api',
]);

export const REASONING_TIERS = Object.freeze(['off', 'low', 'medium', 'high', 'xhigh']);

export const HER_PROVIDER_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/u;

export function emptyHerProviderForm() {
  return {
    name: '',
    engine: 'openai-compatible-api',
    base_url: '',
    api_key: '',
    models: [],
    default_model: '',
    efforts: [],
    default_reasoning: '',
    reasoning_style: '',
    status: 'stable',
  };
}

export function herProviderFormFromView(view) {
  const form = emptyHerProviderForm();
  if (!view || typeof view !== 'object') return form;
  form.name = String(view.name || '');
  form.engine = String(view.engine || form.engine);
  form.base_url = String(view.base_url || '');
  form.models = Array.isArray(view.models) ? view.models.map(String) : [];
  form.default_model = String(view.default_model || '');
  form.efforts = Array.isArray(view.efforts) ? view.efforts.map(String) : [];
  form.default_reasoning = String(view.default_reasoning || '');
  form.reasoning_style = String(view.reasoning_style || '');
  form.status = String(view.status || 'stable');
  // The key is never loaded: an edit keeps it unless the operator types a new one.
  form.api_key = '';
  return form;
}

/**
 * Build the request body. Returns `{ ok, errors, payload }`.
 *
 * A blank API key is *omitted*, which HASHI reads as "keep the stored key".
 * `errors` is a list of form field names so the panel can mark the right input.
 */
export function buildHerProviderPayload(form, { mode = 'create' } = {}) {
  const errors = [];
  const payload = {};
  const name = String(form?.name || '').trim().toLowerCase();
  const engine = String(form?.engine || '').trim().toLowerCase();
  const baseUrl = String(form?.base_url || '').trim();

  if (mode === 'create') {
    if (!HER_PROVIDER_NAME_PATTERN.test(name)) errors.push('name');
    else payload.name = name;
  }
  if (!engine) errors.push('engine');
  else payload.engine = engine;
  if (!baseUrl) errors.push('base_url');
  else payload.base_url = baseUrl;

  const apiKey = String(form?.api_key || '').trim();
  if (apiKey) {
    if (apiKey.length > 512) errors.push('api_key');
    else payload.api_key = apiKey;
  }

  const models = (Array.isArray(form?.models) ? form.models : [])
    .map((value) => String(value).trim())
    .filter(Boolean);
  payload.models = models;

  const defaultModel = String(form?.default_model || '').trim();
  if (defaultModel && models.length && !models.includes(defaultModel)) errors.push('default_model');
  if (defaultModel) payload.default_model = defaultModel;

  const efforts = (Array.isArray(form?.efforts) ? form.efforts : [])
    .map((value) => String(value).trim().toLowerCase())
    .filter((value) => REASONING_TIERS.includes(value));
  payload.efforts = efforts;

  const defaultReasoning = String(form?.default_reasoning || '').trim().toLowerCase();
  if (defaultReasoning) {
    if (efforts.length && !efforts.includes(defaultReasoning)) errors.push('default_reasoning');
    else payload.default_reasoning = defaultReasoning;
  }

  const style = String(form?.reasoning_style || '').trim().toLowerCase();
  if (style) payload.reasoning_style = style;

  const status = String(form?.status || '').trim().toLowerCase();
  if (status) payload.status = status;

  return { ok: errors.length === 0, errors, payload };
}

/** Discovered models are added to what the operator already typed, never dropped. */
export function mergeDiscoveredModels(existing, discovered) {
  const out = [];
  const seen = new Set();
  for (const value of [...(Array.isArray(existing) ? existing : []), ...(Array.isArray(discovered) ? discovered : [])]) {
    const model = String(value || '').trim();
    if (!model || seen.has(model)) continue;
    seen.add(model);
    out.push(model);
  }
  return out;
}

export function toggleListValue(list, value) {
  const current = Array.isArray(list) ? list : [];
  return current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
}

export function herProviderErrorText(payload, text) {
  const code = String(payload?.error_code || '').trim();
  const key = code ? `herProvidersError_${code}` : '';
  if (key && text && typeof text[key] === 'string') return text[key];
  const upstream = typeof payload?.error === 'string' ? payload.error.trim() : '';
  if (upstream) return upstream;
  return text?.herProvidersFailed || 'The Provider request failed.';
}

export function herProviderTestText(result, text) {
  if (!result) return '';
  if (result.ok && result.verified) {
    return (text?.herProvidersTestVerified || 'Connected. {count} models found.')
      .replace('{count}', String(Array.isArray(result.models) ? result.models.length : 0));
  }
  if (result.reachable && !result.verified) {
    return text?.herProvidersTestReachable || 'The endpoint answered but no model list was confirmed.';
  }
  return herProviderErrorText(result, text);
}

export function keyStatusLabel(view, text) {
  return view?.secret_configured
    ? (text?.herProvidersKeySet || 'Key configured')
    : (text?.herProvidersKeyMissing || 'No key');
}
