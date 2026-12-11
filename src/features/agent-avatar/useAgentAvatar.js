import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { AgentAvatarClient } from './avatarClient.js';
import { avatarLoadCoordinator } from './avatarLoadCoordinator.js';
import { agentIdentityKey } from './avatarPolicy.js';

const AVATAR_UPDATED_EVENT = 'hashi-workbench:avatar-updated';

function publishRecordUpdate(connectionId, endpointFingerprint, identityKey, record) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent(AVATAR_UPDATED_EVENT, {
    detail: { connectionId, endpointFingerprint, identityKey, record },
  }));
}

export function useAgentAvatar({ agent, connectionId, connectionScope, readOnly = false }) {
  const clientRef = useRef(null);
  const previousReadOnly = useRef(readOnly);
  if (!clientRef.current) clientRef.current = new AgentAvatarClient({});
  const client = clientRef.current;
  const key = agentIdentityKey(agent);
  const endpointFingerprint = connectionScope ? fingerprintText(String(connectionScope).trim()) : '';
  const context = { connectionId: connectionId || '', connectionScope: connectionScope || '' };
  const loadKey = useMemo(() => JSON.stringify([context.connectionId, endpointFingerprint, key]),
    [context.connectionId, endpointFingerprint, key]);
  const [record, setRecord] = useState(() => avatarLoadCoordinator.peek(loadKey) || null);

  const acceptRecord = useCallback((next) => {
    avatarLoadCoordinator.store(loadKey, next);
    setRecord(next);
    publishRecordUpdate(context.connectionId, endpointFingerprint, key, next);
    return next;
  }, [context.connectionId, endpointFingerprint, key, loadKey]);

  const ensure = useCallback(async () => {
    if (!context.connectionId || !endpointFingerprint || !key) {
      setRecord(null);
      return null;
    }
    const next = await avatarLoadCoordinator.load(loadKey, () => client.ensure(context, key));
    return acceptRecord(next);
  }, [acceptRecord, client, context.connectionId, context.connectionScope, endpointFingerprint, key, loadKey, readOnly]);

  const setMode = useCallback(async (mode) => {
    const next = await client.setMode(context, key, mode);
    return acceptRecord(next);
  }, [acceptRecord, client, context.connectionId, context.connectionScope, key]);

  const setSystemAvatar = useCallback(async (systemAvatarId) => {
    const next = await client.setSystemAvatar(context, key, systemAvatarId);
    return acceptRecord(next);
  }, [acceptRecord, client, context.connectionId, context.connectionScope, key]);

  const upload = useCallback(async (file) => {
    const next = await client.upload(context, key, file);
    return acceptRecord(next);
  }, [acceptRecord, client, context.connectionId, context.connectionScope, key]);

  const loadCatalogue = useCallback(() => client.catalogue(context), [client, context.connectionId, context.connectionScope]);

  const setEnabledPacks = useCallback((enabledPackIds) => client.setEnabledPacks(context, enabledPackIds),
    [client, context.connectionId, context.connectionScope]);

  const reshuffleAutomatic = useCallback(async () => {
    const updated = await client.reshuffleAutomatic(context);
    for (const [identityKey, next] of Object.entries(updated)) {
      avatarLoadCoordinator.store(JSON.stringify([context.connectionId, endpointFingerprint, identityKey]), next);
      publishRecordUpdate(context.connectionId, endpointFingerprint, identityKey, next);
      if (identityKey === key) setRecord(next);
    }
    return updated;
  }, [client, context.connectionId, context.connectionScope, endpointFingerprint, key]);

  useEffect(() => {
    let cancelled = false;
    if (!context.connectionId || !endpointFingerprint || !key) {
      setRecord(null);
      return undefined;
    }
    if (previousReadOnly.current !== readOnly) {
      previousReadOnly.current = readOnly;
      avatarLoadCoordinator.invalidate(loadKey);
    }
    setRecord(avatarLoadCoordinator.peek(loadKey) || null);
    avatarLoadCoordinator.load(loadKey, () => client.ensure(context, key))
      .then((next) => { if (!cancelled) setRecord(next); })
      .catch(() => { if (!cancelled) setRecord(null); });
    return () => { cancelled = true; };
  }, [client, context.connectionId, context.connectionScope, endpointFingerprint, key, loadKey, readOnly]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    const onUpdated = (event) => {
      const detail = event?.detail;
      if (!detail || detail.connectionId !== context.connectionId || detail.endpointFingerprint !== endpointFingerprint || detail.identityKey !== key) return;
      avatarLoadCoordinator.store(loadKey, detail.record || null);
      setRecord(detail.record || null);
    };
    window.addEventListener(AVATAR_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(AVATAR_UPDATED_EVENT, onUpdated);
  }, [context.connectionId, endpointFingerprint, key, loadKey]);

  return {
    record,
    ensure,
    setMode,
    setSystemAvatar,
    upload,
    loadCatalogue,
    setEnabledPacks,
    reshuffleAutomatic,
  };
}
