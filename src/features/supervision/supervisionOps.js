// Management operations for the Supervision console (Workbench M1).
// Every payload below mirrors a real HASHI handler in
// orchestrator/supervision.py (verified on origin/main):
//   POST   /api/v1/supervision/pair                  {endpoint, code, local_endpoint}
//   POST   /api/v1/supervision/invite                {}
//   POST   /api/v1/supervision/dispatch              {changes, instances}
//   POST   /api/v1/supervision/managed/{id}/removal   {}
//   DELETE /api/v1/supervision/management            {}
// validate_changes() accepts SECTIONS = model | credentials | compute_voice | agent
// with these fields; credentials are deliberately not offered here (a managed
// API key typed into a dashboard field would be the only secret this console
// ever handles).

export const OPS_SECTIONS = Object.freeze({
  model: Object.freeze(['agent', 'default_model', 'effort']),
  compute_voice: Object.freeze(['agent', 'voice_provider', 'voice_name']),
  agent: Object.freeze(['agent', 'prompt', 'skills']),
});

export const SKILL_LIMIT = 64;
export const SKILL_MAX_LENGTH = 80;
export const TARGET_LIMIT = 200;

export function parseSkillList(value) {
  const out = [];
  String(value == null ? '' : value)
    .split(/[,\n]/)
    .forEach((part) => {
      const item = part.trim().slice(0, SKILL_MAX_LENGTH);
      if (item && !out.includes(item) && out.length < SKILL_LIMIT) out.push(item);
    });
  return out;
}

// One dispatch: only the fields the operator actually filled in, only the
// instances they ticked. An empty payload is refused before it leaves.
export function buildDispatch(targets, draft) {
  const changes = {};
  Object.keys(OPS_SECTIONS).forEach((section) => {
    const fields = {};
    OPS_SECTIONS[section].forEach((field) => {
      const value = (draft && draft[section] ? draft[section][field] : '') || '';
      if (field === 'skills') {
        const list = parseSkillList(value);
        if (list.length) fields.skills = list;
        return;
      }
      const text = String(value).trim();
      if (text) fields[field] = text;
    });
    if (Object.keys(fields).length) changes[section] = fields;
  });
  const chosen = Array.isArray(targets)
    ? targets.map((id) => String(id == null ? '' : id).trim()).filter(Boolean).slice(0, TARGET_LIMIT)
    : [];
  return { changes, instances: chosen };
}

// HASHI's role contract (orchestrator/supervision.py): a `standalone` instance
// pairs and mints the first invite, and that is what makes it the
// administrator; only the administrator dispatches or removes instances.
export function opsCapabilities(role) {
  const value = String(role || 'standalone');
  return {
    canPair: value === 'standalone',
    canInvite: value === 'standalone' || value === 'administrator',
    canDispatch: value === 'administrator',
    canLeave: value !== 'standalone',
  };
}

// Reads are sequenced per instance: an abandoned read started for A must not
// consume the number B's own read is validated against.
export function nextReadSequence(store, instance) {
  const next = (store.get(instance) || 0) + 1;
  store.set(instance, next);
  return next;
}

export function isCurrentRead(store, instance, sequence) {
  return store.get(instance) === sequence;
}

export function dispatchProblem(payload) {
  if (!payload || !Object.keys(payload.changes || {}).length) return 'no_changes';
  if (!Array.isArray(payload.instances) || payload.instances.length === 0) return 'no_targets';
  return '';
}

