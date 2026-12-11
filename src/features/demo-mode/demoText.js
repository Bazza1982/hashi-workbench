import { LOCALES } from '../../../shared/demo_protocol.js';
export const LANGUAGES = { en: 'English', ja: '日本語', 'zh-CN': '简体中文', 'zh-TW': '繁體中文', ko: '한국어', de: 'Deutsch', fr: 'Français', ru: 'Русский', ar: 'العربية' };
const en = {
  title: 'HASHI Demo', welcome: 'Hello. What would you like to explore?', subtitle: 'Meet HASHI, ask how it works, or simply have a conversation.',
  placeholder: 'Please enter your message…', send: 'Send', stop: 'Stop reply', menu: 'Settings', close: 'Close settings',
  theme: 'Appearance', bright: 'Light', dark: 'Dark', cli: 'Terminal', language: 'Language', conversation: 'Conversation',
  newConversation: 'New conversation', sessionLimit: 'The conversation limit has been reached.', endDemo: 'End and clear demo',
  loading: 'Connecting to the demo…', bootstrapping: 'Preparing your temporary conversation…', queued: 'Waiting for an available slot…',
  starting: 'Starting your assistant…', generating: 'Reply in progress…', stopping: 'Stop requested…', completed: 'Reply complete', failed: 'Reply failed', stopped: 'Reply stopped',
  expired: 'This temporary demo has ended.', startAgain: 'Start a new experience', retry: 'Retry the same message', refresh: 'Reconnect',
  older: 'Earlier messages', latest: 'Back to latest', endFailed: 'The conversation was cleared here, but the server has not confirmed removal. Please retry ending the demo.',
  retention: 'Conversations in this demo service are retained for up to {hours} hours.', idle: 'They may be cleared after {minutes} minutes without a message or a new conversation.',
  safety: 'Please do not share sensitive or confidential information. External model services are used.', details: 'About this temporary demo',
  demo_busy: 'The demo is busy. Please try again shortly.', demo_rate_limited: 'Please pause before trying again.',
  demo_budget_exhausted: 'The demo usage allowance is currently exhausted. It will not retry automatically.',
  demo_unavailable: 'The demo is unavailable. Please reconnect later.', demo_protocol_mismatch: 'The connected backend does not support this demo protocol.',
  demo_invalid_request: 'Please check your message.', demo_message_too_large: 'Your message is too long.',
  demo_run_active: 'A reply is already active in one of your conversations.', demo_idempotency_conflict: 'This send identity belongs to another message. Please reconnect.',
  demo_object_not_found: 'This conversation is not available.', demo_origin_denied: 'This request did not come from the configured demo page.',
  demo_csrf_denied: 'Please reconnect before continuing.', demo_identity_required: 'Your temporary identity is no longer available.', demo_expired: 'This temporary demo has ended.',
  chatCodeCopy: 'Copy', chatCodeCopied: 'Copied', chatCodeLabel: 'Code example', chatCodeCopyFailed: 'Copy was unavailable. Select the text to copy it.', you: 'You', assistant: 'HASHI',
  attachmentMenu: 'Add attachment', uploadFiles: 'Upload files', image: 'Image', file: 'File', removeAttachment: 'Remove {name}', uploading: 'Uploading and sending',
  attachmentSelectionFailed: 'The selected attachment could not be added.', attachmentEmpty: 'Empty files cannot be uploaded.', attachmentUnsupported: 'This file type is not supported in the Demo.', attachmentTooLarge: 'That attachment is too large.', attachmentLimit: 'The attachment limit has been reached.', attachmentTotalTooLarge: 'The combined attachments are too large.',
};
const zhCN = {
  title: 'HASHI 演示', welcome: '您好，想了解些什么？', subtitle: '欢迎了解 HASHI 的功能与运行方式，也可以轻松聊一聊。',
  placeholder: '请输入您的消息…', send: '发送', stop: '停止回复', menu: '设置', close: '关闭设置', theme: '外观', bright: '明亮', dark: '深色', cli: '终端', language: '语言', conversation: '对话',
  newConversation: '新对话', sessionLimit: '已达到本次体验的对话数量上限。', endDemo: '结束并清除体验', loading: '正在连接演示服务…', bootstrapping: '正在准备您的临时对话…',
  queued: '正在等待可用位置…', starting: '正在启动您的助手…', generating: '正在回复…', stopping: '已请求停止…', completed: '回复已完成', failed: '回复未完成', stopped: '回复已停止',
  expired: '本次临时体验已结束。', startAgain: '开始新的体验', retry: '重试同一条消息', refresh: '重新连接', older: '较早的消息', latest: '返回最新消息',
  endFailed: '本页对话已清除，但服务器尚未确认删除。请重试结束体验。', retention: '对话在本演示服务中最长保留 {hours} 小时。', idle: '若 {minutes} 分钟内未发送消息或新建对话，可能提前清除。',
  safety: '请勿提交敏感或机密资料。本演示会调用外部模型服务。', details: '关于临时体验', demo_busy: '当前体验人数较多，请稍后再试。', demo_rate_limited: '操作较为频繁，请稍后再试。',
  demo_budget_exhausted: '演示使用额度暂时已用尽，系统不会自动重试。', demo_unavailable: '演示服务暂时不可用，请稍后重新连接。', demo_protocol_mismatch: '当前后台尚不支持此演示协议。',
  demo_invalid_request: '请检查消息内容。', demo_message_too_large: '消息过长，请适当缩短。', demo_run_active: '您的另一个对话仍在回复中。', demo_idempotency_conflict: '此发送标识已用于另一条消息，请重新连接。',
  demo_object_not_found: '此对话当前不可用。', demo_origin_denied: '请求并非来自配置的演示页面。', demo_csrf_denied: '请重新连接后继续。', demo_identity_required: '临时身份已失效。', demo_expired: '本次临时体验已结束。',
  chatCodeCopy: '复制', chatCodeCopied: '已复制', chatCodeLabel: '代码示例', chatCodeCopyFailed: '暂时无法复制，请选择文字手动复制。', you: '您', assistant: 'HASHI',
  attachmentMenu: '添加附件', uploadFiles: '上传文件', image: '图片', file: '文件', removeAttachment: '移除 {name}', uploading: '正在上传并发送',
  attachmentSelectionFailed: '无法添加所选附件。', attachmentEmpty: '不能上传空文件。', attachmentUnsupported: '演示模式不支持此文件类型。', attachmentTooLarge: '单个附件超过大小限制。', attachmentLimit: '附件数量已达上限。', attachmentTotalTooLarge: '附件总大小超过限制。',
};
const zhTW = {
  title: 'HASHI 示範', welcome: '您好，想了解些什麼？', subtitle: '歡迎了解 HASHI 的功能與運作方式，也可以輕鬆聊一聊。',
  placeholder: '請輸入您的訊息…', send: '傳送', stop: '停止回覆', menu: '設定', close: '關閉設定', theme: '外觀', bright: '明亮', dark: '深色', cli: '終端', language: '語言', conversation: '對話',
  newConversation: '新對話', sessionLimit: '已達到本次體驗的對話數量上限。', endDemo: '結束並清除體驗', loading: '正在連接示範服務…', bootstrapping: '正在準備您的臨時對話…',
  queued: '正在等待可用位置…', starting: '正在啟動您的助手…', generating: '正在回覆…', stopping: '已請求停止…', completed: '回覆已完成', failed: '回覆未完成', stopped: '回覆已停止',
  expired: '本次臨時體驗已結束。', startAgain: '開始新的體驗', retry: '重試同一則訊息', refresh: '重新連接', older: '較早的訊息', latest: '返回最新訊息',
  endFailed: '本頁對話已清除，但伺服器尚未確認刪除。請重試結束體驗。', retention: '對話在本示範服務中最長保留 {hours} 小時。', idle: '若 {minutes} 分鐘內未傳送訊息或建立對話，可能提前清除。',
  safety: '請勿提交敏感或機密資料。本示範會使用外部模型服務。', details: '關於臨時體驗', demo_busy: '目前體驗人數較多，請稍後再試。', demo_rate_limited: '操作較為頻繁，請稍後再試。',
  demo_budget_exhausted: '示範使用額度暫時已用盡，系統不會自動重試。', demo_unavailable: '示範服務暫時無法使用，請稍後重新連接。', demo_protocol_mismatch: '目前後端尚不支援此示範協定。',
  demo_invalid_request: '請檢查訊息內容。', demo_message_too_large: '訊息過長，請適當縮短。', demo_run_active: '您的另一個對話仍在回覆中。', demo_idempotency_conflict: '此傳送識別碼已用於另一則訊息，請重新連接。',
  demo_object_not_found: '此對話目前無法使用。', demo_origin_denied: '請求並非來自設定的示範頁面。', demo_csrf_denied: '請重新連接後繼續。', demo_identity_required: '臨時身分已失效。', demo_expired: '本次臨時體驗已結束。',
  chatCodeCopy: '複製', chatCodeCopied: '已複製', chatCodeLabel: '程式碼範例', chatCodeCopyFailed: '暫時無法複製，請選取文字手動複製。', you: '您', assistant: 'HASHI',
  attachmentMenu: '加入附件', uploadFiles: '上傳檔案', image: '圖片', file: '檔案', removeAttachment: '移除 {name}', uploading: '正在上傳並傳送',
  attachmentSelectionFailed: '無法加入所選附件。', attachmentEmpty: '不能上傳空檔案。', attachmentUnsupported: '示範模式不支援此檔案類型。', attachmentTooLarge: '單一附件超過大小限制。', attachmentLimit: '附件數量已達上限。', attachmentTotalTooLarge: '附件總大小超過限制。',
};
const ja = {
  title: 'HASHI デモ', welcome: 'こんにちは。どのようなことをお知りになりたいですか？', subtitle: 'HASHI の機能や仕組みについてご質問いただけます。気軽な会話もお楽しみください。',
  placeholder: 'メッセージを入力してください…', send: '送信', stop: '回答を停止', menu: '設定', close: '設定を閉じる', theme: '外観', bright: 'ライト', dark: 'ダーク', cli: 'ターミナル', language: '言語', conversation: '会話',
  newConversation: '新しい会話', sessionLimit: 'この体験で作成できる会話数の上限に達しました。', endDemo: '体験を終了して削除', loading: 'デモに接続しています…', bootstrapping: '一時的な会話を準備しています…',
  queued: '空き枠を待っています…', starting: 'アシスタントを起動しています…', generating: '回答を作成しています…', stopping: '停止をリクエストしました…', completed: '回答が完了しました', failed: '回答を完了できませんでした', stopped: '回答を停止しました',
  expired: 'この一時的な体験は終了しました。', startAgain: '新しい体験を開始', retry: '同じメッセージを再試行', refresh: '再接続', older: '以前のメッセージ', latest: '最新のメッセージに戻る',
  endFailed: 'この画面の会話は消去しましたが、サーバーでの削除は確認できていません。終了を再試行してください。', retention: 'このデモサービス内の会話は最大 {hours} 時間保存されます。', idle: '{minutes} 分間メッセージの送信や会話の作成がない場合は、それ以前に削除されることがあります。',
  safety: '機密情報やセンシティブな情報は入力しないでください。外部のモデルサービスを利用します。', details: '一時的なデモについて', demo_busy: '現在混み合っています。少し経ってからお試しください。', demo_rate_limited: '操作の間隔を空けてお試しください。',
  demo_budget_exhausted: '現在デモの利用上限に達しています。自動的な再試行は行いません。', demo_unavailable: '現在デモをご利用いただけません。後ほど再接続してください。', demo_protocol_mismatch: '接続先はこのデモプロトコルに対応していません。',
  demo_invalid_request: 'メッセージをご確認ください。', demo_message_too_large: 'メッセージが長すぎます。短くしてお試しください。', demo_run_active: '別の会話で回答を処理しています。', demo_idempotency_conflict: 'この送信識別子は別のメッセージで使用済みです。再接続してください。',
  demo_object_not_found: 'この会話はご利用いただけません。', demo_origin_denied: '設定されたデモページからのリクエストではありません。', demo_csrf_denied: '再接続してからお続けください。', demo_identity_required: '一時的な識別情報は無効になりました。', demo_expired: 'この一時的な体験は終了しました。',
  chatCodeCopy: 'コピー', chatCodeCopied: 'コピーしました', chatCodeLabel: 'コード例', chatCodeCopyFailed: 'コピーできませんでした。文字を選択してコピーしてください。', you: 'あなた', assistant: 'HASHI',
  attachmentMenu: '添付ファイルを追加', uploadFiles: 'ファイルをアップロード', image: '画像', file: 'ファイル', removeAttachment: '{name} を削除', uploading: 'アップロードして送信中',
  attachmentSelectionFailed: '選択した添付ファイルを追加できませんでした。', attachmentEmpty: '空のファイルはアップロードできません。', attachmentUnsupported: 'このファイル形式はデモでは利用できません。', attachmentTooLarge: '添付ファイルが大きすぎます。', attachmentLimit: '添付ファイル数の上限に達しました。', attachmentTotalTooLarge: '添付ファイルの合計サイズが上限を超えています。',
};
export const DEMO_TEXT = { en, ja, 'zh-CN': zhCN, 'zh-TW': zhTW };
const PROFILE_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const PROFILE_TEXT_KEYS = new Set(Object.keys(en));
const PROFILE_LOCALES = Object.keys(DEMO_TEXT);
const MAX_PROFILE_TEXT_LENGTH = 2000;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype;
}
function profileError(field) { throw new Error(`Invalid Demo Profile: ${field}`); }
function textValue(value, field, { allowEmpty = false, maximum = MAX_PROFILE_TEXT_LENGTH } = {}) {
  if (typeof value !== 'string' || value.length > maximum || (!allowEmpty && !value.trim())) profileError(field);
  return value;
}
function freezeCopy(copy) {
  return Object.freeze(Object.fromEntries(PROFILE_LOCALES.map(locale => [locale, Object.freeze({ ...copy[locale] })])));
}

