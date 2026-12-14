/** Four actively maintained locales. Unknown/frozen locales use English. */
import { liveCallAvailability, liveCallFailureKind } from './liveCallPolicy.js';
const en = {
  callTitle: 'Call', start: 'Start call', startVoice: 'Start voice call', returnCall: 'Return to call', reconnect: 'Reconnect', live: 'In call', connecting: 'Calling…', recovering:'Reconnecting…', busy: 'Line busy',
  ending: 'Ending call',
  mute: 'Mute microphone', unmute: 'Unmute microphone', end: 'End call', ended: 'Call ended',
  interrupted: 'Call disconnected', failed: 'Call failed', contentFiltered: 'The voice provider stopped this call because of its content filter.',
  authenticationFailed: 'Voice service authentication or access failed. Check the API key and project permissions.',
  quotaExceeded: 'The voice service has insufficient quota or billing is not enabled.',
  rateLimited: 'The voice service is receiving too many requests. Try again shortly.',
  configurationRejected: 'The voice service rejected this request. Check the model, voice, and call settings.',
  providerUnavailable: 'The voice service is temporarily unavailable. Try again shortly.',
  microphoneUnavailable: 'The microphone is unavailable. Check browser permission.',
  networkFailed: 'The voice connection could not be confirmed. Check the network and try again.', dismiss: 'Close',
  transcript: 'Live transcript', latest: 'Back to latest', pending: 'Syncing…',
  me: 'You', agent: 'Agent voice',
  background: 'Ending the call does not stop running tasks.', waiting: 'Waiting for speech…', noTranscript: 'No speech was transcribed.',
  unavailable: 'Live calls are not available for this connection.', play: 'Enable audio playback',
  finalizing: 'Hanging up…', full: 'Show full transcript', recent: 'Show recent',
  hangupRetry: 'Not hung up yet. Press End again.',
  consent: 'Use the microphone and save the transcript?',
  minimize: 'Minimize call', expand: 'Expand call', moveWindow: 'Move call window',
  requests: 'Requests',
  actionAccepted: 'Accepted', actionRunning: 'In progress', actionVerified: 'Completed',
  actionFailed: 'Not completed', actionUnknown: 'Awaiting confirmation', actionCancelled: 'Cancelled',
  voiceCostHint: 'Estimate only',
  openSetup: 'Configure service',
};
const locales = {
  en,
  'zh-CN': { callTitle:'通话', start:'开始通话', startVoice:'开始语音通话', returnCall:'返回通话', reconnect:'重新连接', live:'通话中', connecting:'正在呼叫…', recovering:'正在恢复通话…', busy:'线路正忙', ending:'正在结束通话', mute:'静音麦克风',
    unmute:'取消麦克风静音', end:'结束通话', ended:'通话已结束', interrupted:'通话意外断开', failed:'通话连接失败', contentFiltered:'语音服务商因内容过滤中止了通话',
    authenticationFailed:'语音服务认证或访问失败，请检查 API key 与项目权限', quotaExceeded:'语音服务额度不足或尚未启用计费', rateLimited:'语音服务请求过多，请稍后重试',
    configurationRejected:'语音服务拒绝了本次请求，请检查模型、语音和通话设置', providerUnavailable:'语音服务暂时不可用，请稍后重试', microphoneUnavailable:'无法使用麦克风，请检查浏览器权限',
    networkFailed:'无法确认语音连接结果，请检查网络后重试', dismiss:'关闭', transcript:'实时字幕', latest:'回到最新',
    pending:'正在同步…', me:'您', agent:'智能体语音',
    background:'结束通话不会停止正在运行的任务。', waiting:'正在等待语音…', noTranscript:'本次通话没有语音转写。',
    unavailable:'当前连接暂不支持实时通话。', play:'启用声音播放', finalizing:'正在挂断…', full:'查看完整转写', recent:'只看最近内容',
    hangupRetry:'还没完全挂断，请再按一次结束通话',
    consent:'用麦克风并保存通话记录？',
    minimize:'收起通话', expand:'展开通话', moveWindow:'移动通话窗口',
    requests:'事项',
    actionAccepted:'已受理', actionRunning:'正在处理', actionVerified:'已完成', actionFailed:'未完成', actionUnknown:'结果待确认', actionCancelled:'已取消', voiceCostHint:'仅估算语音费用', openSetup:'配置服务' },
  'zh-TW': { callTitle:'通話', start:'開始通話', startVoice:'開始語音通話', returnCall:'返回通話', reconnect:'重新連接', live:'通話中', connecting:'正在呼叫…', recovering:'正在恢復通話…', busy:'線路忙碌', ending:'正在結束通話', mute:'將麥克風靜音',
    unmute:'取消麥克風靜音', end:'結束通話', ended:'通話已結束', interrupted:'通話意外中斷', failed:'通話連線失敗', contentFiltered:'語音服務商因內容過濾中止了通話',
    authenticationFailed:'語音服務驗證或存取失敗，請檢查 API key 與專案權限', quotaExceeded:'語音服務額度不足或尚未啟用計費', rateLimited:'語音服務請求過多，請稍後重試',
    configurationRejected:'語音服務拒絕了本次請求，請檢查模型、語音和通話設定', providerUnavailable:'語音服務暫時無法使用，請稍後重試', microphoneUnavailable:'無法使用麥克風，請檢查瀏覽器權限',
    networkFailed:'無法確認語音連線結果，請檢查網路後重試', dismiss:'關閉', transcript:'即時字幕', latest:'回到最新',
    pending:'正在同步…', me:'您', agent:'智慧體語音',
    background:'結束通話不會停止正在執行的任務。', waiting:'正在等候語音…', noTranscript:'本次通話沒有語音轉寫。',
    unavailable:'目前的連線暫不支援即時通話。', play:'啟用聲音播放', finalizing:'正在掛斷…', full:'查看完整轉寫', recent:'只看最近內容',
    hangupRetry:'還沒完全掛斷，請再按一次結束通話',
    consent:'用麥克風並儲存通話紀錄？',
    minimize:'收起通話', expand:'展開通話', moveWindow:'移動通話視窗',
    requests:'事項',
    actionAccepted:'已受理', actionRunning:'處理中', actionVerified:'已完成', actionFailed:'未完成', actionUnknown:'結果待確認', actionCancelled:'已取消', voiceCostHint:'僅估算語音費用', openSetup:'設定服務' },
  ja: { callTitle:'通話', start:'音声通話を開始', startVoice:'音声通話を開始', returnCall:'通話に戻る', reconnect:'再接続', live:'通話中', connecting:'呼び出し中…', recovering:'通話を再接続しています…', busy:'通話中です', ending:'通話を終了しています', mute:'マイクをミュート',
    unmute:'マイクのミュートを解除', end:'通話を終了', ended:'通話が終了しました', interrupted:'通話が予期せず切断されました', failed:'通話に接続できませんでした', contentFiltered:'音声サービスのコンテンツフィルターにより通話が終了しました',
    authenticationFailed:'音声サービスの認証またはアクセスに失敗しました。API key とプロジェクト権限を確認してください。', quotaExceeded:'音声サービスの利用枠が不足しているか、課金が有効ではありません。', rateLimited:'音声サービスへのリクエストが多すぎます。しばらくしてから再試行してください。',
    configurationRejected:'音声サービスがこのリクエストを拒否しました。モデル、音声、通話の設定を確認してください。', providerUnavailable:'音声サービスを一時的に利用できません。しばらくしてから再試行してください。', microphoneUnavailable:'マイクを使用できません。ブラウザーの権限を確認してください。',
    networkFailed:'音声接続を確認できませんでした。ネットワークを確認して再試行してください。', dismiss:'閉じる',
    transcript:'リアルタイム文字起こし', latest:'最新へ戻る', pending:'同期中…', me:'あなた', agent:'エージェントの音声',
    background:'通話を終了しても、実行中のタスクは停止しません。', waiting:'お話しいただけます…', noTranscript:'この通話に音声の文字起こしはありません。', unavailable:'この接続では音声通話をご利用いただけません。',
    play:'音声再生を有効にする', finalizing:'通話を終了中…', full:'文字起こしをすべて表示', recent:'最近の内容を表示',
    hangupRetry:'まだ切断されていません。もう一度終了を押してください。',
    consent:'マイクを使い、通話記録を保存しますか？',
    minimize:'通話を最小化', expand:'通話を展開', moveWindow:'通話ウィンドウを移動',
    requests:'依頼',
    actionAccepted:'受付済み', actionRunning:'処理中', actionVerified:'完了', actionFailed:'未完了', actionUnknown:'結果を確認中', actionCancelled:'取り消し済み', voiceCostHint:'音声費用の目安のみ', openSetup:'サービス設定' },
};

