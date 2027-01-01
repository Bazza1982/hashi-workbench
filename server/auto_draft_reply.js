// Auto Draft Reply: one configured OpenAI-compatible model drafts 1-3 very
// short replies after an agent answer lands. Everything here is Workbench
// local: no HASHI Core code is involved, and the API key never leaves the
// server — the browser only sees whether one is configured and its last four
// characters.
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { fileURLToPath } from 'node:url';

import { publishDurableFile } from './state_file_durability.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_AUTO_DRAFT_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');
export const AUTO_DRAFT_FILENAME = 'auto-draft-reply.json';

export const AUTO_DRAFT_OVERRIDES = ['inherit', 'on', 'off'];
export const MAX_SUGGESTIONS = 3;
export const SUGGESTION_MAX_CHARS = 60;
export const PROMPT_MAX_CHARS = 1500;
export const CONNECT_TIMEOUT_MS = 6000;
export const SUGGEST_TIMEOUT_MS = 8000;

const MAX_BODY_BYTES = '16kb';

function nowIso() {
  return new Date().toISOString();
}

export function normalizeBaseUrl(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return '';
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname}`;
}

export function maskApiKey(apiKey) {
  const value = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!value) return '';
  if (value.length <= 8) return '••••';
  return `••••${value.slice(-4)}`;
}

function normalizedOverrides(input) {
  const result = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return result;
  for (const [agentId, raw] of Object.entries(input)) {
    if (typeof agentId !== 'string' || !agentId) continue;
    const value = AUTO_DRAFT_OVERRIDES.includes(raw) ? raw : 'inherit';
    if (value !== 'inherit') result[agentId] = value;
  }
  return result;
}

function defaultConfig() {
  return {
    enabled: false,
    base_url: '',
    api_key: '',
    api_key_base_url: '',
    model: '',
    agents: {},
    revision: 0,
    updated_at: '',
  };
}

/**
 * Diagnostics arrive either as a plain `(event, details)` function or as the
 * Workbench debug logger object, whose only entry point is `record`. Calling
 * the object directly used to fail the very path meant to report the failure.
 */
export function asDiagnosticLog(log) {
  if (typeof log === 'function') return log;
  if (log && typeof log.record === 'function') return (event, details) => log.record(event, details);
  return null;
}

function normalizeStoredConfig(input, { legacyBinding = false } = {}) {
  const base = defaultConfig();
  if (!input || typeof input !== 'object' || Array.isArray(input)) return base;
  const baseUrl = normalizeBaseUrl(input.base_url);
  const address = typeof baseUrl === 'string' ? baseUrl : '';
  const apiKey = typeof input.api_key === 'string' ? input.api_key.trim() : '';
  // A key belongs to the one address it was saved for, and a key without an
  // address is never a usable credential. A record written before the binding
  // field existed (`legacyBinding`, read from disk only) is taken to belong to
  // the address it carries — but only when the field is really absent and the
  // address is valid. A binding field that is present and empty means "no key",
  // so clearing the address can never hand its key to the next address typed.
  const hasBindingField = Object.prototype.hasOwnProperty.call(input, 'api_key_base_url');
  const bound = normalizeBaseUrl(input.api_key_base_url);
  const boundAddress = hasBindingField
    ? (typeof bound === 'string' ? bound : '')
    : (legacyBinding ? address : '');
  const usableKey = apiKey && address && boundAddress === address ? apiKey : '';
  return {
    enabled: input.enabled === true,
    base_url: address,
    api_key: usableKey,
    api_key_base_url: usableKey ? address : '',
    model: typeof input.model === 'string' ? input.model.trim() : '',
    agents: normalizedOverrides(input.agents),
    revision: Number.isSafeInteger(input.revision) && input.revision >= 0 ? input.revision : 0,
    updated_at: typeof input.updated_at === 'string' ? input.updated_at : '',
  };
}

/**
 * The browser view. There is deliberately no field that can carry the key
 * itself: only whether one exists and its masked tail.
 */
export function publicAutoDraftSettings(config) {
  const apiKey = typeof config.api_key === 'string' ? config.api_key : '';
  // A local OpenAI-compatible server (Hashi Compute) often has no key at all,
  // so only the address and the model name are required. The key is optional
  // and, when present, is only ever reported as a mask.
  const configured = Boolean(config.base_url && config.model);
  return {
    ok: true,
    enabled: config.enabled === true,
    configured,
    status: !configured ? 'unconfigured' : (config.enabled ? 'on' : 'off'),
    base_url: config.base_url || '',
    model: config.model || '',
    api_key_configured: Boolean(apiKey),
    api_key_masked: maskApiKey(apiKey),
    agents: { ...(config.agents || {}) },
    revision: config.revision || 0,
  };
}

export class AutoDraftReplyStore {
  constructor({ env = process.env, stateDir, filePath, io = fs, log = null } = {}) {
    this.io = io;
    this.log = asDiagnosticLog(log);
    this.stateDir = path.resolve(stateDir || env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_AUTO_DRAFT_STATE_DIR);
    this.filePath = path.resolve(filePath || path.join(this.stateDir, AUTO_DRAFT_FILENAME));
    this.config = this._read();
  }

  _read() {
    let raw;
    try {
      raw = this.io.readFileSync(this.filePath, 'utf8');
    } catch {
      return defaultConfig();
    }
    try {
      return normalizeStoredConfig(JSON.parse(raw), { legacyBinding: true });
    } catch {
      // A damaged settings file must not stop the chat from loading: keep the
      // bytes aside and continue from defaults.
      try {
        this.io.renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
      } catch {
        // Nothing else to do: defaults are already the answer.
      }
      this.log?.('auto_draft_reply_settings_corrupt', { path: this.filePath });
      return defaultConfig();
    }
  }

  settings() {
    return publicAutoDraftSettings(this.config);
  }

  /** Internal only: the plaintext key is what the outbound request needs. */
  credentials() {
    // The key is only ever usable for the address it was bound to.
    const bound = this.config.api_key_base_url || '';
    const apiKey = bound && bound === this.config.base_url ? this.config.api_key : '';
    return {
      enabled: this.config.enabled === true,
      baseUrl: this.config.base_url,
      apiKey,
      apiKeyBaseUrl: apiKey ? this.config.base_url : '',
      model: this.config.model,
      agents: { ...this.config.agents },
    };
  }

  /**
   * Effective switch for one agent: a per-agent override wins, otherwise the
   * global switch. Missing credentials always mean "off".
   */
  effectiveEnabled(agentId) {
    const { enabled, baseUrl, model, agents } = this.credentials();
    if (!baseUrl || !model) return false;
    const override = typeof agentId === 'string' ? agents[agentId] : '';
    if (override === 'on') return true;
    if (override === 'off') return false;
    return enabled;
  }

  /**
   * Apply a validated patch and persist it durably. `api_key` is applied only
   * when the caller sent one: the browser only sees a mask, so an empty field
   * means "no new key", never "erase the key of the address it belongs to".
   * Moving or clearing the address does forget the key — the stored key is
   * bound to the address it was saved for, and `normalizeStoredConfig` drops it
   * as soon as the two differ or the address is gone, so a key never travels to
   * an endpoint it was not given to. A new key without any address is refused.
   *
   * The write happens before the in-memory config changes: a refused save must
   * leave the switch exactly where it was on disk, not arm an outbound call
   * the person was told did not save.
   */
  update(patch = {}) {
    const next = { ...this.config, agents: { ...this.config.agents } };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch.base_url === 'string') {
      const baseUrl = normalizeBaseUrl(patch.base_url);
      if (typeof baseUrl === 'string') {
        next.base_url = baseUrl;
        // Clearing the address takes its key with it: there is nothing left
        // the saved key could honestly be sent to.
        if (!baseUrl) {
          next.api_key = '';
          next.api_key_base_url = '';
        }
      }
    }
    if (typeof patch.model === 'string') next.model = patch.model.trim();
    const typedKey = typeof patch.api_key === 'string' ? patch.api_key.trim() : '';
    if (typedKey) {
      // A new key is only accepted together with the address it is for: a key
      // stored without one would later be taken for whatever address is typed.
      if (!next.base_url) {
        const error = new Error('a new api key needs a base url');
        error.code = 'auto_draft_base_url_required';
        throw error;
      }
      next.api_key = typedKey;
      next.api_key_base_url = next.base_url;
    }
    if (patch.agents && typeof patch.agents === 'object' && !Array.isArray(patch.agents)) {
      next.agents = normalizedOverrides({ ...next.agents, ...patch.agents });
    }
    next.revision = (this.config.revision || 0) + 1;
    next.updated_at = nowIso();
    const candidate = normalizeStoredConfig(next);
    this._persist(candidate);
    this.config = candidate;
    return this.settings();
  }

  _persist(config = this.config) {
    publishDurableFile(this.filePath, `${JSON.stringify(config, null, 2)}\n`, { io: this.io });
  }
}

function messageText(message) {
  if (!message || typeof message !== 'object') return '';
  const text = typeof message.text === 'string'
    ? message.text
    : (typeof message.content === 'string' ? message.content : '');
  return text.trim();
}

/** Recent turns only, and only their text: at most PROMPT_MAX_CHARS characters. */
export function buildTranscript(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const turns = [];
  for (const message of list) {
    if (!message || message.activityTransient) continue;
    const role = message.role === 'user' ? 'user' : (message.role === 'assistant' ? 'assistant' : '');
    if (!role) continue;
    const text = messageText(message);
    if (!text) continue;
    turns.push({ role, text });
  }
  const recent = turns.slice(-6);
  const lines = [];
  let total = 0;
  for (let index = recent.length - 1; index >= 0; index -= 1) {
    const turn = recent[index];
    const line = `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.text}`;
    if (total + line.length > PROMPT_MAX_CHARS) {
      const room = PROMPT_MAX_CHARS - total;
      if (room > 40) lines.unshift(line.slice(0, room));
      break;
    }
    total += line.length + 1;
    lines.unshift(line);
  }
  return lines.join('\n');
}

export function suggestionRequestMessages(transcript) {
  return [
    {
      role: 'system',
      content: 'You draft replies the user might send next in a chat with an engineering assistant. '
        + 'Answer with a JSON array of 1 to 3 items. Each item is a very short reply in the same '
        + 'language as the conversation (at most 6 words). No explanations, no extra keys.',
    },
    { role: 'user', content: transcript },
  ];
}

function cleanSuggestion(raw) {
  let value = typeof raw === 'string' ? raw.trim() : '';
  value = value.replace(/^[-*\d.)\s]+/, '').replace(/^["'\u300c\u300e]+|["'\u300d\u300f]+$/g, '').trim();
  if (!value) return '';
  if (value.length > SUGGESTION_MAX_CHARS) value = value.slice(0, SUGGESTION_MAX_CHARS);
  return value;
}

/** Accepts a JSON array when the model gave one, otherwise one suggestion per line. */
export function parseSuggestions(content) {
  if (typeof content !== 'string') return [];
  const text = content.trim();
  const candidates = [];
  if (text) {
    const start = text.indexOf('[');
    const end = text.lastIndexOf(']');
    if (start !== -1 && end > start) {
      try {
        const parsed = JSON.parse(text.slice(start, end + 1));
        if (Array.isArray(parsed)) candidates.push(...parsed);
      } catch {
        // Not JSON: fall through to line splitting.
      }
    }
    if (!candidates.length) candidates.push(...text.split(/\r?\n/));
  }
  const seen = new Set();
  const out = [];
  for (const candidate of candidates) {
    const value = cleanSuggestion(typeof candidate === 'string' ? candidate : candidate?.text);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
    if (out.length >= MAX_SUGGESTIONS) break;
  }
  return out;
}

function failure(errorCode, extra = {}) {
  return { ok: false, error_code: errorCode, ...extra };
}

async function postCompletion({
  fetchImpl, baseUrl, apiKey, model, messages, maxTokens, timeoutMs,
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: maxTokens,
        temperature: 0.4,
        stream: false,
      }),
      signal: controller.signal,
    });
    if (!response.ok) return failure('auto_draft_upstream_error', { upstream_status: response.status });
    let payload;
    try {
      payload = await response.json();
    } catch {
      return failure('auto_draft_upstream_invalid');
    }
    const content = payload?.choices?.[0]?.message?.content ?? payload?.choices?.[0]?.text ?? '';
    return { ok: true, content: typeof content === 'string' ? content : '' };
  } catch (error) {
    if (error?.name === 'AbortError') return failure('auto_draft_timeout');
    return failure('auto_draft_unreachable');
  } finally {
    clearTimeout(timer);
  }
}

export function createAutoDraftReplyRouter({
  store,
  fetchImpl = globalThis.fetch,
  log = null,
}) {
  if (!store) throw new TypeError('store is required');
  const report = asDiagnosticLog(log);
  const router = express.Router();
  const json = express.json({ limit: MAX_BODY_BYTES, strict: true });

  router.get('/settings', (_req, res) => {
    res.set('Cache-Control', 'no-store, private').json(store.settings());
  });

  router.patch('/settings', json, (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).set('Cache-Control', 'no-store')
        .json({ ok: false, error_code: 'auto_draft_invalid_request' });
    }
    if (typeof body.base_url === 'string' && body.base_url.trim() && normalizeBaseUrl(body.base_url) === null) {
      return res.status(400).set('Cache-Control', 'no-store')
        .json({ ok: false, error_code: 'auto_draft_base_url_invalid' });
    }
    // A new key needs an address to belong to. Clearing the address in the same
    // save is not one, so the key is refused instead of being kept unattached.
    const typedKey = typeof body.api_key === 'string' ? body.api_key.trim() : '';
    if (typedKey) {
      const target = body.base_url === undefined
        ? store.credentials().baseUrl
        : normalizeBaseUrl(body.base_url);
      if (!target) {
        return res.status(400).set('Cache-Control', 'no-store')
          .json({ ok: false, error_code: 'auto_draft_base_url_required' });
      }
    }
    try {
      const settings = store.update(body);
      return res.set('Cache-Control', 'no-store, private').json(settings);
    } catch (error) {
      if (error?.code === 'auto_draft_base_url_required') {
        return res.status(400).set('Cache-Control', 'no-store')
          .json({ ok: false, error_code: 'auto_draft_base_url_required' });
      }
      report?.('auto_draft_reply_settings_failed', { error: String(error?.message || error) });
      return res.status(500).set('Cache-Control', 'no-store')
        .json({ ok: false, error_code: 'auto_draft_settings_save_failed' });
    }
  });

  router.post('/test', json, async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const credentials = store.credentials();
    // The panel sends the address field as it stands. An explicitly blank one
    // is answered with a refusal and no outbound request: falling back to the
    // saved address would try the freshly typed key against the old endpoint.
    // Only a request that leaves the field out may reuse the saved address.
    const baseUrl = body.base_url === undefined
      ? normalizeBaseUrl(credentials.baseUrl)
      : normalizeBaseUrl(body.base_url);
    if (!baseUrl) {
      return res.status(400).set('Cache-Control', 'no-store')
        .json({ ok: false, error_code: 'auto_draft_base_url_invalid' });
    }
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : credentials.model;
    if (!model) {
      return res.status(400).set('Cache-Control', 'no-store')
        .json({ ok: false, error_code: 'auto_draft_model_missing' });
    }
    // A saved key is only ever sent to the address it was saved for: moving
    // the address in the panel and pressing "test" must not hand the old key
    // to a server that has never seen it.
    const typedKey = typeof body.api_key === 'string' ? body.api_key.trim() : '';
    const savedKey = credentials.apiKey && credentials.apiKeyBaseUrl === baseUrl ? credentials.apiKey : '';
    const apiKey = typedKey || savedKey;
    const result = await postCompletion({
      fetchImpl, baseUrl, apiKey, model,
      messages: [{ role: 'user', content: 'ping' }],
      maxTokens: 1,
      timeoutMs: CONNECT_TIMEOUT_MS,
    });
    if (!result.ok) {
      return res.status(200).set('Cache-Control', 'no-store').json({ ok: false, error_code: result.error_code });
    }
    return res.status(200).set('Cache-Control', 'no-store').json({ ok: true });
  });

  router.post('/suggest', json, async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const agentId = typeof body.agent_id === 'string' ? body.agent_id : '';
    if (!store.effectiveEnabled(agentId)) {
      return res.set('Cache-Control', 'no-store, private')
        .json({ ok: true, enabled: false, suggestions: [] });
    }
    const transcript = buildTranscript(body.messages);
    if (!transcript) {
      return res.set('Cache-Control', 'no-store, private')
        .json({ ok: true, enabled: true, suggestions: [] });
    }
    const credentials = store.credentials();
    const result = await postCompletion({
      fetchImpl,
      baseUrl: credentials.baseUrl,
      apiKey: credentials.apiKey,
      model: credentials.model,
      messages: suggestionRequestMessages(transcript),
      maxTokens: 120,
      timeoutMs: SUGGEST_TIMEOUT_MS,
    });
    if (!result.ok) {
      report?.('auto_draft_reply_suggest_failed', { error_code: result.error_code });
      return res.status(502).set('Cache-Control', 'no-store').json({ ok: false, error_code: result.error_code });
    }
    const suggestions = parseSuggestions(result.content);
    return res.set('Cache-Control', 'no-store, private')
      .json({ ok: true, enabled: true, suggestions });
  });

  router.use((error, _req, res, next) => {
    if (!['entity.too.large', 'entity.parse.failed'].includes(error?.type)) return next(error);
    return res.status(error.type === 'entity.too.large' ? 413 : 400)
      .set('Cache-Control', 'no-store')
      .json({ ok: false, error_code: 'auto_draft_invalid_request' });
  });

  return router;
}
