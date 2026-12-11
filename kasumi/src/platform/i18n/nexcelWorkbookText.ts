export type NexcelWorkbookLocale = 'en' | 'en-AU' | 'ja' | 'zh-CN' | 'zh-TW'

export interface NexcelWorkbookMessages {
  hiddenSheet: string
  veryHiddenSheet: string
  hiddenSheetAria: string
  veryHiddenSheetAria: string
  diagnosticCount: string
  sourceCached: string
  cacheMissing: string
  cacheStale: string
  cacheInvalidated: string
  formulaCacheAria: string
  mergeLabel: string
  drawingInventory: string
  safeWorkingCopyXlsx: string
  safeWorkingCopyWarning: string
  safeWorkingCopyFormulaWarning: string
  continueSafeExport: string
  dimensionWorksheetChanged: string
  dimensionColumnIdentityUnavailable: string
  dimensionRowIdentityUnavailable: string
  dimensionColumnWidthOutOfRange: string
  dimensionRowHeightOutOfRange: string
}

const ENGLISH: NexcelWorkbookMessages = {
  hiddenSheet: 'Hidden',
  veryHiddenSheet: 'Very hidden',
  hiddenSheetAria: '{name}, hidden source worksheet, exposed for review',
  veryHiddenSheetAria: '{name}, very-hidden source worksheet, exposed for review',
  diagnosticCount: '{count} diagnostics',
  sourceCached: 'Source cached value',
  cacheMissing: 'Cached value missing',
  cacheStale: 'Cached value may be stale',
  cacheInvalidated: 'Cached value invalidated by edit',
  formulaCacheAria: 'Formula cache status: {status}',
  mergeLabel: 'Merged source range {range}',
  drawingInventory: 'Imported {kind} placeholder; source drawing is inventory-only',
  safeWorkingCopyXlsx: 'Export safe working-copy XLSX',
  safeWorkingCopyWarning: 'This creates a macro-free working copy. It does not replace or preserve the byte-exact original workbook.',
  safeWorkingCopyFormulaWarning: 'Formulas are exported as cached values only. Missing or invalidated caches become blank so active references cannot be reactivated.',
  continueSafeExport: 'Continue with safe export?',
  dimensionWorksheetChanged: 'The worksheet changed before the dimension could be saved.',
  dimensionColumnIdentityUnavailable: 'The column identity is unavailable.',
  dimensionRowIdentityUnavailable: 'The row identity is unavailable.',
  dimensionColumnWidthOutOfRange: 'The column width is outside the workbook contract.',
  dimensionRowHeightOutOfRange: 'The row height is outside the workbook contract.',
}