const serviceText = {
  en: {
    credentialExpired: 'The voice service key has expired. This call did not connect.',
    credentialInvalid: 'The voice service key is invalid. This call did not connect.',
    accessDenied: 'The voice service denied access. This account or project lacks permission.',
    credentialMissing: 'No voice service key is configured. Phone is unavailable.',
    featureDisabled: 'Phone is not enabled for this connection.',
    serviceUnverified: 'Configured, not tested',
    serviceVerified: 'Connection OK',
    serviceReadFailed: 'The voice service status could not be read. Check the connection.',
    configurationUnavailable: 'Phone configuration is incomplete. The service is unavailable.',
    serviceUnverifiedLabel: 'Unverified', serviceUnavailableLabel: 'Unavailable',
    credentialExpiredLabel: 'Key expired', credentialMissingLabel: 'Not configured',
  },
  'zh-CN': {
    credentialExpired: '语音服务密钥已过期，本次通话未接通。',
    credentialInvalid: '语音服务密钥无效，本次通话未接通。',
    accessDenied: '语音服务拒绝访问，当前账户或项目没有使用权限。',
    credentialMissing: '尚未配置语音服务密钥，Phone 暂不可用。',
    featureDisabled: '当前连接尚未启用 Phone。',
    serviceUnverified: '已配置，待测试',
    serviceVerified: '连接正常',
    serviceReadFailed: '无法读取语音服务状态，请检查连接。',
    configurationUnavailable: 'Phone 配置尚未完成，服务暂不可用。',
    serviceUnverifiedLabel: '未验证', serviceUnavailableLabel: '不可用',
    credentialExpiredLabel: '密钥已过期', credentialMissingLabel: '尚未配置',
  },
  'zh-TW': {
    credentialExpired: '語音服務金鑰已過期，本次通話未接通。',
    credentialInvalid: '語音服務金鑰無效，本次通話未接通。',
    accessDenied: '語音服務拒絕存取，目前帳戶或專案沒有使用權限。',
    credentialMissing: '尚未設定語音服務金鑰，Phone 暫時無法使用。',
    featureDisabled: '目前的連線尚未啟用 Phone。',
    serviceUnverified: '已設定，待測試',
    serviceVerified: '連線正常',
    serviceReadFailed: '無法讀取語音服務狀態，請檢查連線。',
    configurationUnavailable: 'Phone 設定尚未完成，服務暫時無法使用。',
    serviceUnverifiedLabel: '未驗證', serviceUnavailableLabel: '無法使用',
    credentialExpiredLabel: '金鑰已過期', credentialMissingLabel: '尚未設定',
  },
  ja: {
    credentialExpired: '音声サービスのキーは期限切れです。この通話は接続されませんでした。',
    credentialInvalid: '音声サービスのキーが無効です。この通話は接続されませんでした。',
    accessDenied: '音声サービスへのアクセスが拒否されました。アカウントまたはプロジェクトに権限がありません。',
    credentialMissing: '音声サービスのキーが設定されていないため、Phone を利用できません。',
    featureDisabled: 'この接続では Phone が有効になっていません。',
    serviceUnverified: '設定済み（未テスト）',
    serviceVerified: '接続は正常です',
    serviceReadFailed: '音声サービスの状態を読み取れません。接続を確認してください。',
    configurationUnavailable: 'Phone の設定が完了していないため、サービスを利用できません。',
    serviceUnverifiedLabel: '未確認', serviceUnavailableLabel: '利用不可',
    credentialExpiredLabel: 'キー期限切れ', credentialMissingLabel: '未設定',
  },
};
for (const [locale, value] of Object.entries(serviceText)) Object.assign(locales[locale], value);

