const en = {
  direct: 'Direct connection', relay: 'Exchange relay', oneWay: 'One-way fault', unknown: 'Path unverified',
  disconnected: 'Disconnected', degraded: 'Connection degraded',
  direction: '{source} → {target}', affected: 'Fault on {device}', unlocated: 'Fault location unconfirmed',
  reasons: {
    listener: 'Remote is not listening on the expected address or port.',
    firewall: 'The destination firewall blocks this connection.',
    identity: 'The device identity or connection credential could not be verified.',
    network: 'The destination did not accept the network connection.',
    timeout: 'The destination did not answer in time.',
    tls: 'The devices could not establish a secure connection.',
    unknown: 'This direction could not be verified.',
  },
  actions: {
    listener: 'Check the Remote service and its configured address and port.',
    firewall: 'Review the destination’s inbound firewall rules.',
    identity: 'Verify the instance and its connection credential.',
    network: 'Check the destination service and LAN route.',
  },
  recovery: {
    requesting_peer_diagnosis: 'Starting automatic recovery',
    waiting_for_peer: 'Waiting for peer diagnostics',
    diagnosing: 'Diagnosing the connection',
    checking_local_policy: 'Checking local recovery policy',
    rechecking: 'Verifying both directions',
    verified: 'Recovery verified',
    unverified: 'Recovery unverified',
    switchBack: 'Waiting for a stable direct path',
  },
};
const zhCN = {
  direct: '直连', relay: 'Exchange 中继', oneWay: '单向异常', unknown: '路径待验证',
  disconnected: '未连接', degraded: '连接异常',
  direction: '{source} → {target}', affected: '故障设备为 {device}', unlocated: '故障设备待确认',
  reasons: {
    listener: 'Remote 未在预期地址或端口监听。', firewall: '目标设备的防火墙阻断了这条连接。',
    identity: '无法验证设备身份或连接凭据。', network: '目标设备未接受网络连接。',
    timeout: '目标设备响应超时。', tls: '两台设备未能建立安全连接。', unknown: '这一方向的连接待验证。',
  },
  actions: {
    listener: '检查 Remote 服务及其监听地址和端口。', firewall: '查看目标设备的入站防火墙规则。',
    identity: '核对设备实例和连接凭据。', network: '检查目标服务和局域网路径。',
  },
  recovery: {
    requesting_peer_diagnosis: '正在启动自动恢复', waiting_for_peer: '等待对端完成诊断',
    diagnosing: '正在诊断连接', checking_local_policy: '正在核对本机恢复策略',
    rechecking: '正在复验双向连接', verified: '恢复已验证', unverified: '恢复待验证',
    switchBack: '等待直连路径稳定',
  },
};
const zhTW = {
  direct: '直連', relay: 'Exchange 中繼', oneWay: '單向異常', unknown: '路徑待驗證',
  disconnected: '未連線', degraded: '連線異常',
  direction: '{source} → {target}', affected: '故障裝置為 {device}', unlocated: '故障裝置待確認',
  reasons: {
    listener: 'Remote 未在預期位址或連接埠監聽。', firewall: '目標裝置的防火牆封鎖了這條連線。',
    identity: '無法驗證裝置身分或連線憑證。', network: '目標裝置未接受網路連線。',
    timeout: '目標裝置回應逾時。', tls: '兩台裝置未能建立安全連線。', unknown: '這個方向的連線待驗證。',
  },
  actions: {
    listener: '檢查 Remote 服務及其監聽位址和連接埠。', firewall: '查看目標裝置的輸入防火牆規則。',
    identity: '核對裝置執行個體和連線憑證。', network: '檢查目標服務和區域網路路徑。',
  },
  recovery: {
    requesting_peer_diagnosis: '正在啟動自動復原', waiting_for_peer: '等待對端完成診斷',
    diagnosing: '正在診斷連線', checking_local_policy: '正在核對本機復原原則',
    rechecking: '正在複驗雙向連線', verified: '已確認復原', unverified: '復原待驗證',
    switchBack: '等待直連路徑穩定',
  },
};
const ja = {
  direct: '直接接続', relay: 'Exchange リレー', oneWay: '片方向の障害', unknown: '経路は未確認',
  disconnected: '未接続', degraded: '接続に問題あり',
  direction: '{source} → {target}', affected: '{device} で障害を確認', unlocated: '障害箇所は未特定',
  reasons: {
    listener: 'Remote が想定のアドレスまたはポートで待ち受けていません。',
    firewall: '接続先のファイアウォールが接続を遮断しています。',
    identity: 'デバイスの識別情報または接続資格情報を確認できません。',
    network: '接続先がネットワーク接続を受け付けませんでした。',
    timeout: '接続先の応答がタイムアウトしました。',
    tls: 'デバイス間で安全な接続を確立できませんでした。',
    unknown: 'この方向の接続は未確認です。',
  },
  actions: {
    listener: 'Remote サービスと待ち受けアドレス、ポートを確認してください。',
    firewall: '接続先の受信ファイアウォール規則を確認してください。',
    identity: 'インスタンスと接続資格情報を確認してください。',
    network: '接続先のサービスと LAN 経路を確認してください。',
  },
  recovery: {
    requesting_peer_diagnosis: '自動復旧を開始中', waiting_for_peer: '相手側の診断を待機中',
    diagnosing: '接続を診断中', checking_local_policy: 'ローカルの復旧ポリシーを確認中',
    rechecking: '双方向の接続を再確認中', verified: '復旧を確認済み', unverified: '復旧は未確認',
    switchBack: '直接接続の安定を待機中',
  },
};

export function peerConnectivityText(language) {
  return ({ en, 'zh-CN': zhCN, 'zh-TW': zhTW, ja })[language] || en;
}