const TEXT = {
  en: {
    pairTitle: 'Pair a managed instance',
    pairEndpoint: 'Administrator endpoint',
    pairCode: 'Invitation code',
    pairSubmit: 'Pair',
    pairDone: 'Paired',
    inviteTitle: 'Create an invitation',
    inviteSubmit: 'Create code',
    inviteCode: 'Invitation code',
    dispatchTitle: 'Send configuration',
    dispatchTargets: 'Managed instances',
    dispatchNoTargets: 'No managed instances have been paired yet',
    dispatchSubmit: 'Send',
    dispatchFailed: 'Dispatch failed',
    sectionModel: 'Model',
    sectionVoice: 'Voice and compute',
    sectionAgent: 'Agent',
    fieldAgent: 'Agent',
    fieldModel: 'Default model',
    fieldEffort: 'Effort',
    fieldVoiceProvider: 'Voice provider',
    fieldVoiceName: 'Voice',
    fieldPrompt: 'Instructions',
    fieldSkills: 'Skills (comma or newline separated)',
    kick: 'Remove',
    unmanage: 'Leave supervision',
    unmanageNote: 'This instance returns to standalone. Only supervision documents are touched.',
    receipt: 'Receipt',
    receiptNone: 'no receipt yet',
    needsAdministrator: 'This instance is not an Administrator, so there is nothing to send from here.',
    controlledRestrictions: 'Control restrictions',
    lockedCapabilities: 'Locked capabilities',
    noLockedCapabilities: 'No capabilities locked',
    enforcementInactive: 'Enforcement off',
    allowedWindow: 'Allowed hours (local time)',
    administratorConnection: 'Administrator connection',
    reportScope: 'Report scope',
    notReported: 'not reported',
    busy: 'Working...',
    actionFailed: 'Action failed',
    switchRequired: 'Turn the gate on above first.',
  },
  ja: {
    pairTitle: '管理対象インスタンスをペアリング',
    pairEndpoint: '管理者エンドポイント',
    pairCode: '招待コード',
    pairSubmit: 'ペアリング',
    pairDone: 'ペアリング完了',
    inviteTitle: '招待を作成',
    inviteSubmit: 'コードを発行',
    inviteCode: '招待コード',
    dispatchTitle: '設定を配信',
    dispatchTargets: '管理対象インスタンス',
    dispatchNoTargets: 'ペアリング済みの管理対象はまだありません',
    dispatchSubmit: '配信',
    dispatchFailed: '配信に失敗しました',
    sectionModel: 'モデル',
    sectionVoice: '音声と計算資源',
    sectionAgent: 'エージェント',
    fieldAgent: 'エージェント',
    fieldModel: '既定モデル',
    fieldEffort: '推論の強さ',
    fieldVoiceProvider: '音声プロバイダー',
    fieldVoiceName: '声',
    fieldPrompt: '指示',
    fieldSkills: 'スキル（カンマまたは改行区切り）',
    kick: '解除',
    unmanage: '管理から外れる',
    unmanageNote: 'このインスタンスは単独モードに戻ります。管理文書だけが変更されます。',
    receipt: '受領記録',
    receiptNone: 'まだ記録はありません',
    needsAdministrator: 'このインスタンスは管理者ではないため、ここから配信するものはありません。',
    controlledRestrictions: '制御制限',
    lockedCapabilities: 'ロック済みの機能',
    noLockedCapabilities: 'ロックされた機能はありません',
    enforcementInactive: '制限の適用はオフ',
    allowedWindow: '利用可能な時間帯（現地時間）',
    administratorConnection: '管理者への接続',
    reportScope: '報告範囲',
    notReported: '未報告',
    busy: '処理中...',
    actionFailed: '操作に失敗しました',
    switchRequired: '先に上のゲートを有効にしてください。',
  },
  'zh-CN': {
    pairTitle: '配对受管实例',
    pairEndpoint: '管理员地址',
    pairCode: '邀请码',
    pairSubmit: '配对',
    pairDone: '已完成配对',
    inviteTitle: '生成邀请',
    inviteSubmit: '生成邀请码',
    inviteCode: '邀请码',
    dispatchTitle: '下发配置',
    dispatchTargets: '受管实例',
    dispatchNoTargets: '还没有已配对的受管实例',
    dispatchSubmit: '下发',
    dispatchFailed: '下发失败',
    sectionModel: '模型',
    sectionVoice: '语音与算力',
    sectionAgent: '代理',
    fieldAgent: '代理',
    fieldModel: '默认模型',
    fieldEffort: '推理强度',
    fieldVoiceProvider: '语音提供方',
    fieldVoiceName: '音色',
    fieldPrompt: '指令',
    fieldSkills: '技能（逗号或换行分隔）',
    kick: '解除',
    unmanage: '退出管理',
    unmanageNote: '本机会回到独立模式，只改动监督相关文档。',
    receipt: '回执',
    receiptNone: '尚无回执',
    needsAdministrator: '本实例不是管理员，这里没有可下发的对象。',
    controlledRestrictions: '受控限制',
    lockedCapabilities: '已锁定能力',
    noLockedCapabilities: '没有锁定能力',
    enforcementInactive: '强制执行已关闭',
    allowedWindow: '允许时段（本机时间）',
    administratorConnection: '管理员连接',
    reportScope: '上报范围',
    notReported: '未上报',
    busy: '处理中...',
    actionFailed: '操作失败',
    switchRequired: '请先打开上方的开关。',
  },
  'zh-TW': {
    pairTitle: '配對受管實例',
    pairEndpoint: '管理員位址',
    pairCode: '邀請碼',
    pairSubmit: '配對',
    pairDone: '已完成配對',
    inviteTitle: '產生邀請',
    inviteSubmit: '產生邀請碼',
    inviteCode: '邀請碼',
    dispatchTitle: '下發設定',
    dispatchTargets: '受管實例',
    dispatchNoTargets: '尚無已配對的受管實例',
    dispatchSubmit: '下發',
    dispatchFailed: '下發失敗',
    sectionModel: '模型',
    sectionVoice: '語音與算力',
    sectionAgent: '代理',
    fieldAgent: '代理',
    fieldModel: '預設模型',
    fieldEffort: '推理強度',
    fieldVoiceProvider: '語音提供者',
    fieldVoiceName: '音色',
    fieldPrompt: '指令',
    fieldSkills: '技能（逗號或換行分隔）',
    kick: '解除',
    unmanage: '退出管理',
    unmanageNote: '本機會回到獨立模式，只改動監督相關文件。',
    receipt: '回執',
    receiptNone: '尚無回執',
    needsAdministrator: '本實例不是管理員，這裡沒有可下發的對象。',
    controlledRestrictions: '受控限制',
    lockedCapabilities: '已鎖定能力',
    noLockedCapabilities: '沒有鎖定能力',
    enforcementInactive: '強制執行已關閉',
    allowedWindow: '允許時段（本機時間）',
    administratorConnection: '管理員連線',
    reportScope: '上報範圍',
    notReported: '未上報',
    busy: '處理中...',
    actionFailed: '操作失敗',
    switchRequired: '請先開啟上方的開關。',
  },
};

export function supervisionOpsText(language) {
  return Object.assign({}, TEXT.en, TEXT[language] || {});
}

export default supervisionOpsText;
