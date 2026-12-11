import { normalizeAvatarCatalogue, normalizeUserProfile } from './userProfilePolicy.js';

export class UserProfileClientError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = 'UserProfileClientError';
    this.code = code;
    this.status = status;
  }
}

export class UserProfileClient {
  constructor({ fetchImpl = globalThis.fetch, timeoutMs = 12000 } = {}) {
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async request(path, options = {}) {
    if (typeof this.fetchImpl !== 'function') {
      throw new UserProfileClientError('profile_fetch_unavailable', 'Profile service is unavailable.');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(path, {
        ...options,
        cache: 'no-store',
        signal: controller.signal,
        headers: { ...(options.headers || {}) },
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new UserProfileClientError(
          payload.error_code || 'profile_request_failed',
          payload.error || payload.error_code || 'Profile request failed.',
          response.status,
        );
      }
      return payload;
    } finally {
      clearTimeout(timer);
    }
  }

  async get() {
    const payload = await this.request('/api/user-profile');
    return normalizeUserProfile(payload.profile);
  }

  async put(body) {
    const payload = await this.request('/api/user-profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return normalizeUserProfile(payload.profile);
  }

  async upload(file, expectedRevision) {
    const form = new FormData();
    form.append('avatar', file);
    form.append('expected_revision', String(expectedRevision));
    const payload = await this.request('/api/user-profile/avatar', {
      method: 'POST',
      body: form,
    });
    return normalizeUserProfile(payload.profile);
  }

  async catalogue() {
    // One source of truth: the server catalogue knows both the bundled packs
    // and the packs the user added on this machine. The static manifest is the
    // offline fallback, so a Workbench without a connection still offers the
    // bundled library exactly as before.
    const [bundled, user] = await Promise.all([
      this.request('/avatars/manifest.json').catch(() => null),
      this.request('/api/user-avatars').catch(() => null),
    ]);
    if (!bundled) throw new UserProfileClientError('avatar_catalogue_failed', 'Avatar library is unavailable.');
    return normalizeAvatarCatalogue({
      version: 2,
      packs: [...(bundled.packs || []), ...((user && user.packs) || [])],
    });
  }
}
