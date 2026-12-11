const TEXT = {
  en: {
    add: 'Add workzone', edit: 'Edit', remove: 'Remove', main: 'Main', slot: 'Workzone slot',
    path: 'Folder path', save: 'Save', cancel: 'Cancel', confirmRemove: 'Confirm removal',
    addTitle: 'Add workzone', editTitle: 'Edit workzone', removeTitle: 'Remove workzone',
    removeHelp: 'Only the workzone link is removed; the folder is not deleted.',
    invalid: 'Enter a valid folder path.', changed: 'This workzone changed. Close and reopen it before trying again.',
    uncertain: 'The result is uncertain. Close and refresh before trying again.',
  },
  ja: {
    add: '作業領域を追加', edit: '編集', remove: '解除', main: 'メイン', slot: '作業領域の番号',
    path: 'フォルダーのパス', save: '保存', cancel: 'キャンセル', confirmRemove: '解除を確認',
    addTitle: '作業領域を追加', editTitle: '作業領域を編集', removeTitle: '作業領域を解除',
    removeHelp: '作業領域との紐付けだけを解除します。フォルダーは削除しません。',
    invalid: '有効なフォルダーのパスを入力してください。', changed: '作業領域が変更されました。閉じてから開き直してください。',
    uncertain: '結果を確認できません。閉じて更新してから再試行してください。',
  },
  'zh-CN': {
    add: '添加工作区', edit: '编辑', remove: '移除', main: '主工作区', slot: '工作区编号',
    path: '文件夹路径', save: '保存', cancel: '取消', confirmRemove: '确认移除',
    addTitle: '添加工作区', editTitle: '编辑工作区', removeTitle: '移除工作区',
    removeHelp: '只移除工作区关联，不会删除文件夹。',
    invalid: '请输入有效的文件夹路径。', changed: '工作区已发生变化，请关闭后重新打开。',
    uncertain: '无法确认操作结果，请关闭并刷新后再试。',
  },
  'zh-TW': {
    add: '新增工作區', edit: '編輯', remove: '移除', main: '主工作區', slot: '工作區編號',
    path: '資料夾路徑', save: '儲存', cancel: '取消', confirmRemove: '確認移除',
    addTitle: '新增工作區', editTitle: '編輯工作區', removeTitle: '移除工作區',
    removeHelp: '只移除工作區關聯，不會刪除資料夾。',
    invalid: '請輸入有效的資料夾路徑。', changed: '工作區已變更，請關閉後重新開啟。',
    uncertain: '無法確認操作結果，請關閉並重新整理後再試。',
  },
};
export function workzoneManagementText(language) {
  return TEXT[language] || TEXT.en;
}
