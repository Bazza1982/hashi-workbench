import { offlineReadFailureText } from '../ui-experience/experienceText.js';

const LABELS = {
  'zh-CN': { connecting: '正在连接 HASHI · 聊天暂时只读', offline: 'HASHI 离线 · 聊天只读', updated: '聊天更新于', authentication: 'HASHI 身份验证失败 · 聊天只读，请重新连接或核对该实例的连接凭据', reconnect: '重新连接' },
  'zh-TW': { connecting: '正在連線 HASHI · 聊天暫時唯讀', offline: 'HASHI 離線 · 聊天唯讀', updated: '聊天更新於', authentication: 'HASHI 身分驗證失敗 · 聊天唯讀，請重新連線或核對該執行個體的連線憑證', reconnect: '重新連線' },
  ja: { connecting: 'HASHI に接続中 · チャットは一時的に読み取り専用', offline: 'HASHI オフライン · チャットは読み取り専用', updated: 'チャットの更新', authentication: 'HASHI の認証に失敗 · チャットは読み取り専用。接続先の認証情報を確認してください', reconnect: '再接続' },
  en: { connecting: 'Connecting to HASHI · chat is temporarily read-only', offline: 'HASHI offline · chat is read-only', updated: 'Chat updated', authentication: 'HASHI authentication failed · chat is read-only. Reconnect or check this instance’s connection credential.', reconnect: 'Reconnect' },
};

export default function OfflineReadBanner({
  active, connectionStatus = 'offline', updatedAt, storageErrorOperation = null, language = 'en',
}) {
  if (!active && !storageErrorOperation) return null;
  const text = LABELS[language] || LABELS.en;
  const locale = language === 'ja' ? 'ja-JP' : LABELS[language] ? language : 'en';
  const stamp = updatedAt ? new Intl.DateTimeFormat(locale, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(updatedAt)) : null;
  return <>
    {active ? <div className="offline-read-banner" role="status">{text[connectionStatus] || text.offline}{stamp ? ` · ${text.updated} ${stamp}` : ''}{connectionStatus === 'authentication' ? <button type="button" onClick={() => window.location.reload()}>{text.reconnect}</button> : null}</div> : null}
    {storageErrorOperation ? <div className="offline-read-banner" role="status">{offlineReadFailureText(language, storageErrorOperation)}</div> : null}
  </>;
}
