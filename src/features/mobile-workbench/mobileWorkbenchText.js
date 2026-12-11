const en = Object.freeze({
  messagePlaceholder: 'Message {name}…',
  chats: 'Chats', canvas: 'Canvas', console: 'Console', settings: 'Settings',
  navigation: 'Workbench navigation', back: 'Back', details: 'Agent details',
  controls: 'Agent controls', language: 'Language', desktopLayout: 'Desktop layout',
  noAgents: 'No agents available. Check your connection.',
  missingAgent: 'This agent is no longer available. Return to Chats to choose another.',
  openWorkspace: 'Open workspace', runtimeHint: 'Backend, model and reasoning effort',
  agentManagement: 'Control Panel',
  agentManagementHint: 'Agents, groups and system controls',
  agentManagementUnavailable: 'Agent creation is not available on this HASHI connection',
});
const translations = {
  en,
  ja: {
    messagePlaceholder: '{name}にメッセージ…',
    chats: 'チャット', canvas: 'キャンバス', console: 'コンソール', settings: '設定',
    navigation: 'Workbench ナビゲーション', back: '戻る', details: 'エージェント詳細',
    controls: 'エージェント設定', language: '言語', desktopLayout: 'デスクトップのレイアウト',
    noAgents: 'エージェントがありません。接続を確認してください。',
    missingAgent: 'このエージェントは利用できません。チャットに戻って選び直してください。',
    openWorkspace: 'ワークスペースを開く', runtimeHint: 'バックエンド・モデル・推論レベル',
    agentManagement: 'コントロールパネル',
    agentManagementHint: 'エージェント、グループ、システム管理',
    agentManagementUnavailable: 'この HASHI 接続ではエージェントを作成できません',
  },
  'zh-CN': {
    messagePlaceholder: '给{name}发消息…',
    chats: '聊天', canvas: '画布', console: '控制台', settings: '设置',
    navigation: 'Workbench 导航', back: '返回', details: '智能体详情',
    controls: '智能体设置', language: '语言', desktopLayout: '桌面布局',
    noAgents: '暂无可用智能体，请检查连接。',
    missingAgent: '此智能体暂不可用，请返回聊天列表重新选择。',
    openWorkspace: '打开工作区', runtimeHint: '运行后端、模型与推理级别',
    agentManagement: '控制面板',
    agentManagementHint: '智能体、分组与系统管理',
    agentManagementUnavailable: '当前 HASHI 连接不支持创建智能体',
  },
  'zh-TW': {
    messagePlaceholder: '傳訊息給{name}…',
    chats: '聊天', canvas: '畫布', console: '控制台', settings: '設定',
    navigation: 'Workbench 導覽', back: '返回', details: '智慧體詳情',
    controls: '智慧體設定', language: '語言', desktopLayout: '桌面版面配置',
    noAgents: '暫無可用智慧體，請檢查連線。',
    missingAgent: '此智慧體暫不可用，請返回聊天列表重新選擇。',
    openWorkspace: '開啟工作區', runtimeHint: '執行後端、模型與推理層級',
    agentManagement: '控制面板',
    agentManagementHint: '智慧體、群組與系統管理',
    agentManagementUnavailable: '目前 HASHI 連線不支援建立智慧體',
  },
};

// Frozen locales retain every existing translation; only new mobile labels
// fall back to English, matching the repository's localization contract.
export function getMobileWorkbenchText(language) {
  return translations[language] || en;
}
