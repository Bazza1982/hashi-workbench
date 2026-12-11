import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ACTIVE_CANVAS_STORAGE_KEY,
  CANVAS_EDGE_RELATIONS,
  canvasEdgeFlowEndpoints,
  canvasEdgePresentation,
  canvasMessageReference,
  canvasNodeStackLayer,
  contentNodes,
  formatCanvasListMeta,
  nextCanvasPosition,
  readStoredActiveCanvasId,
  writeStoredActiveCanvasId,
} from './canvasPolicy.js';
import { CANVAS_LOCALES, getCanvasText } from './canvasText.js';

test('automatic node placement is deterministic and bounded to named columns', () => {
  assert.deepEqual(nextCanvasPosition(0), { x: 64, y: 64 });
  assert.deepEqual(nextCanvasPosition(4), { x: 64, y: 288 });
});

test('active canvas id storage is best-effort and list meta is content-free', () => {
  const memory = new Map();
  const storage = {
    getItem: (key) => (memory.has(key) ? memory.get(key) : null),
    setItem: (key, value) => { memory.set(key, String(value)); },
    removeItem: (key) => { memory.delete(key); },
  };
  assert.equal(readStoredActiveCanvasId(storage), null);
  writeStoredActiveCanvasId('intent-alpha', storage);
  assert.equal(memory.get(ACTIVE_CANVAS_STORAGE_KEY), 'intent-alpha');
  assert.equal(readStoredActiveCanvasId(storage), 'intent-alpha');
  writeStoredActiveCanvasId('', storage);
  assert.equal(readStoredActiveCanvasId(storage), null);

  const text = getCanvasText('en');
  assert.match(
    formatCanvasListMeta({ node_count: 3, updated_at: '2026-07-25T12:00:00Z' }, text),
    /3 nodes · 2026-07-25/,
  );
});

test('message references prefer authoritative ids and retain safe fallback provenance', () => {
  assert.equal(canvasMessageReference('zelda', { messageRef: 'msg-1' }), 'msg-1');
  assert.match(canvasMessageReference('zelda', { role: 'assistant', timestamp: 'now' }), /^zelda:/);
});

test('every explicitly selected Canvas item can enter reviewed agent context', () => {
  assert.deepEqual(
    contentNodes([{ id: 'a', type: 'agent' }, { id: 'n', type: 'note' }]).map((node) => node.id),
    ['a', 'n'],
  );
});

test('every Canvas relationship has a distinct semantic edge presentation', () => {
  assert.deepEqual(CANVAS_EDGE_RELATIONS, [
    'related', 'derived_from', 'sent_to', 'depends_on',
  ]);
  assert.deepEqual(
    CANVAS_EDGE_RELATIONS.map((relation) => canvasEdgePresentation(relation).className),
    [
      'canvas-edge--related',
      'canvas-edge--derived-from',
      'canvas-edge--sent-to',
      'canvas-edge--depends-on',
    ],
  );
  assert.equal(canvasEdgePresentation('related').directed, false);
  assert.ok(CANVAS_EDGE_RELATIONS.slice(1).every(
    (relation) => canvasEdgePresentation(relation).directed,
  ));
  assert.equal(canvasEdgePresentation('unsupported').relation, 'related');
  assert.deepEqual(
    canvasEdgeFlowEndpoints({ source: 'task', target: 'input', relation: 'depends_on' }),
    {
      relation: 'depends_on',
      directed: true,
      reversed: true,
      semanticSource: 'task',
      semanticTarget: 'input',
      source: 'input',
      target: 'task',
    },
  );
});

test('required locales describe derived_from using the persisted source-relation-target contract', () => {
  assert.deepEqual(
    Object.fromEntries(
      ['en', 'ja', 'zh-CN', 'zh-TW']
        .map((locale) => [locale, getCanvasText(locale).relationHelp_derived_from]),
    ),
    {
      en: 'The source was produced from the target.',
      ja: '接続元の項目は接続先の項目から派生しました。',
      'zh-CN': '源项目由目标项目派生而来。',
      'zh-TW': '來源項目由目標項目派生而來。',
    },
  );
});

test('canvas stack layers keep content nodes above group frames', () => {
  assert.ok(canvasNodeStackLayer({ type: 'message' }) > canvasNodeStackLayer({ type: 'group' }));
  assert.ok(canvasNodeStackLayer({ type: 'approval' }) > canvasNodeStackLayer({ type: 'note' }));
  assert.ok(canvasNodeStackLayer({ type: 'note' }) > canvasNodeStackLayer({ type: 'group' }));
  assert.ok(canvasNodeStackLayer({ type: 'artefact' }) > canvasNodeStackLayer({ type: 'group' }));
});

test('Canvas text is complete for all ten canonical product locales', () => {
  assert.deepEqual(CANVAS_LOCALES, [
    'ar', 'de', 'en-AU', 'en', 'fr', 'ja', 'ko', 'ru', 'zh-CN', 'zh-TW',
  ]);
  const englishKeys = Object.keys(getCanvasText('en'));
  for (const locale of CANVAS_LOCALES) {
    const localized = getCanvasText(locale);
    assert.deepEqual(Object.keys(localized), englishKeys);
    assert.ok(Object.values(localized).every((value) => typeof value === 'string' && value.length > 0));
  }
  assert.equal(getCanvasText('ja').addApproval, '承認ゲートを追加');
  assert.equal(getCanvasText('zh-CN').approvalStatus_approved, '已批准');
  for (const locale of ['ar', 'de', 'fr', 'ja', 'ko', 'ru', 'zh-CN', 'zh-TW']) {
    const localized = getCanvasText(locale);
    assert.notEqual(localized.canvasTools, getCanvasText('en').canvasTools);
    assert.notEqual(localized.panelClose, getCanvasText('en').panelClose);
    assert.notEqual(localized.selectionSummary, getCanvasText('en').selectionSummary);
  }
});

test('Bluebox actions are maintained in English, Japanese, Simplified and Traditional Chinese', () => {
  assert.deepEqual(
    Object.fromEntries(
      ['en', 'ja', 'zh-CN', 'zh-TW'].map((locale) => [
        locale,
        [
          getCanvasText(locale).blueboxTurnInto,
          getCanvasText(locale).blueboxSaveVersion,
          getCanvasText(locale).blueboxCopyReference,
          getCanvasText(locale).blueboxExportEditable,
          getCanvasText(locale).blueboxImportFile,
        ],
      ]),
    ),
    {
      en: ['Turn into Bluebox', 'Save new version', 'Copy reference', 'Export Canvas as Bluebox', 'Import Bluebox…'],
      ja: ['Bluebox にする', '新しいバージョンを保存', '参照をコピー', 'Canvas を Bluebox として書き出す', 'Bluebox を取り込む…'],
      'zh-CN': ['转为 Bluebox', '保存新版本', '复制引用', '将 Canvas 导出为 Bluebox', '导入 Bluebox…'],
      'zh-TW': ['轉為 Bluebox', '儲存新版本', '複製引用', '將 Canvas 匯出為 Bluebox', '匯入 Bluebox…'],
    },
  );
  for (const locale of ['ar', 'de', 'fr', 'ko', 'ru']) {
    assert.equal(getCanvasText(locale).blueboxTurnInto, 'Turn into Bluebox');
  }
});


