export type TemplateBindingLocale = 'en' | 'en-AU' | 'ja' | 'zh-CN' | 'zh-TW'

export interface TemplateBindingMessages {
  bindings: string
  insertBinding: string
  bindingInspector: string
  newBinding: string
  label: string
  key: string
  description: string
  type: string
  cardinality: string
  required: string
  fallback: string
  defaultValue: string
  advanced: string
  formattingJson: string
  constraintsJson: string
  sourceReferenceJson: string
  currentValue: string
  empty: string
  filled: string
  defaulted: string
  invalid: string
  orphaned: string
  unsupported: string
  clear: string
  fill: string
  applyDefault: string
  saveChanges: string
  removePlacement: string
  diagnostics: string
  noBindings: string
  selectBinding: string
  invalidContract: string
  readOnlyContract: string
  officeFlattenWarning: string
  continueExport: string
  singleTableOnly: string
  selectWorksheet: string
  cancel: string
  close: string
}

const ENGLISH: TemplateBindingMessages = {
  bindings: 'Template bindings',
  insertBinding: 'Insert binding',
  bindingInspector: 'Binding inspector',
  newBinding: 'New binding',
  label: 'Label',
  key: 'Key',
  description: 'Description',
  type: 'Value type',
  cardinality: 'Cardinality',
  required: 'Required',
  fallback: 'Placeholder / fallback',
  defaultValue: 'Default value',
  advanced: 'Advanced contract fields',
  formattingJson: 'Formatting (JSON)',
  constraintsJson: 'Constraints (JSON)',
  sourceReferenceJson: 'Optional source reference (JSON)',
  currentValue: 'Current value',
  empty: 'Empty',
  filled: 'Filled',
  defaulted: 'Defaulted',
  invalid: 'Invalid',
  orphaned: 'Orphaned',
  unsupported: 'Unsupported',
  clear: 'Clear value',
  fill: 'Fill value',
  applyDefault: 'Apply default',
  saveChanges: 'Save changes',
  removePlacement: 'Remove placement',
  diagnostics: 'Diagnostics',
  noBindings: 'No template bindings',
  selectBinding: 'Select a binding to inspect it.',
  invalidContract: 'This binding contract is invalid. Correct the reported errors before saving.',
  readOnlyContract: 'This contract version is preserved in read-only mode.',
  officeFlattenWarning:
    'Office export flattens visible values and does not preserve binding identity.',
  continueExport: 'Continue with export?',
  singleTableOnly: 'Nexcel v1 supports one table only. Additional worksheets are not imported.',
  selectWorksheet: 'This workbook has several worksheets. Choose the worksheet to import:',
  cancel: 'Cancel',
  close: 'Close',
}

