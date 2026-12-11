import { useRosterLayout } from './useRosterLayout.js';

export function useRosterWorkbench({ hashi, hashiSelecting, view, refreshMode }) {
  const activeConnection = hashi.connections?.find(item => item.id === hashi.active_connection);
  const connectionScope = activeConnection?.remote_url || '';
  const connectionRenderKey = `${hashi.active_connection || 'default'}:${connectionScope}`;
  const roster = useRosterLayout({
    connectionId: hashiSelecting ? null : hashi.active_connection,
    connectionScope,
    visible: view === 'workspace' || view === 'telegram',
    refreshMode,
  });
  return { activeConnection, connectionRenderKey, connectionScope, roster };
}
