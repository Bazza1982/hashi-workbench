import test from 'node:test';
import assert from 'node:assert/strict';
import { WORKBENCH_UI_TEXT } from './workbenchText.js';

// Two different concepts used to read the same in English:
//   hashiConnectionLabel — which HASHI instance this Workbench is connected to
//   backend              — which inference backend an agent runs on
// They must never collapse into one word again, in any shipped language.
test('the connection selector reads as "instance", never as "backend"', () => {
  assert.equal(WORKBENCH_UI_TEXT.en.hashiConnectionLabel, 'Instance');
  assert.equal(WORKBENCH_UI_TEXT.en.hashiConnectionTitle, 'Select an instance');
  assert.equal(WORKBENCH_UI_TEXT.ja.hashiConnectionLabel, 'インスタンス');
  assert.equal(WORKBENCH_UI_TEXT.ja.hashiConnectionTitle, 'インスタンスを選択');
  assert.equal(WORKBENCH_UI_TEXT['zh-CN'].hashiConnectionLabel, '实例');
  assert.equal(WORKBENCH_UI_TEXT['zh-CN'].hashiConnectionTitle, '选择实例');
  assert.equal(WORKBENCH_UI_TEXT['zh-TW'].hashiConnectionLabel, '實例');
  assert.equal(WORKBENCH_UI_TEXT['zh-TW'].hashiConnectionTitle, '選擇實例');
});

test('every shipped locale keeps instance and backend wording apart', () => {
  for (const [locale, table] of Object.entries(WORKBENCH_UI_TEXT)) {
    assert.ok(table.hashiConnectionLabel, `${locale} is missing hashiConnectionLabel`);
    assert.ok(table.hashiConnectionTitle, `${locale} is missing hashiConnectionTitle`);
    assert.ok(table.backend, `${locale} is missing backend`);
    assert.notEqual(
      table.hashiConnectionLabel,
      table.backend,
      `${locale} labels the instance and the inference backend with the same word`,
    );
    assert.doesNotMatch(
      table.hashiConnectionLabel,
      /back\s*end|后台|後台|バックエンド/iu,
      `${locale} still calls the instance a backend`,
    );
    assert.doesNotMatch(
      table.hashiConnectionTitle,
      /back\s*end|后台|後台|バックエンド/iu,
      `${locale} still asks the user to pick a backend for the instance selector`,
    );
  }
});
