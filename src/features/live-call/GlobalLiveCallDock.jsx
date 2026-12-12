import { useRef } from 'react';
import { LiveCallCard } from './LiveCallUI.jsx';
import { useLiveCallWindow } from './useLiveCallWindow.js';
import { translateText } from '../translate/translateText.js';

export default function GlobalLiveCallDock({ liveCall, agents = [], connectionId = '', connectionScope = '',
  language = 'en', hidden = false, onOpenSetup = null }) {
  const callWindow = useLiveCallWindow(!hidden && liveCall?.panelVisible, { expandedHeight: 640 });
  const identityRef = useRef(null);
  if (hidden || !liveCall?.panelVisible || !liveCall.projection?.scope?.agent_id) return null;
  const scope = liveCall.projection.scope;
  const agentId = scope.agent_id;
  const owner = JSON.stringify([scope.connection_id, scope.connection_scope || '', agentId]);
  const key = JSON.stringify([owner, scope.call_id]);
  const selectedSource = connectionId === scope.connection_id && connectionScope === (scope.connection_scope || '');
  const selectedAgent = selectedSource ? agents.find(item => item.id === agentId) : null;
  if (identityRef.current?.key !== key || (!identityRef.current?.known && selectedAgent)) {
    const previous = identityRef.current?.owner === owner ? identityRef.current : null;
    const candidate = selectedAgent || previous?.agent;
    identityRef.current = { key, owner, known: Boolean(selectedAgent || previous?.known), agent: {
      id: agentId, name: candidate?.name, displayName: candidate?.displayName || candidate?.display_name || candidate?.name || agentId,
    } };
  }
  const agent = identityRef.current.agent;
  const displayName = liveCall.entrypoint === 'translate' ? translateText(language).title : agent?.displayName || agent?.name || agentId;
  return <aside className="live-call-global-owner" data-live-call-window="true"
    style={callWindow.style}>
    <LiveCallCard
      projection={liveCall.projection}
      language={language}
      displayName={displayName}
      instanceLabel={scope.instance_id || scope.connection_id || ''}
      agent={agent}
      connectionId={liveCall.projection.scope.connection_id || ''}
      connectionScope={liveCall.projection.scope.connection_scope || ''}
      elapsedMs={liveCall.elapsedMs}
      muted={liveCall.muted}
      ending={liveCall.ending}
      reconnecting={liveCall.reconnecting}
      onReconnect={liveCall.reconnectCall}
      onMute={liveCall.toggleMute}
      onEnd={liveCall.endCall}
      onMinimize={callWindow.minimize}
      finalizing={liveCall.finalizing}
      hangupRetryAvailable={liveCall.hangupRetryAvailable}
      playbackBlocked={liveCall.playbackBlocked}
      onEnablePlayback={liveCall.enablePlayback}
      onDismiss={liveCall.dismissCallPresentation}
      onOpenSetup={onOpenSetup}
      callWindow={callWindow}
    />
  </aside>;
}