const DEFAULT_PROFILE_COPY = freezeCopy(DEMO_TEXT);
export const DEFAULT_DEMO_PROFILE = Object.freeze({
  version: 1,
  id: 'hashi-demo',
  brand: Object.freeze({ primary: 'HASHI', accent: 'DEMO' }),
  copy: DEFAULT_PROFILE_COPY,
});

/** Validate a deployment Site Profile and merge its presentation copy over HASHI Demo defaults. */
export function normalizeDemoProfile(raw) {
  if (raw === undefined || raw === DEFAULT_DEMO_PROFILE) return DEFAULT_DEMO_PROFILE;
  if (!isPlainObject(raw) || raw.version !== 1) profileError('version');
  for (const key of Object.keys(raw)) {
    if (!['version', 'id', 'brand', 'copy'].includes(key)) profileError(key);
  }
  const id = raw.id === undefined ? DEFAULT_DEMO_PROFILE.id : textValue(raw.id, 'id', { maximum: 64 });
  if (!PROFILE_ID.test(id)) profileError('id');
  const brand = raw.brand === undefined ? {} : raw.brand;
  if (!isPlainObject(brand)) profileError('brand');
  for (const key of Object.keys(brand)) {
    if (!['primary', 'accent'].includes(key)) profileError(`brand.${key}`);
  }
  const primary = brand.primary === undefined
    ? DEFAULT_DEMO_PROFILE.brand.primary
    : textValue(brand.primary, 'brand.primary', { maximum: 80 });
  const accent = brand.accent === undefined
    ? DEFAULT_DEMO_PROFILE.brand.accent
    : textValue(brand.accent, 'brand.accent', { allowEmpty: true, maximum: 80 });
  const rawCopy = raw.copy === undefined ? {} : raw.copy;
  if (!isPlainObject(rawCopy)) profileError('copy');
  for (const locale of Object.keys(rawCopy)) {
    if (!PROFILE_LOCALES.includes(locale)) profileError(`copy.${locale}`);
  }

  const copy = {};
  for (const locale of PROFILE_LOCALES) {
    const layers = locale === 'en' ? [rawCopy.en] : [rawCopy.en, rawCopy[locale]];
    const values = { ...DEMO_TEXT[locale] };
    for (const layer of layers) {
      if (layer === undefined) continue;
      if (!isPlainObject(layer)) profileError(`copy.${locale}`);
      for (const [key, value] of Object.entries(layer)) {
        if (!PROFILE_TEXT_KEYS.has(key)) profileError(`copy.${locale}.${key}`);
        values[key] = textValue(value, `copy.${locale}.${key}`);
      }
    }
    copy[locale] = values;
  }
  return Object.freeze({ version: 1, id, brand: Object.freeze({ primary, accent }), copy: freezeCopy(copy) });
}

export function getDemoText(locale, profile = DEFAULT_DEMO_PROFILE) {
  if (profile === DEFAULT_DEMO_PROFILE) return DEMO_TEXT[locale] || en;
  return profile?.copy?.[locale] || profile?.copy?.en || DEMO_TEXT[locale] || en;
}
export function retentionText(locale, limits, profile = DEFAULT_DEMO_PROFILE) {
  if (!limits) return '';
  const t = getDemoText(locale, profile);
  const hours = String(Math.round(limits.absolute_ttl_seconds / 36) / 100);
  const minutes = String(Math.round(limits.idle_ttl_seconds / 0.6) / 100);
  return [t.retention.replace('{hours}', hours), limits.idle_ttl_seconds ? t.idle.replace('{minutes}', minutes) : '', t.safety].filter(Boolean).join(' ');
}
export function detectDemoLocale(languages = []) {
  for (const raw of languages) {
    const s = String(raw).toLowerCase();
    if (s.startsWith('zh')) return /hant|tw|hk|mo/.test(s) ? 'zh-TW' : 'zh-CN';
    const match = LOCALES.find(x => x.toLowerCase() === s || x === s.split('-')[0]); if (match) return match;
  }
  return 'en';
}
