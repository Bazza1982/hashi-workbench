const en = {
  commandMenuBack: '← Back', commandMenuRefresh: '↻ Refresh',
  commandMenu: 'Commands', commandMenuClose: 'Close menu', commandMenuLoading: 'Loading commands…',
  commandMenuEmpty: 'No matching commands', commandMenuUnavailable: 'Menus unavailable. Update HASHI and check the connection.',
  commandMenuPending: 'Applying…', commandMenuExpired: 'This menu has expired. Run its command again.',
  commandMenuFailed: 'Result not confirmed. Check the current state before trying again.',
  commandMenuDisabled: 'Not available in this interface', commandMenuDraft: 'Keep or clear your draft and attachments before choosing a command.',
  commandMenuBusy: 'Wait for the current submission to be accepted before sending a command.',
  commandMenuInsert: 'Insert command', commandMenuSearch: 'Filter commands',
  telegramMirrorDescription: 'Mirror chat turns to Telegram', telegramMirrorBadgeOn: 'TG on', telegramMirrorBadgeOff: 'TG off',
  telegramMirrorStatusOn: 'Telegram mirror: on', telegramMirrorStatusOff: 'Telegram mirror: off',
};
const ja = {
  commandMenuBack: '← 戻る', commandMenuRefresh: '↻ 更新',
  commandMenu: 'コマンド', commandMenuClose: 'メニューを閉じる', commandMenuLoading: 'コマンドを読み込み中…',
  commandMenuEmpty: '一致するコマンドはありません', commandMenuUnavailable: 'メニューを利用できません。HASHI の更新と接続を確認してください。',
  commandMenuPending: '適用中…', commandMenuExpired: 'メニューの期限が切れました。コマンドをもう一度実行してください。',
  commandMenuFailed: '結果を確認できません。再実行する前に現在の状態を確認してください。',
  commandMenuDisabled: 'この画面では利用できません', commandMenuDraft: 'コマンドを選ぶ前に下書きと添付ファイルを保存するか消去してください。',
  commandMenuBusy: '現在の送信が受け付けられるまで待ってから、コマンドを送信してください。',
  commandMenuInsert: 'コマンドを挿入', commandMenuSearch: 'コマンドを絞り込む',
  telegramMirrorDescription: 'チャットのやり取りを Telegram にミラーリングします', telegramMirrorBadgeOn: 'TG オン', telegramMirrorBadgeOff: 'TG オフ',
  telegramMirrorStatusOn: 'Telegram ミラー: オン', telegramMirrorStatusOff: 'Telegram ミラー: オフ',
};
const zhCN = {
  commandMenuBack: '← 返回', commandMenuRefresh: '↻ 刷新',
  commandMenu: '命令', commandMenuClose: '收起菜单', commandMenuLoading: '正在加载命令…',
  commandMenuEmpty: '没有匹配的命令', commandMenuUnavailable: '菜单暂不可用，请更新 HASHI 并检查连接。',
  commandMenuPending: '正在操作…', commandMenuExpired: '菜单已过期，请重新运行对应命令。',
  commandMenuFailed: '操作结果未确认，请先查看当前状态，不要直接重复执行。',
  commandMenuDisabled: '此界面暂不支持', commandMenuDraft: '请先保存或清空草稿和附件，再选择命令。',
  commandMenuBusy: '请等待当前提交被接收后再发送命令。',
  commandMenuInsert: '插入命令', commandMenuSearch: '筛选命令',
  telegramMirrorDescription: '把聊天回合镜像到 Telegram', telegramMirrorBadgeOn: 'TG 开', telegramMirrorBadgeOff: 'TG 关',
  telegramMirrorStatusOn: 'Telegram 镜像：开', telegramMirrorStatusOff: 'Telegram 镜像：关',
};
const zhTW = {
  commandMenuBack: '← 返回', commandMenuRefresh: '↻ 重新整理',
  commandMenu: '命令', commandMenuClose: '收起選單', commandMenuLoading: '正在載入命令…',
  commandMenuEmpty: '沒有符合的命令', commandMenuUnavailable: '選單暫時無法使用，請更新 HASHI 並檢查連線。',
  commandMenuPending: '正在操作…', commandMenuExpired: '選單已過期，請重新執行對應命令。',
  commandMenuFailed: '操作結果尚未確認，請先查看目前狀態，不要直接重複執行。',
  commandMenuDisabled: '此介面暫不支援', commandMenuDraft: '請先儲存或清空草稿和附件，再選擇命令。',
  commandMenuBusy: '請等待目前提交被接收後再傳送命令。',
  commandMenuInsert: '插入命令', commandMenuSearch: '篩選命令',
  telegramMirrorDescription: '將聊天回合鏡像到 Telegram', telegramMirrorBadgeOn: 'TG 開', telegramMirrorBadgeOff: 'TG 關',
  telegramMirrorStatusOn: 'Telegram 鏡像：開', telegramMirrorStatusOff: 'Telegram 鏡像：關',
};
const locales = { en, ja, 'zh-CN': zhCN, 'zh-TW': zhTW };
export function getCommandMenuText(language) { return locales[language] || en; }
