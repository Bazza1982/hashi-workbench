import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { WORKBENCH_UI_TEXT } from './workbenchText.js';
import { getBlackboardText, BLACKBOARD_LANGUAGES } from '../blackboard/blackboardText.js';
import { getSupervisionText, SUPERVISION_LANGUAGES } from '../supervision/supervisionText.js';
import { remoteDesktopText } from '../remote-desktop/remoteDesktopText.js';

// Card 951cf0dc: the mobile Settings page gains Blackboard and Supervision
// entries. The clicks themselves are exercised against a real Chromium build in
// tests/mobile_settings_entries.test.mjs; this file keeps the copy and the
// wiring honest without a DOM.
const headerPath = fileURLToPath(new URL('./WorkbenchHeader.jsx', import.meta.url));
const appPath = fileURLToPath(new URL('../../App.jsx', import.meta.url));

test('every shipped language carries a short subtitle for both new cards', () => {
  for (const language of ['en', 'ja', 'zh-CN', 'zh-TW']) {
    assert.ok(BLACKBOARD_LANGUAGES.includes(language), `blackboard ships ${language}`);
    assert.ok(SUPERVISION_LANGUAGES.includes(language), `supervision ships ${language}`);
    for (const text of [getBlackboardText(language), getSupervisionText(language)]) {
      assert.equal(typeof text.navigationHint, 'string');
      assert.ok(text.navigationHint.trim().length > 0);
      assert.ok(text.navigationHint.length <= 40, `subtitle stays short: ${text.navigationHint}`);
    }
  }
});

test('the mobile settings page renders both entries with their layout targets', async () => {
  const source = await fs.readFile(headerPath, 'utf8');
  const entries = source.split('\n')
    .find(line => line.includes('{mobile ? <>') && line.includes('{fileShareEntry}') && line.includes(': null}'));
  assert.ok(entries, 'the mobile-only fragment exists');
  for (const key of ['fileShareEntry', 'remoteDesktopEntry', 'blackboardEntry', 'supervisionEntry']) {
    assert.ok(entries.includes(`{${key}}`), `the mobile page renders ${key}`);
  }
  assert.match(source, /data-testid="blackboard-navigation"[\s\S]{0,220}onLayoutChange\('blackboard'\)/);
  assert.match(source, /data-testid="supervision-navigation"[\s\S]{0,220}onLayoutChange\('supervision'\)/);
  assert.match(source, /aria-label=\{ui\.layoutBlackboard\}/);
  assert.match(source, /aria-label=\{ui\.layoutSupervision\}/);
  assert.match(source, /mobile-agent-management-link/, 'the cards reuse the settings-card class');
});

test('the shell already routes both layouts to their real modes', async () => {
  const source = await fs.readFile(appPath, 'utf8');
  // The App wraps each mode in its boundary and Suspense fallback, so allow
  // the surrounding block rather than demanding adjacency.
  assert.match(source, /renderedView === 'blackboard'[\s\S]{0,800}<BlackboardMode/);
  assert.match(source, /renderedView === 'supervision'[\s\S]{0,800}<SupervisionMode/);
  const ui = WORKBENCH_UI_TEXT['zh-CN'];
  assert.equal(ui.layoutBlackboard, '黑板');
  assert.equal(ui.layoutSupervision, '监管');
});

// Card 83afa12b: the Remote Desktop card was the only settings card without a
// subtitle, and the Chinese blackboard subtitle still called the agent an Agent.
test('the remote desktop card carries a subtitle and the Chinese copy says 智能體', () => {
  for (const language of ['en', 'ja', 'zh-CN', 'zh-TW']) {
    const hint = remoteDesktopText(language).hint;
    assert.equal(typeof hint, 'string', `remote desktop ships a hint for ${language}`);
    assert.ok(hint.trim().length > 0, `hint is not blank for ${language}`);
    assert.ok(hint.length <= 60, `hint stays short: ${hint}`);
  }
  assert.ok(!/Agent/.test(getBlackboardText('zh-CN').navigationHint), 'zh-CN subtitle uses 智能体, not Agent');
  assert.ok(!/Agent/.test(getBlackboardText('zh-TW').navigationHint), 'zh-TW subtitle uses 智慧體, not Agent');
  assert.match(getBlackboardText('zh-CN').navigationHint, /智能体/);
  assert.match(getBlackboardText('zh-TW').navigationHint, /智慧體/);
});
