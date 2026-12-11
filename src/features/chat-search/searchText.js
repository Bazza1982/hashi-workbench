const en = {
  search: 'Search', global: 'Search agents or chat history…', inAgent: 'Search this agent’s history…', allAgents: 'All agents',
  allHistory: 'All retained history', currentOnly: 'Current conversation only', close: 'Close search', cancel: 'Cancel', clear: 'Clear search',
  back: 'Back to results', filters: 'Filters', scope: 'Scope', from: 'From date', to: 'To date', sender: 'Sender', all: 'Everyone',
  me: 'Me', agent: 'Agent', agents: 'Agents', messages: 'Messages', inactive: 'Inactive',
  hint: 'Enter a keyword to find agents and messages.', searching: 'Searching history…',
  progress: 'Found {count} matches so far. Searching…', count: '{count} matching messages', loaded: '{count} results loaded',
  noResults: 'No matching messages.', partial: 'Only part of the history was searchable. These are not complete results.',
  partialShort: 'Partial history', details: 'Details',
  primary: 'This backend exposes only the current conversation. Older sessions require the persistent Session API.',
  incomplete: 'Some sessions or transcript records could not be read. Refine the search or retry.',
  limit: 'The search reached a safety or upstream history limit. Narrow the agent or date range.',
  failed: 'Search is unavailable. Check the connection and retry.', retry: 'Retry', refresh: 'Refresh results',
  expired: 'These results have expired. Run the search again.', changed: 'The connection or history changed. Search again.',
  forbidden: 'This history is not accessible through the current connection.', missing: 'This message is no longer available.',
  dateError: 'Choose a valid date range.', noConnection: 'Connect a HASHI backend to search chat history.',
  more: 'Load more results', previous: 'Previous match', next: 'Next match', loadingContext: 'Loading original conversation…',
  readOnly: 'Historical conversation · read only', contextNote: 'Original retained messages around this point. The agent’s active session is unchanged.',
  current: 'Return to current conversation', locate: 'Locate original', located: 'Original message located',
  cancelledLocate: 'Automatic positioning cancelled because you scrolled.',
  copy: 'Copy', copied: 'Copied', copyFailed: 'Copy failed', quoteReply: 'Quote reply', quotedReply: 'Quoted message',
  removeQuote: 'Remove quote', actions: 'Message actions', resultPosition: '{current} / {total}',
};
const zhCN = {
  search: '搜索', global: '搜索智能体或聊天记录…', inAgent: '搜索此智能体的聊天记录…', allAgents: '全部智能体',
  allHistory: '全部保留历史', currentOnly: '仅当前会话', close: '关闭搜索', cancel: '取消', clear: '清除关键词',
  back: '返回搜索', filters: '筛选', scope: '范围', from: '开始日期', to: '结束日期', sender: '发送方', all: '全部',
  me: '我', agent: '智能体', agents: '智能体', messages: '聊天记录', inactive: '已停用',
  hint: '输入关键词，查找智能体和聊天消息。', searching: '正在搜索历史记录…',
  progress: '已找到 {count} 条匹配，仍在搜索…', count: '{count} 条匹配消息', loaded: '已加载 {count} 条结果',
  noResults: '没有匹配消息。', partial: '仅搜索了部分历史，以下不是完整结果。', partialShort: '仅搜索部分历史', details: '查看详情',
  primary: '此后端仅提供当前会话历史；搜索旧会话需要启用持久化 Session API。',
  incomplete: '部分会话或记录无法读取，请缩小范围或重试。', limit: '已达到安全限制或上游历史读取上限，请缩小智能体或日期范围。',
  failed: '搜索暂不可用，请检查连接后重试。', retry: '重试', refresh: '刷新结果', expired: '搜索结果已过期，请重新搜索。',
  changed: '连接或历史已改变，请重新搜索。', forbidden: '当前连接无权读取这些历史。', missing: '此消息已不可用。',
  dateError: '请选择有效的日期范围。', noConnection: '连接 HASHI 后端后即可搜索聊天历史。', more: '加载更多结果',
  previous: '上一条匹配', next: '下一条匹配', loadingContext: '正在加载原会话位置…', readOnly: '历史会话 · 只读',
  contextNote: '这里显示该时间点附近的原始保留消息，不切换智能体当前会话。', current: '返回当前会话',
  locate: '定位原文', located: '已定位原文', cancelledLocate: '检测到手动滚动，已取消自动定位。',
  copy: '复制', copied: '已复制', copyFailed: '复制失败', quoteReply: '引用回复', quotedReply: '引用消息',
  removeQuote: '移除引用', actions: '消息操作', resultPosition: '{current} / {total}',
};
const zhTW = {
  search: '搜尋', global: '搜尋智慧體或聊天記錄…', inAgent: '搜尋此智慧體的聊天記錄…', allAgents: '全部智慧體',
  allHistory: '全部保留歷史', currentOnly: '僅目前會話', close: '關閉搜尋', cancel: '取消', clear: '清除關鍵字',
  back: '返回搜尋', filters: '篩選', scope: '範圍', from: '開始日期', to: '結束日期', sender: '傳送者', all: '全部',
  me: '我', agent: '智慧體', agents: '智慧體', messages: '聊天記錄', inactive: '已停用',
  hint: '輸入關鍵字，尋找智慧體和聊天訊息。', searching: '正在搜尋歷史記錄…',
  progress: '已找到 {count} 條符合項目，仍在搜尋…', count: '{count} 條符合訊息', loaded: '已載入 {count} 條結果',
  noResults: '沒有符合訊息。', partial: '僅搜尋了部分歷史，以下不是完整結果。', partialShort: '僅搜尋部分歷史', details: '查看詳情',
  primary: '此後端僅提供目前會話歷史；搜尋舊會話需要啟用持久 Session API。',
  incomplete: '部分會話或記錄無法讀取，請縮小範圍或重試。', limit: '已達安全限制或上游歷史讀取上限，請縮小智慧體或日期範圍。',
  failed: '搜尋暫不可用，請檢查連線後重試。', retry: '重試', refresh: '重新整理結果', expired: '搜尋結果已過期，請重新搜尋。',
  changed: '連線或歷史已改變，請重新搜尋。', forbidden: '目前連線無權讀取這些歷史。', missing: '此訊息已不可用。',
  dateError: '請選擇有效的日期範圍。', noConnection: '連接 HASHI 後端後即可搜尋聊天歷史。', more: '載入更多結果',
  previous: '上一條符合項目', next: '下一條符合項目', loadingContext: '正在載入原會話位置…', readOnly: '歷史會話 · 唯讀',
  contextNote: '這裡顯示該時間點附近的原始保留訊息，不切換智慧體目前會話。', current: '返回目前會話',
  locate: '定位原文', located: '已定位原文', cancelledLocate: '偵測到手動捲動，已取消自動定位。',
  copy: '複製', copied: '已複製', copyFailed: '複製失敗', quoteReply: '引用回覆', quotedReply: '引用訊息',
  removeQuote: '移除引用', actions: '訊息操作', resultPosition: '{current} / {total}',
};
const ja = {
  search: '検索', global: 'エージェントまたはチャット履歴を検索…', inAgent: 'このエージェントの履歴を検索…', allAgents: 'すべてのエージェント',
  allHistory: '保存されているすべての履歴', currentOnly: '現在の会話のみ', close: '検索を閉じる', cancel: 'キャンセル', clear: 'キーワードを消去',
  back: '検索に戻る', filters: '絞り込み', scope: '範囲', from: '開始日', to: '終了日', sender: '送信者', all: 'すべて',
  me: '自分', agent: 'エージェント', agents: 'エージェント', messages: 'メッセージ', inactive: '無効',
  hint: 'キーワードでエージェントとメッセージを検索します。', searching: '履歴を検索中…',
  progress: '現在 {count} 件が一致。検索を続行中…', count: '{count} 件のメッセージが一致', loaded: '{count} 件の結果を読み込み済み',
  noResults: '一致するメッセージはありません。', partial: '履歴の一部のみを検索しました。完全な結果ではありません。', partialShort: '履歴の一部のみ', details: '詳細',
  primary: 'この接続では現在の会話のみ検索できます。過去のセッションには永続 Session API が必要です。',
  incomplete: '一部のセッションや記録を読み込めませんでした。範囲を絞るか再試行してください。', limit: '安全上または上流の履歴上限に達しました。エージェントや日付を絞ってください。',
  failed: '検索できません。接続を確認して再試行してください。', retry: '再試行', refresh: '結果を更新', expired: '結果の有効期限が切れました。再検索してください。',
  changed: '接続または履歴が変わりました。再検索してください。', forbidden: '現在の接続からこの履歴にはアクセスできません。', missing: 'このメッセージは利用できなくなりました。',
  dateError: '有効な日付範囲を選択してください。', noConnection: 'チャット履歴の検索には HASHI 接続が必要です。', more: 'さらに読み込む',
  previous: '前の一致', next: '次の一致', loadingContext: '元の会話位置を読み込み中…', readOnly: '過去の会話 · 読み取り専用',
  contextNote: 'この時点の前後に保存された元メッセージを表示します。エージェントの現在の会話は切り替えません。', current: '現在の会話に戻る',
  locate: '元メッセージへ移動', located: '元メッセージに移動しました', cancelledLocate: '手動スクロールを検知したため、自動移動を中止しました。',
  copy: 'コピー', copied: 'コピーしました', copyFailed: 'コピーできませんでした', quoteReply: '引用して返信', quotedReply: '引用メッセージ',
  removeQuote: '引用を削除', actions: 'メッセージ操作', resultPosition: '{current} / {total}',
};
export const SEARCH_LOCALES = Object.freeze({ en, 'zh-CN': zhCN, 'zh-TW': zhTW, ja });
export const searchText = language => SEARCH_LOCALES[language] || en;
export function searchErrorText(code, text) {
  if (code === 'search_date_invalid') return text.dateError;
  if (code === 'search_expired') return text.expired;
  if (code === 'search_connection_required') return text.noConnection;
  if (code === 'search_forbidden') return text.forbidden;
  if (code === 'search_history_changed' || code === 'search_connection_changed') return text.changed;
  if (code === 'search_result_unavailable') return text.missing;
  return text.failed;
}
