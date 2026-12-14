const groups = new Map([
  ['remote_process_down', 'listener'], ['loopback_only_bind', 'listener'],
  ['listening_port_mismatch', 'listener'], ['port_owned_by_other_process', 'listener'],
  ['peer_route_port_mismatch', 'listener'], ['firewall_explicitly_blocked', 'firewall'],
  ['identity_mismatch', 'identity'], ['authentication_rejected', 'identity'],
  ['shared_credential_required', 'identity'], ['tcp_connection_refused', 'network'],
  ['network_unreachable', 'network'], ['tcp_connection_timeout', 'timeout'],
  ['remote_response_timeout', 'timeout'], ['tls_handshake_failed', 'tls'],
]);

export function peerConnectivityStatus(peer, text) {
  if (!peer) return '';
  if (peer.transport === 'relay') {
    return peer.status === 'one_way' ? text.relay + ' · ' + text.oneWay : text.relay;
  }
  if (peer.transport === 'direct') return text.direct;
  if (peer.status === 'one_way') return text.oneWay;
  if (peer.status === 'disconnected') return text.disconnected;
  if (peer.status === 'degraded') return text.degraded;
  return text.unknown;
}

export function peerConnectivityDetail(peer, text, deviceName) {
  if (!peer) return null;
  const recovery = peer.switch_back_pending
    ? text.recovery.switchBack
    : text.recovery[peer.recovery] || '';
  const fault = peer.status === 'one_way' ? peer.fault : null;
  if (!fault) return recovery ? { recovery } : null;
  const type = groups.get(fault.reason_code) || 'unknown';
  return {
    direction: text.direction.replace('{source}', deviceName(fault.source)).replace('{target}', deviceName(fault.target)),
    affected: fault.fault_instance ? text.affected.replace('{device}', deviceName(fault.fault_instance)) : text.unlocated,
    reason: text.reasons[type],
    action: text.actions[type] || text.actions.network,
    recovery,
  };
}