const MESSAGES: Record<NexcelWorkbookLocale, NexcelWorkbookMessages> = {
  en: ENGLISH,
  'en-AU': ENGLISH,
  ja: {
    hiddenSheet: '非表示',
    veryHiddenSheet: '完全非表示',
    hiddenSheetAria: '{name}、元の非表示ワークシート（レビュー用に表示）',
    veryHiddenSheetAria: '{name}、元の完全非表示ワークシート（レビュー用に表示）',
    diagnosticCount: '診断 {count} 件',
    sourceCached: '元ファイルのキャッシュ値',
    cacheMissing: 'キャッシュ値なし',
    cacheStale: 'キャッシュ値が古い可能性あり',
    cacheInvalidated: '編集によりキャッシュ値が無効',
    formulaCacheAria: '数式キャッシュ状態：{status}',
    mergeLabel: '元の結合範囲 {range}',
    drawingInventory: '読み込まれた {kind} のプレースホルダー（元の描画は一覧情報のみ）',
    safeWorkingCopyXlsx: '安全な作業用 XLSX を書き出す',
    safeWorkingCopyWarning: 'マクロを含まない作業用コピーを作成します。バイト単位で同一の元ブックを置き換えたり保持したりするものではありません。',
    safeWorkingCopyFormulaWarning: '数式はキャッシュ値のみを書き出します。キャッシュがない、または無効な場合は空欄にして、アクティブな参照の再有効化を防ぎます。',
    continueSafeExport: '安全な書き出しを続けますか？',
    dimensionWorksheetChanged: 'サイズを保存する前にワークシートが変更されました。',
    dimensionColumnIdentityUnavailable: '列の識別情報を利用できません。',
    dimensionRowIdentityUnavailable: '行の識別情報を利用できません。',
    dimensionColumnWidthOutOfRange: '列幅がワークブック契約の範囲外です。',
    dimensionRowHeightOutOfRange: '行の高さがワークブック契約の範囲外です。',
  },
  'zh-CN': {
    hiddenSheet: '隐藏',
    veryHiddenSheet: '深度隐藏',
    hiddenSheetAria: '{name}，源文件中的隐藏工作表，现已显示供审阅',
    veryHiddenSheetAria: '{name}，源文件中的深度隐藏工作表，现已显示供审阅',
    diagnosticCount: '{count} 条诊断',
    sourceCached: '源文件缓存值',
    cacheMissing: '缺少缓存值',
    cacheStale: '缓存值可能过期',
    cacheInvalidated: '缓存值因编辑而失效',
    formulaCacheAria: '公式缓存状态：{status}',
    mergeLabel: '源文件合并区域 {range}',
    drawingInventory: '已导入 {kind} 占位符；源绘图仅保留清单信息',
    safeWorkingCopyXlsx: '导出安全工作副本 XLSX',
    safeWorkingCopyWarning: '这会创建不含宏的工作副本，不会替代或保留字节完全一致的原始工作簿。',
    safeWorkingCopyFormulaWarning: '公式只会导出缓存值；缺少或已失效的缓存会导出为空白，避免重新激活活动引用。',
    continueSafeExport: '继续安全导出吗？',
    dimensionWorksheetChanged: '保存尺寸前工作表已发生变化。',
    dimensionColumnIdentityUnavailable: '列标识不可用。',
    dimensionRowIdentityUnavailable: '行标识不可用。',
    dimensionColumnWidthOutOfRange: '列宽超出工作簿契约允许的范围。',
    dimensionRowHeightOutOfRange: '行高超出工作簿契约允许的范围。',
  },
  'zh-TW': {
    hiddenSheet: '隱藏',
    veryHiddenSheet: '深度隱藏',
    hiddenSheetAria: '{name}，來源檔案中的隱藏工作表，現已顯示供檢閱',
    veryHiddenSheetAria: '{name}，來源檔案中的深度隱藏工作表，現已顯示供檢閱',
    diagnosticCount: '{count} 項診斷',
    sourceCached: '來源檔案快取值',
    cacheMissing: '缺少快取值',
    cacheStale: '快取值可能過期',
    cacheInvalidated: '快取值因編輯而失效',
    formulaCacheAria: '公式快取狀態：{status}',
    mergeLabel: '來源檔案合併範圍 {range}',
    drawingInventory: '已匯入 {kind} 預留位置；來源繪圖僅保留清單資訊',
    safeWorkingCopyXlsx: '匯出安全工作副本 XLSX',
    safeWorkingCopyWarning: '這會建立不含巨集的工作副本，不會取代或保留位元組完全一致的原始活頁簿。',
    safeWorkingCopyFormulaWarning: '公式只會匯出快取值；缺少或已失效的快取會匯出為空白，避免重新啟用主動參照。',
    continueSafeExport: '繼續安全匯出嗎？',
    dimensionWorksheetChanged: '儲存尺寸前，工作表已發生變更。',
    dimensionColumnIdentityUnavailable: '欄識別資訊無法使用。',
    dimensionRowIdentityUnavailable: '列識別資訊無法使用。',
    dimensionColumnWidthOutOfRange: '欄寬超出活頁簿契約允許的範圍。',
    dimensionRowHeightOutOfRange: '列高超出活頁簿契約允許的範圍。',
  },
}

export function nexcelWorkbookLocale(
  rawLocale = globalThis.navigator?.language ?? 'en'
): NexcelWorkbookLocale {
  const normalized = rawLocale.replace('_', '-')
  if (/^ja(?:-|$)/iu.test(normalized)) return 'ja'
  if (/^zh-(?:TW|HK|MO)(?:-|$)/iu.test(normalized)) return 'zh-TW'
  if (/^zh(?:-|$)/iu.test(normalized)) return 'zh-CN'
  if (/^en-AU(?:-|$)/iu.test(normalized)) return 'en-AU'
  return 'en'
}

export function nexcelWorkbookText(
  locale = nexcelWorkbookLocale()
): NexcelWorkbookMessages {
  return MESSAGES[locale] ?? ENGLISH
}

export function interpolateNexcelText(
  value: string,
  replacements: Record<string, string>
): string {
  return Object.entries(replacements).reduce(
    (current, [key, replacement]) => current.split(`{${key}}`).join(replacement),
    value
  )
}
