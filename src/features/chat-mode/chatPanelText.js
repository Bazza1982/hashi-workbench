/**
 * Desktop panel layout text.
 *
 * Four locales ship in Workbench today (en / ja / zh-CN / zh-TW); anything else
 * falls back to English rather than rendering an empty label.
 */

const en = {
  collapseChatList: 'Collapse chat list',
  expandChatList: 'Expand chat list',
  collapseAgentOverview: 'Collapse Agent overview',
  expandAgentOverview: 'Expand Agent overview',
  resizeChatList: 'Resize chat list',
  resizeAgentOverview: 'Resize Agent overview',
};

const ja = {
  collapseChatList: 'チャット一覧を折りたたむ',
  expandChatList: 'チャット一覧を展開する',
  collapseAgentOverview: 'エージェント概要を折りたたむ',
  expandAgentOverview: 'エージェント概要を展開する',
  resizeChatList: 'チャット一覧の幅を調整',
  resizeAgentOverview: 'エージェント概要の幅を調整',
};

const zhCN = {
  collapseChatList: '收起会话列表',
  expandChatList: '展开会话列表',
  collapseAgentOverview: '收起智能体概览',
  expandAgentOverview: '展开智能体概览',
  resizeChatList: '调整会话列表宽度',
  resizeAgentOverview: '调整智能体概览宽度',
};

const zhTW = {
  collapseChatList: '收合會話列表',
  expandChatList: '展開會話列表',
  collapseAgentOverview: '收合智能體概覽',
  expandAgentOverview: '展開智能體概覽',
  resizeChatList: '調整會話列表寬度',
  resizeAgentOverview: '調整智能體概覽寬度',
};

const LOCALES = {
  en,
  ja,
  'zh-CN': zhCN,
  'zh-TW': zhTW,
};

export function getChatPanelText(language) {
  return LOCALES[language] || en;
}