export function liveCallAvailabilityText(capability, language = 'en') {
  const t = liveCallText(language), availability = liveCallAvailability(capability);
  if (availability.state === 'available') return t.serviceVerified;
  if (availability.state === 'unverified') return t.serviceUnverified;
  const reason = availability.reason;
  if (reason === 'live_read_failed') return t.serviceReadFailed;
  if (reason === 'live_phone_configuration_unavailable' || reason === 'live_phone_configuration_invalid'
      || String(reason || '').startsWith('phone_')) return t.configurationUnavailable;
  const kind = liveCallFailureKind({ code: reason });
  return kind === 'failed' ? t.unavailable : liveCallStatusText('failed', language, kind);
}

export function liveCallAvailabilityLabel(capability, language = 'en') {
  const t = liveCallText(language), availability = liveCallAvailability(capability);
  if (availability.state === 'unverified') return t.serviceUnverifiedLabel;
  if (availability.reason === 'live_provider_key_expired') return t.credentialExpiredLabel;
  if (availability.reason === 'live_credential_unavailable') return t.credentialMissingLabel;
  return t.serviceUnavailableLabel;
}

const unconfirmedByLocale = {
  en: 'Transcript not yet verified',
  'zh-CN': '转写尚未核实',
  'zh-TW': '轉寫尚未核實',
  ja: '文字起こしは未確認です',
};
for (const [locale, label] of Object.entries(unconfirmedByLocale)) {
  locales[locale].unconfirmed = label;
}

