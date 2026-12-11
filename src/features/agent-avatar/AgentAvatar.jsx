import { useEffect, useState } from 'react';
import { useAgentAvatar } from './useAgentAvatar.js';
import { agentIdentityKey, avatarImageSource, avatarInitials } from './avatarPolicy.js';

export function AgentAvatarFace({ agent, record, connectionId, connectionScope, fallbackLabel, fallbackWhenUnavailable = false }) {
  const label = fallbackLabel || agent?.displayName || agent?.name || agent?.id || '';
  const [imageFailed, setImageFailed] = useState(false);
  const source = avatarImageSource(record, agentIdentityKey(agent), { connectionId, connectionScope });

  useEffect(() => { setImageFailed(false); }, [source]);

  if (record?.mode === 'none') return null;
  if (!record) return fallbackWhenUnavailable ? avatarInitials(label) : null;
  if (record.mode === 'initials' || !source || imageFailed) return avatarInitials(label);
  return <img src={source} alt="" onError={() => setImageFailed(true)} />;
}

export default function AgentAvatar({ agent, connectionId, connectionScope, fallbackLabel, readOnly = false }) {
  const { record } = useAgentAvatar({ agent, connectionId, connectionScope, readOnly });
  return <AgentAvatarFace agent={agent} record={record} connectionId={connectionId} connectionScope={connectionScope} fallbackLabel={fallbackLabel} fallbackWhenUnavailable />;
}
