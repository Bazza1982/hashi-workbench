const en = {
  copyFailed: "Copy is unavailable. Select the location and copy it manually.",
  changed: "The request has ended or changed. Check the conversation for the result.",
  review: 'Review request', location: 'Full location', copy: 'Copy', copied: 'Copied',
  details: 'Task details', requestDetails: 'Request details', expires: 'Request expires',
  writeWarning: 'Writing may replace existing content at this location.',
  security: 'Review the exact scope before approving. Signing in alone does not grant access.',
  actions: { read: 'Read', write: 'Write', execute: 'Execute', delete: 'Delete', list: 'List', connect: 'Connect' },
  title: 'Agent needs permission', later: 'Decide later', waiting: 'Permission needed',
  loading: 'Loading request…', sending: 'Saving decision…', refresh: 'Refresh request',
  failed: 'The decision was not confirmed. Refresh its status before trying again.',
  unavailable: 'The approval controls are unavailable. Refresh the request.',
  done: 'Decision saved.', stale: 'This request changed or ended. Refresh its status.',
};
const zh = {
  copyFailed: "复制暂时不可用，请选中位置后复制。",
  changed: "申请已结束或状态已更新，请查看聊天结果。",
  review: '查看申请', location: '完整位置', copy: '复制', copied: '已复制',
  details: '任务详情', requestDetails: '申请详情', expires: '申请有效期至',
  writeWarning: '写入可能覆盖该位置已有的内容。',
  security: '批准前请核对操作与授权范围。仅登录不会授予权限。',
  actions: { read: '读取', write: '写入', execute: '执行', delete: '删除', list: '列出', connect: '连接' },
  title: '代理需要权限', later: '稍后决定', waiting: '等待权限审批',
  loading: '正在读取申请…', sending: '正在保存决定…', refresh: '刷新申请',
  failed: '尚未确认决定是否生效，请先刷新状态。',
  unavailable: '审批按钮暂时不可用，请刷新申请。',
  done: '决定已保存。', stale: '申请已变化或结束，请刷新状态。',
};
const ja = {
  copyFailed: "コピーできません。場所を選択して手動でコピーしてください。",
  changed: "申請が終了または変更されました。会話で結果を確認してください。",
  review: '申請を確認', location: '場所の詳細', copy: 'コピー', copied: 'コピー済み',
  details: 'タスクの詳細', requestDetails: '申請の詳細', expires: '申請の有効期限',
  writeWarning: '書き込みにより既存の内容が置き換わる場合があります。',
  security: '承認前に操作と範囲を確認してください。ログインだけでは権限を付与しません。',
  actions: { read: '読み取り', write: '書き込み', execute: '実行', delete: '削除', list: '一覧', connect: '接続' },
  title: 'エージェントが権限を求めています', later: '後で決める', waiting: '権限の承認待ち',
  loading: '申請を読み込み中…', sending: '決定を保存中…', refresh: '申請を更新',
  failed: '決定を確認できませんでした。再試行する前に状態を更新してください。',
  unavailable: '承認ボタンを利用できません。申請を更新してください。',
  done: '決定を保存しました。', stale: '申請が変更または終了しました。状態を更新してください。',
};
const tw = {
  copyFailed: "複製暫時無法使用，請選取位置後複製。",
  changed: "申請已結束或狀態已更新，請查看聊天結果。",
  review: '查看申請', location: '完整位置', copy: '複製', copied: '已複製',
  details: '任務詳情', requestDetails: '申請詳情', expires: '申請有效期至',
  writeWarning: '寫入可能覆寫該位置既有的內容。',
  security: '批准前請核對操作與授權範圍。僅登入不會授予權限。',
  actions: { read: '讀取', write: '寫入', execute: '執行', delete: '刪除', list: '列出', connect: '連線' },
  title: '代理需要權限', later: '稍後決定', waiting: '等待權限審批',
  loading: '正在讀取申請…', sending: '正在儲存決定…', refresh: '重新整理申請',
  failed: '尚未確認決定是否生效，請先重新整理狀態。',
  unavailable: '審批按鈕暫時無法使用，請重新整理申請。',
  done: '決定已儲存。', stale: '申請已變更或結束，請重新整理狀態。',
};
export function permissionPromptText(locale) {
  return ({ en, 'zh-CN': zh, 'zh-TW': tw, ja })[locale] || en;
}