export function liveCallText(language = 'en') { return locales[language] || en; }
export const liveCallLocales = Object.freeze(Object.keys(locales));

export function liveCallActionStatusText(status, language = 'en') {
  const key = { accepted: 'actionAccepted', running: 'actionRunning', verified: 'actionVerified',
    failed: 'actionFailed', unknown: 'actionUnknown', cancelled: 'actionCancelled' }[status];
  return key ? liveCallText(language)[key] : '';
}

export function liveCallStatusText(phase, language = 'en', failureKind = '', text = liveCallText(language)) {
  const service = liveCallText(language);
  const detail = { credential_expired: 'credentialExpired', credential_invalid: 'credentialInvalid',
    credentials_missing: 'credentialMissing', permission: 'accessDenied', feature_disabled: 'featureDisabled' }[failureKind];
  if (phase === 'failed' && detail) return text[detail] || service[detail];
  if (phase === 'failed' && failureKind === 'busy') return text.busy;
  if (phase === 'failed' && failureKind === 'content_filtered') return text.contentFiltered;
  if (phase === 'failed' && failureKind === 'authentication') return text.authenticationFailed;
  if (phase === 'failed' && failureKind === 'quota') return text.quotaExceeded;
  if (phase === 'failed' && failureKind === 'rate_limited') return text.rateLimited;
  if (phase === 'failed' && failureKind === 'configuration') return text.configurationRejected;
  if (phase === 'failed' && failureKind === 'provider_unavailable') return text.providerUnavailable;
  if (phase === 'failed' && failureKind === 'microphone') return text.microphoneUnavailable;
  if (phase === 'failed' && failureKind === 'network') return text.networkFailed;
  if (phase === 'failed') return text.failed;
  if (phase === 'interrupted') return text.interrupted;
  if (phase === 'ended') return text.ended;
  if (phase === 'active') return text.live;
  if (phase === 'recovering') return text.recovering;
  if (phase === 'ending') return text.ending;
  return text.connecting;
}

export function liveCallEmptyTranscriptText(phase, language = 'en', text = liveCallText(language)) {
  return ['ended', 'failed', 'interrupted'].includes(phase) ? text.noTranscript : text.waiting;
}
