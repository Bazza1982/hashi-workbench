import { useEffect } from 'react';
export function desktopContextProjection(controller) {
  const { hashi, telegramActiveId, agents, stateMap, language } = controller;
  const connection = hashi.connections?.find(c => c.id === hashi.active_connection);
  const agent = agents.find(a => a.id === telegramActiveId);
  const state = stateMap[telegramActiveId] || {};
  const taskState = state.requestActivity?.state || state.requestActivity?.status || (state.busy ? 'working' : 'idle');
  return {connection_id:connection?.id || '',remote_url:connection?.remote_url || '',
    authorization_namespace:connection?.authorization_namespace || hashi.authorization_namespace || '',
    authenticated_instance_id:connection?.authenticated_instance_id || hashi.authenticated_instance_id || '',
    connection_epoch:Number.isSafeInteger(connection?.connection_epoch)?connection.connection_epoch
      :Number.isSafeInteger(hashi.connection_epoch)?hashi.connection_epoch:null,
    agent_id:agent?.id || '',agent_label:agent?.displayName || agent?.display_name || agent?.id || '',
    session_id:state.sessionId || '',context_generation:state.contextGeneration ?? null,language,task_state:taskState};
}
export function useDesktopProjection(controller) {
  const { hashi, telegramActiveId, agents, stateMap, language } = controller;
  const connection = hashi.connections?.find(c => c.id === hashi.active_connection);
  const agent = agents.find(a => a.id === telegramActiveId);
  const state = stateMap[telegramActiveId] || {};
  const taskState = state.requestActivity?.state || state.requestActivity?.status || (state.busy ? 'working' : 'idle');
  useEffect(() => {
    const desktop = globalThis.hashiDesktop;
    if (!desktop) return;
    desktop.setContext(desktopContextProjection(controller)).catch(()=>{});
  }, [connection?.id,connection?.remote_url,connection?.authorization_namespace,
    connection?.authenticated_instance_id,connection?.connection_epoch,
    hashi.authorization_namespace,hashi.authenticated_instance_id,hashi.connection_epoch,
    agent?.id,agent?.displayName,agent?.display_name,state.sessionId,state.contextGeneration,language,taskState]);
}
