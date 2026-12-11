import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMMAND_PANEL_LOCALES, getCommandPanelText } from './commandPanelText.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

test('every Workbench locale carries the same command-panel keys', () => {
  assert.deepEqual([...COMMAND_PANEL_LOCALES], ['en', 'ja', 'zh-CN', 'zh-TW']);
  const reference = Object.keys(getCommandPanelText('en')).sort();
  for (const locale of COMMAND_PANEL_LOCALES) {
    const keys = Object.keys(getCommandPanelText(locale)).sort();
    assert.deepEqual(keys, reference, `${locale} must define exactly the English key set`);
    for (const key of keys) {
      const value = getCommandPanelText(locale)[key];
      assert.equal(typeof value, 'string');
      assert.ok(value.trim().length > 0, `${locale}.${key} must not be blank`);
    }
  }
  assert.equal(getCommandPanelText('fr'), getCommandPanelText('en'),
    'an unsupported language falls back to English instead of blank text');
});

test('localised copy keeps its placeholders so interpolation cannot print braces', () => {
  const placeholders = (value) => [...String(value).matchAll(/\{([a-z_]+)\}/gu)].map((m) => m[1]).sort();
  for (const locale of COMMAND_PANEL_LOCALES) {
    const text = getCommandPanelText(locale);
    assert.deepEqual(placeholders(text.commandPanelDangerBody), ['command', 'scope'], locale);
    assert.deepEqual(placeholders(text.commandPanelInputTitle), ['command'], locale);
  }
});

test('the panel text file is valid UTF-8 with no replacement or mojibake runs', () => {
  const raw = fs.readFileSync(path.join(HERE, 'commandPanelText.js'), 'utf8');
  assert.equal(raw.includes('\uFFFD'), false, 'no replacement characters');
  assert.equal(/[\u00c3\u00e2][\u0080-\u00bf]/u.test(raw), false, 'no double-encoded sequences');
  assert.ok(getCommandPanelText('zh-CN').commandPanelTitle.includes('命令'));
  assert.ok(getCommandPanelText('zh-TW').commandPanelTitle.includes('指令'));
});
