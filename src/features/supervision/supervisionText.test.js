import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SUPERVISION_LANGUAGES,
  countsLine,
  getSupervisionText,
  switchLabel,
} from './supervisionText.js';

const SWITCHES = ['administration', 'control', 'supervision'];
const COUNT_KEYS = ['countSwitches', 'countManaged'];

// The regulation page renders the backend switch names directly; before this
// the Simplified Chinese page printed `administration`/`control`/`supervision`
// verbatim, so every shipped language must name all three.
test('every shipped language names the fleet switches', () => {
  for (const language of SUPERVISION_LANGUAGES) {
    const text = getSupervisionText(language);
    assert.ok(text.switchLabels, `${language} has no switchLabels`);
    for (const name of SWITCHES) {
      const label = text.switchLabels[name];
      assert.equal(typeof label, 'string', `${language}/${name} missing`);
      assert.ok(label.trim().length > 0, `${language}/${name} empty`);
      assert.notEqual(label, name, `${language}/${name} still the raw key`);
    }
    for (const key of COUNT_KEYS) {
      assert.equal(typeof text[key], 'string', `${language} missing ${key}`);
      assert.ok(text[key].trim().length > 0, `${language} ${key} empty`);
    }
  }
});

test('the Chinese labels say exactly what the page shows', () => {
  const zh = getSupervisionText('zh-CN');
  assert.equal(zh.switchLabels.administration, '管理权限');
  assert.equal(zh.switchLabels.control, '远程控制');
  assert.equal(zh.switchLabels.supervision, '集中监管');
});

test('an unknown switch name falls back to the raw key instead of vanishing', () => {
  const text = getSupervisionText('zh-CN');
  assert.equal(switchLabel(text, 'administration'), '管理权限');
  assert.equal(switchLabel(text, 'quarantine'), 'quarantine');
  assert.equal(switchLabel({}, 'quarantine'), 'quarantine');
  assert.equal(switchLabel(undefined, 'administration'), 'administration');
});

test('the header counts carry their labels', () => {
  const text = getSupervisionText('zh-CN');
  assert.equal(
    countsLine(text, { switchesOn: 0, managed: 0, peers: 0 }, 3),
    '开关 0/3 · 受管 0 · 对端 0',
  );
  assert.equal(
    countsLine(text, { switchesOn: 2, managed: 1, peers: 5 }, 3),
    '开关 2/3 · 受管 1 · 对端 5',
  );
  assert.equal(
    countsLine(getSupervisionText('en'), { switchesOn: 3, managed: 2, peers: 1 }, 3),
    'Switches 3/3 · Managed 2 · Peer 1',
  );
  // HASHI's status payload reports no peer rows: the dispatch group is omitted, not 0.
  assert.equal(
    countsLine(text, { switchesOn: 3, managed: 1, peers: null }, 3),
    '开关 3/3 · 受管 1',
  );
  assert.equal(countsLine(text, { switchesOn: 0, managed: 0 }, 3), '开关 0/3 · 受管 0');
});

test('missing counts never render NaN', () => {
  const text = getSupervisionText('en');
  // A missing peer count means "never reported", not "zero peers": the group is
  // omitted so the header cannot claim a fleet number the backend never sent.
  assert.equal(countsLine(text, {}, 0), 'Switches 0/0 · Managed 0');
});

// The alert entry lists policy kinds only, so its empty state has to say that
// ordinary task activity is not part of it, in every shipped language.
test('the empty alert wording says ordinary activity is never listed', () => {
  const saysActivity = { en: 'task activity', ja: 'タスク活動', 'zh-CN': '任务活动', 'zh-TW': '任務活動' };
  for (const language of SUPERVISION_LANGUAGES) {
    const text = getSupervisionText(language);
    assert.ok(text.reportViolationsEmpty.includes(saysActivity[language]), language + ': ' + text.reportViolationsEmpty);
    // The source is reported as missing, in this language, and never as a
    // placeholder list of kinds the backend cannot actually window.
    assert.ok(text.reportPolicySourceUnavailable.length > 8, language + ': the source is named');
    assert.equal(text.reportPolicySourceUnavailable.includes('{kinds}'), false, language + ': no kind placeholder');
    assert.ok(text.reportViolationsUnavailable.includes('{') === false, language + ': no placeholder left');
    assert.ok(text.reportCoverageUnreported.length > 8, language + ': the unreported coverage wording');
  }
});
