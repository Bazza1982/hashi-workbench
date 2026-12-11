import { fingerprintText } from '../../../shared/chat_draft_contract.js';

export function avatarConnectionHeaders(connectionId, connectionScope) {
  const scope = String(connectionScope || '').trim();
  return {
    'X-Workbench-Connection-Id': String(connectionId || '').trim(),
    'X-Workbench-Connection-Scope': scope ? fingerprintText(scope) : '',
  };
}

export class AgentAvatarClient {
  constructor({ fetchImpl = globalThis.fetch.bind(globalThis), timeoutMs = 12000 } = {}) {
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async request(path, options = {}, { connectionId, connectionScope }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const init = {
        ...options,
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          ...avatarConnectionHeaders(connectionId, connectionScope),
          ...(options.headers || {}),
        },
      };
      return await this.fetchImpl(path, init);
    } finally {
      clearTimeout(timer);
    }
  }

  async ensure(context, identityKey) {
    const response = await this.request(
      `/api/agents/${encodeURIComponent(identityKey)}/avatar/ensure`,
      { method: 'POST' },
      context,
    );
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error_code || 'avatar_ensure_failed');
    return payload.avatar || null;
  }

  async list(context) {
    const response = await this.request('/api/agent-avatars', { method: 'GET' }, context);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error_code || 'avatar_list_failed');
    return payload.avatars || {};
  }

  async catalogue(context) {
    const response = await this.request('/api/avatar-catalogue', { method: 'GET' }, context);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error_code || 'avatar_catalogue_failed');
    return {
      catalogue: payload.catalogue || { packs: [], avatars: [] },
      enabledPackIds: Array.isArray(payload.enabled_pack_ids) ? payload.enabled_pack_ids : [],
    };
  }

  async setEnabledPacks(context, enabledPackIds) {
    const response = await this.request('/api/avatar-packs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled_pack_ids: enabledPackIds }),
    }, context);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error_code || 'avatar_packs_failed');
    return Array.isArray(payload.enabled_pack_ids) ? payload.enabled_pack_ids : [];
  }

  async reshuffleAutomatic(context) {
    const response = await this.request('/api/avatar-packs/shuffle', { method: 'POST' }, context);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error_code || 'avatar_reshuffle_failed');
    return payload.avatars || {};
  }

  async setMode(context, identityKey, mode) {
    const response = await this.request(`/api/agents/${encodeURIComponent(identityKey)}/avatar/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    }, context);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error_code || 'avatar_mode_failed');
    return payload.avatar || null;
  }

  async setSystemAvatar(context, identityKey, systemAvatarId) {
    const response = await this.request(`/api/agents/${encodeURIComponent(identityKey)}/avatar/system`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ system_avatar_id: systemAvatarId }),
    }, context);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error_code || 'avatar_system_failed');
    return payload.avatar || null;
  }

  async upload(context, identityKey, file) {
    const form = new FormData();
    form.append('avatar', file);
    const response = await this.request(`/api/agents/${encodeURIComponent(identityKey)}/avatar`, { method: 'POST', body: form }, context);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error_code || 'avatar_upload_failed');
    return payload.avatar || null;
  }
}
