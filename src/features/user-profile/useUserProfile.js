import { useCallback, useEffect, useRef, useState } from 'react';
import { defaultUserProfile, normalizeUserProfile, profileStorageKey } from './userProfilePolicy.js';
import { UserProfileClient } from './userProfileClient.js';

const USER_PROFILE_UPDATED_EVENT = 'hashi-workbench:user-profile-updated';

function readCachedProfile() {
  try {
    return normalizeUserProfile(JSON.parse(localStorage.getItem(profileStorageKey()) || 'null'));
  } catch {
    return defaultUserProfile();
  }
}

function writeCachedProfile(profile) {
  try { localStorage.setItem(profileStorageKey(), JSON.stringify(profile)); } catch {}
}

function publishProfile(profile, source) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent(USER_PROFILE_UPDATED_EVENT, { detail: { profile, source } }));
}

export function useUserProfile({ readOnly = false } = {}) {
  const clientRef = useRef(null);
  if (!clientRef.current) clientRef.current = new UserProfileClient({});
  const client = clientRef.current;
  const [profile, setProfile] = useState(() => readCachedProfile());
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState('');
  const profileRef = useRef(profile);
  const sourceRef = useRef({});
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  const acceptProfile = useCallback((value) => {
    const next = normalizeUserProfile(value);
    profileRef.current = next;
    setProfile(next);
    writeCachedProfile(next);
    publishProfile(next, sourceRef.current);
    return next;
  }, []);

  const refresh = useCallback(async () => {
    setStatus('loading');
    try {
      const next = await client.get();
      acceptProfile(next);
      setError('');
      setStatus('ready');
      return next;
    } catch (caught) {
      setStatus('offline');
      setError(String(caught?.message || 'Profile service is unavailable.'));
      return profileRef.current;
    }
  }, [acceptProfile, client]);

  useEffect(() => {
    let cancelled = false;
    void refresh().then(() => { if (cancelled) return; });
    return () => { cancelled = true; };
  }, [refresh]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onOnline = () => { void refresh(); };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [refresh]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onUpdated = (event) => {
      const next = event?.detail?.profile;
      if (next && event?.detail?.source !== sourceRef.current) acceptProfile(next);
    };
    window.addEventListener(USER_PROFILE_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(USER_PROFILE_UPDATED_EVENT, onUpdated);
  }, [acceptProfile]);

  const save = useCallback(async (changes) => {
    if (readOnlyRef.current) throw new Error('Profile is read-only while offline.');
    setStatus('saving');
    setError('');
    try {
      const next = await client.put({
        expected_revision: profileRef.current.revision,
        ...changes,
      });
      acceptProfile(next);
      setStatus('ready');
      return next;
    } catch (caught) {
      if (caught?.code === 'profile_revision_conflict') {
        try { acceptProfile(await client.get()); } catch {}
      }
      setStatus('ready');
      setError(String(caught?.message || 'Profile could not be saved.'));
      throw caught;
    }
  }, [acceptProfile, client]);

  const upload = useCallback(async (file) => {
    if (readOnlyRef.current) throw new Error('Profile is read-only while offline.');
    setStatus('saving');
    setError('');
    try {
      const next = await client.upload(file, profileRef.current.revision);
      acceptProfile(next);
      setStatus('ready');
      return next;
    } catch (caught) {
      if (caught?.code === 'profile_revision_conflict') {
        try { acceptProfile(await client.get()); } catch {}
      }
      setStatus('ready');
      setError(String(caught?.message || 'Profile photo could not be saved.'));
      throw caught;
    }
  }, [acceptProfile, client]);

  const setDisplayName = useCallback((displayName) => save({ display_name: displayName }), [save]);
  const setAvatar = useCallback((mode, systemAvatarId = null) => save({
    avatar: { mode, ...(mode === 'system' ? { system_avatar_id: systemAvatarId } : {}) },
  }), [save]);
  const loadCatalogue = useCallback(() => client.catalogue(), [client]);

  return {
    profile,
    status,
    error,
    readOnly,
    refresh,
    save,
    setDisplayName,
    setAvatar,
    upload,
    loadCatalogue,
  };
}
