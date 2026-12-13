const en={
  offline:"Offline reading is active. Return online to configure or start a service.",
  discovery:"Service discovery path",
  advanced:"Advanced connection settings",
  missingKey:"The API key is not configured.",
  accessDenied:"This connection cannot change instance API settings.",
  sessionExpired:"Workbench connection authentication failed. Sign in again or check the HASHI connection.",
  rateLimited:"The service is rate limited or its quota is exhausted. Check the service account before retrying.",
  disabled:"This service is disabled in the instance settings.",
  callAvailabilityVerified:'Call is enabled for this connection.',
  callAvailabilityDisabled:'Call is disabled for this connection.',
  callAvailabilityStale:'Call availability could not be refreshed; the last result may be out of date.',
  callAvailabilityUnknown:'Call availability has not been verified.',
  callTargetUnavailable:'The default Call service target (voice/speech configuration) is unavailable. Check call_profiles.json and voice_catalog.json on the server.',
  incompatible:"The service does not provide the required API or model. Check the service configuration.",
  phone:'Phone service',call:'Call service',translate:'Interpretation service',
  title:'Status and API settings',loading:'Loading service settings…',notConnected:'Service is not connected.',
  configured:'Service is configured. You can use it without a prior connection test.',
  busy:'Another call or recording is using audio. Settings remain available; finish it before starting.',
  entryBusy:'Another call or recording is using audio. Finish it, then start again.',
  settings:'Service configuration',test:'Test connection',testing:'Testing connection…',
  key:'API key',save:'Save API key',shared:'This credential is shared by services using the same API in this HASHI instance. Existing keys are never displayed.',
  saved:'Settings saved.',refresh:'Reload settings',close:'Close',start:'Start',
  failed:'Could not read service settings. Check the connection and reload.',
  unknown:'The save outcome is unknown. Reload to check the saved state before another change.',
  changed:'Settings changed elsewhere. Reload before saving again.',
  rejected:'Authentication was rejected. Check the API key and service permissions.',
  unreachable:'The service could not be reached. Check its address and network.',
  unsupported:'This service has no supported connection test. It can still be used directly.',
  scope:'A connection test checks API access only. It does not test microphone, playback or a complete call.',
  passed:'API connection succeeded.',testFailed:'API connection failed.',
  commandFailed:'Service settings could not be loaded. Reload to try again.',
  menuExpired:'These choices expired. Reload settings.',
  externalKey:'This credential is managed by the instance environment.',
  node:'Compute node ID',endpoint:'Service address',location:'Location',local:'This machine',lan:'Local network',
  service:'Service ID',authentication:'This service requires an API key',saveService:'Save service connection',
};
const zh={
  offline:"当前为离线阅读模式，恢复在线后才能配置或开始使用服务。",
  discovery:"服务发现路径",
  advanced:"高级连接设置",
  missingKey:"尚未配置 API 密钥。",
  accessDenied:"当前连接没有修改实例 API 设置的权限。",
  sessionExpired:"Workbench 连接认证失败，请重新登录或检查 HASHI 连接。",
  rateLimited:"服务限流或额度不足，请检查服务账户后重试。",
  disabled:"实例设置中尚未启用此服务。",
  callAvailabilityVerified:'当前连接已启用通话。',
  callAvailabilityDisabled:'当前连接未启用通话。',
  callAvailabilityStale:'无法更新通话状态，上次结果可能已过期。',
  callAvailabilityUnknown:'尚未确认通话状态。',
  callTargetUnavailable:'当前默认通话服务目标（语音/识别配置）不可用，请在服务端检查 call_profiles.json 与 voice_catalog.json 配置。',
  incompatible:"服务未提供所需的接口或模型，请检查服务配置。",
  phone:'Phone 语音服务',call:'Call 通话服务',translate:'同声传译服务',
  title:'状态与 API 设置',loading:'正在读取服务设置…',notConnected:'尚未连接服务。',
  configured:'服务已配置，无须先测试连接即可使用。',
  busy:'其他通话或录音正在占用音频。您仍可查看设置，结束后再开始。',
  entryBusy:'其他通话或录音正在占用音频，结束后再开始。',
  settings:'服务配置',test:'测试连接',testing:'正在测试连接…',
  key:'API 密钥',save:'保存 API 密钥',shared:'此密钥由当前 HASHI 实例中使用同一 API 的服务共享。已保存的密钥不会显示。',
  saved:'设置已保存。',refresh:'重新读取设置',close:'关闭',start:'开始使用',
  failed:'无法读取服务设置，请检查连接后重试。',
  unknown:'保存结果尚未确认，请重新读取已保存的设置，再决定是否修改。',
  changed:'设置已被其他地方修改，请重新读取后再保存。',
  rejected:'认证被拒绝，请检查 API 密钥及服务权限。',
  unreachable:'无法连接服务，请检查服务地址及网络。',
  unsupported:'此服务暂不支持连接测试，仍可直接使用。',
  scope:'连接测试仅检查 API 访问，不代表麦克风、声音播放或完整通话已通过测试。',
  passed:'API 连接成功。',testFailed:'API 连接失败。',
  commandFailed:'无法读取服务配置选项，请重新读取。',
  menuExpired:'这些选项已过期，请重新读取设置。',
  externalKey:'此密钥由实例环境管理。',
  node:'Compute 节点 ID',endpoint:'服务地址',location:'位置',local:'本机',lan:'局域网',
  service:'服务 ID',authentication:'此服务需要 API 密钥',saveService:'保存服务连接',
};
const tw={
  offline:"目前為離線閱讀模式，恢復連線後才能設定或開始使用服務。",
  discovery:"服務探索路徑",
  advanced:"進階連線設定",
  missingKey:"尚未設定 API 金鑰。",
  accessDenied:"目前連線沒有修改執行個體 API 設定的權限。",
  sessionExpired:"Workbench 連線驗證失敗，請重新登入或檢查 HASHI 連線。",
  rateLimited:"服務限流或額度不足，請檢查服務帳戶後重試。",
  disabled:"執行個體設定中尚未啟用此服務。",
  callAvailabilityVerified:'目前連線已啟用通話。',
  callAvailabilityDisabled:'目前連線未啟用通話。',
  callAvailabilityStale:'無法更新通話狀態，上次結果可能已過期。',
  callAvailabilityUnknown:'尚未確認通話狀態。',
  callTargetUnavailable:'目前預設通話服務目標（語音/辨識設定）無法使用，請在伺服器端檢查 call_profiles.json 與 voice_catalog.json 設定。',
  incompatible:"服務未提供所需的介面或模型，請檢查服務設定。",
  phone:'Phone 語音服務',call:'Call 通話服務',translate:'同步口譯服務',
  title:'狀態與 API 設定',loading:'正在讀取服務設定…',notConnected:'尚未連接服務。',
  configured:'服務已設定，無須先測試連線即可使用。',
  busy:'其他通話或錄音正在使用音訊。您仍可查看設定，結束後再開始。',
  entryBusy:'其他通話或錄音正在使用音訊，結束後再開始。',
  settings:'服務設定',test:'測試連線',testing:'正在測試連線…',
  key:'API 金鑰',save:'儲存 API 金鑰',shared:'此金鑰由目前 HASHI 執行個體中使用同一 API 的服務共用。已儲存的金鑰不會顯示。',
  saved:'設定已儲存。',refresh:'重新讀取設定',close:'關閉',start:'開始使用',
  failed:'無法讀取服務設定，請檢查連線後重試。',
  unknown:'儲存結果尚未確認，請重新讀取已儲存的設定，再決定是否修改。',
  changed:'設定已在其他地方修改，請重新讀取後再儲存。',
  rejected:'驗證遭拒，請檢查 API 金鑰及服務權限。',
  unreachable:'無法連接服務，請檢查服務位址及網路。',
  unsupported:'此服務暫不支援連線測試，仍可直接使用。',
  scope:'連線測試僅檢查 API 存取，不代表麥克風、聲音播放或完整通話已通過測試。',
  passed:'API 連線成功。',testFailed:'API 連線失敗。',
  commandFailed:'無法讀取服務設定選項，請重新讀取。',
  menuExpired:'這些選項已過期，請重新讀取設定。',
  externalKey:'此金鑰由執行個體環境管理。',
  node:'Compute 節點 ID',endpoint:'服務位址',location:'位置',local:'本機',lan:'區域網路',
  service:'服務 ID',authentication:'此服務需要 API 金鑰',saveService:'儲存服務連線',
};
const ja={
  offline:"オフライン閲覧中です。オンラインに戻ってからサービスを設定または開始してください。",
  discovery:"サービス検出パス",
  advanced:"接続の詳細設定",
  missingKey:"API キーが設定されていません。",
  accessDenied:"この接続にはインスタンスの API 設定を変更する権限がありません。",
  sessionExpired:"Workbench 接続の認証に失敗しました。再ログインするか HASHI 接続を確認してください。",
  rateLimited:"サービスの制限または割当量に達しました。アカウントを確認してから再試行してください。",
  disabled:"インスタンス設定でこのサービスが無効になっています。",
  callAvailabilityVerified:'この接続では通話が有効です。',
  callAvailabilityDisabled:'この接続では通話が無効です。',
  callAvailabilityStale:'通話の状態を更新できません。前回の結果は古い可能性があります。',
  callAvailabilityUnknown:'通話の状態は確認されていません。',
  callTargetUnavailable:'既定の通話サービス対象（音声/認識設定）を利用できません。サーバー側の call_profiles.json と voice_catalog.json の設定を確認してください。',
  incompatible:"必要な API またはモデルがありません。サービス設定を確認してください。",
  phone:'Phone 音声サービス',call:'Call 通話サービス',translate:'同時通訳サービス',
  title:'状態と API 設定',loading:'サービス設定を読み込み中…',notConnected:'サービスに接続されていません。',
  configured:'サービスは設定済みです。接続テストを行わずに利用できます。',
  busy:'別の通話または録音が音声を使用中です。設定は確認できます。終了してから開始してください。',
  entryBusy:'別の通話または録音が音声を使用中です。終了してから開始してください。',
  settings:'サービス設定',test:'接続テスト',testing:'接続をテスト中…',
  key:'API キー',save:'API キーを保存',shared:'このキーは現在の HASHI インスタンスで同じ API を使うサービス間で共有されます。保存済みキーは表示しません。',
  saved:'設定を保存しました。',refresh:'設定を再読み込み',close:'閉じる',start:'利用を開始',
  failed:'サービス設定を読み込めません。接続を確認して再試行してください。',
  unknown:'保存結果を確認できません。保存済み設定を再読み込みしてから変更してください。',
  changed:'設定が別の場所で変更されました。再読み込みしてから保存してください。',
  rejected:'認証が拒否されました。API キーとサービスの権限を確認してください。',
  unreachable:'サービスに接続できません。アドレスとネットワークを確認してください。',
  unsupported:'このサービスは接続テストに対応していません。そのまま利用することはできます。',
  scope:'接続テストは API アクセスのみを確認します。マイク、再生、通話全体の動作確認ではありません。',
  passed:'API に接続できました。',testFailed:'API 接続に失敗しました。',
  commandFailed:'サービス設定の選択肢を読み込めません。再読み込みしてください。',
  menuExpired:'選択肢の有効期限が切れました。設定を再読み込みしてください。',
  externalKey:'このキーはインスタンス環境で管理されています。',
  node:'Compute ノード ID',endpoint:'サービスのアドレス',location:'場所',local:'このコンピューター',lan:'ローカルネットワーク',
  service:'サービス ID',authentication:'API キーが必要なサービス',saveService:'サービス接続を保存',
};
export const serviceSetupText=language=>({'zh-CN':zh,'zh-TW':tw,ja,en}[language] || en);
export function extractReadOnlySetupErrorCode(text){
  const raw=String(text || '').trim();
  if(!raw)return '';
  const target=/\b(call_target_unavailable|call_voice_unavailable)\b/.exec(raw);
  if(target)return target[1];
  const modifyFailure=/(?:通话设置未能修改|通話設定未能修改|call settings could not be (?:modified|changed)|通話設定を変更できませんでした)\s*[·:\-]\s*([a-z][a-z0-9_]+)/i.exec(raw);
  return modifyFailure?modifyFailure[1].toLowerCase():'';
}
export function serviceSetupError(code,language){
  const t=serviceSetupText(language);
  if(code==='call_target_unavailable' || code==='call_voice_unavailable')return t.callTargetUnavailable;
  if(/outcome_unknown|durability/.test(code))return t.unknown;
  if(/conflict|changed/.test(code))return t.changed;
  if(code==='setup_permission_denied')return t.accessDenied;
  if(/connection_auth|live_not_authenticated|^auth_|auth_required/.test(code))return t.sessionExpired;
  if(/busy/.test(code))return t.busy;
  if(/credential.*(?:missing|unavailable)|missing_api_key/.test(code))return t.missingKey;
  if(/auth_rejected|credential_(?:invalid|expired)|permission/.test(code))return t.rejected;
  if(/rate_limit|quota/.test(code))return t.rateLimited;
  if(/not_supported/.test(code))return t.unsupported;
  if(/not_enabled|disabled/.test(code))return t.disabled;
  if(/unreachable|timeout|network/.test(code))return t.unreachable;
  if(/offering|model_unqualified|reference_invalid|capability|protocol/.test(code))return t.incompatible;
  if(/unavailable|not_configured|missing/.test(code))return t.notConnected;
  return t.failed;
}