const MESSAGES: Record<TemplateBindingLocale, TemplateBindingMessages> = {
  en: ENGLISH,
  'en-AU': ENGLISH,
  ja: {
    bindings: 'テンプレートバインディング',
    insertBinding: 'バインディングを挿入',
    bindingInspector: 'バインディングインスペクター',
    newBinding: '新しいバインディング',
    label: 'ラベル',
    key: 'キー',
    description: '説明',
    type: '値の型',
    cardinality: 'カーディナリティ',
    required: '必須',
    fallback: 'プレースホルダー／フォールバック',
    defaultValue: '既定値',
    advanced: '高度な契約フィールド',
    formattingJson: '書式設定（JSON）',
    constraintsJson: '制約（JSON）',
    sourceReferenceJson: '任意のソース参照（JSON）',
    currentValue: '現在の値',
    empty: '未入力',
    filled: '入力済み',
    defaulted: '既定値',
    invalid: '無効',
    orphaned: '参照先なし',
    unsupported: '未対応',
    clear: '値をクリア',
    fill: '値を入力',
    applyDefault: '既定値を適用',
    saveChanges: '変更を保存',
    removePlacement: '配置を削除',
    diagnostics: '診断',
    noBindings: 'テンプレートバインディングはありません',
    selectBinding: '確認するバインディングを選択してください。',
    invalidContract:
      'バインディング契約が無効です。保存する前に報告されたエラーを修正してください。',
    readOnlyContract: 'この契約バージョンは読み取り専用で保持されます。',
    officeFlattenWarning:
      'Office への書き出しでは表示値がフラット化され、バインディング ID は保持されません。',
    continueExport: '書き出しを続行しますか？',
    singleTableOnly:
      'Nexcel v1 は 1 つのテーブルのみ対応します。追加のワークシートは読み込まれません。',
    selectWorksheet: '複数のワークシートがあります。読み込むワークシートを選択してください：',
    cancel: 'キャンセル',
    close: '閉じる',
  },
  'zh-CN': {
    bindings: '模板绑定',
    insertBinding: '插入绑定',
    bindingInspector: '绑定检查器',
    newBinding: '新建绑定',
    label: '标签',
    key: '键',
    description: '说明',
    type: '值类型',
    cardinality: '基数',
    required: '必填',
    fallback: '占位符／回退值',
    defaultValue: '默认值',
    advanced: '高级契约字段',
    formattingJson: '格式设置（JSON）',
    constraintsJson: '约束（JSON）',
    sourceReferenceJson: '可选数据源引用（JSON）',
    currentValue: '当前值',
    empty: '未填充',
    filled: '已填充',
    defaulted: '已采用默认值',
    invalid: '无效',
    orphaned: '目标失效',
    unsupported: '不受支持',
    clear: '清空值',
    fill: '填充值',
    applyDefault: '采用默认值',
    saveChanges: '保存更改',
    removePlacement: '移除放置位置',
    diagnostics: '诊断',
    noBindings: '没有模板绑定',
    selectBinding: '请选择一个绑定进行检查。',
    invalidContract: '绑定契约无效。保存前请修复报告的错误。',
    readOnlyContract: '此契约版本将以只读方式保留。',
    officeFlattenWarning: '导出到 Office 会将可见值扁平化，且不会保留绑定身份。',
    continueExport: '是否继续导出？',
    singleTableOnly: 'Nexcel v1 仅支持一个表；不会导入其他工作表。',
    selectWorksheet: '该工作簿包含多个工作表，请选择要导入的工作表：',
    cancel: '取消',
    close: '关闭',
  },
  'zh-TW': {
    bindings: '範本綁定',
    insertBinding: '插入綁定',
    bindingInspector: '綁定檢查器',
    newBinding: '新增綁定',
    label: '標籤',
    key: '鍵值',
    description: '說明',
    type: '值類型',
    cardinality: '基數',
    required: '必填',
    fallback: '預留位置／後備值',
    defaultValue: '預設值',
    advanced: '進階契約欄位',
    formattingJson: '格式設定（JSON）',
    constraintsJson: '約束（JSON）',
    sourceReferenceJson: '選用資料來源參照（JSON）',
    currentValue: '目前值',
    empty: '未填入',
    filled: '已填入',
    defaulted: '已採用預設值',
    invalid: '無效',
    orphaned: '目標失效',
    unsupported: '不支援',
    clear: '清除值',
    fill: '填入值',
    applyDefault: '採用預設值',
    saveChanges: '儲存變更',
    removePlacement: '移除放置位置',
    diagnostics: '診斷',
    noBindings: '沒有範本綁定',
    selectBinding: '請選擇一個綁定進行檢查。',
    invalidContract: '綁定契約無效。儲存前請修正回報的錯誤。',
    readOnlyContract: '此契約版本將以唯讀方式保留。',
    officeFlattenWarning: '匯出至 Office 會將可見值扁平化，且不會保留綁定身分。',
    continueExport: '是否繼續匯出？',
    singleTableOnly: 'Nexcel v1 僅支援一個資料表；不會匯入其他工作表。',
    selectWorksheet: '該活頁簿包含多個工作表，請選擇要匯入的工作表：',
    cancel: '取消',
    close: '關閉',
  },
}

export function templateBindingLocale(
  rawLocale = globalThis.navigator?.language ?? 'en'
): TemplateBindingLocale {
  const normalized = rawLocale.replace('_', '-')
  if (/^ja(?:-|$)/iu.test(normalized)) return 'ja'
  if (/^zh-(?:TW|HK|MO)(?:-|$)/iu.test(normalized)) return 'zh-TW'
  if (/^zh(?:-|$)/iu.test(normalized)) return 'zh-CN'
  if (/^en-AU(?:-|$)/iu.test(normalized)) return 'en-AU'
  return 'en'
}

export function templateBindingText(locale = templateBindingLocale()): TemplateBindingMessages {
  return MESSAGES[locale] ?? ENGLISH
}
