const en = {
  unread: '{count} unread',
  pageOnly: 'Unread indicators are active for this session only.',
  deviceOnly: 'Unread markers saved locally; will sync after reconnect.',
};
const locales = {
  en,
  ja: {
    unread: '未読 {count} 件',
    pageOnly: '未読表示はこのセッション中のみ保持されます。',
    deviceOnly: '未読状態を端末に一時保存しました。再接続時に同期されます。',
  },
  'zh-CN': {
    unread: '{count} 条未读',
    pageOnly: '未读标记仅在当前会话中有效。',
    deviceOnly: '未读状态已在本地保存，重新连接后自动同步。',
  },
  'zh-TW': {
    unread: '{count} 則未讀',
    pageOnly: '未讀標記僅在目前會話中有效。',
    deviceOnly: '未讀狀態已在本地保存，重新連線後自動同步。',
  },
};
const resolvedLocales = Object.fromEntries(Object.entries(locales).map(([language, labels]) => [language, { ...en, ...labels }]));
export function getUnreadText(language) { return resolvedLocales[language] || en; }
export function unreadAccessibleLabel(summary, labels) {
  return summary.count > 0 ? labels.unread.replace('{count}', String(summary.count)) : '';
}
