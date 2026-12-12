import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WORKBENCH_UI_TEXT } from './workbenchText.js';

const HEADER_SOURCE = readFileSync(new URL('./WorkbenchHeader.jsx', import.meta.url), 'utf8');
const HEADER_CSS = readFileSync(
  new URL('../../design-system/patterns/workbench-header.css', import.meta.url),
  'utf8',
);
const RETIRED_TAGLINE = '「橋」は「知」を繋ぎ';

// The wordmark used to spend a second line on a Japanese tagline that never
// followed the language setting, next to a 「ハシ 橋」 kanji pair that crowded
// the logo on a phone. Both are gone; the product name follows the language.
test('the wordmark names the product in the reader\u2019s language', () => {
  assert.equal(WORKBENCH_UI_TEXT.en.workbenchEdition, 'Workbench');
  assert.equal(WORKBENCH_UI_TEXT['en-AU'].workbenchEdition, 'Workbench');
  assert.equal(WORKBENCH_UI_TEXT.ja.workbenchEdition, 'ワークベンチ');
  assert.equal(WORKBENCH_UI_TEXT['zh-CN'].workbenchEdition, '工作台');
  assert.equal(WORKBENCH_UI_TEXT['zh-TW'].workbenchEdition, '工作台');
  assert.equal(WORKBENCH_UI_TEXT.ko.workbenchEdition, '워크벤치');
  assert.equal(WORKBENCH_UI_TEXT.ar.workbenchEdition, 'مساحة العمل');
});

// German, French and Russian keep the English product word on purpose: a
// literal translation there reads like a piece of furniture, not software.
test('locales that borrow the English product word say so deliberately', () => {
  for (const locale of ['de', 'fr', 'ru']) {
    assert.equal(WORKBENCH_UI_TEXT[locale].workbenchEdition, 'Workbench', locale);
  }
});

test('every shipped locale has a wordmark and none of them is a stale constant', () => {
  for (const [locale, table] of Object.entries(WORKBENCH_UI_TEXT)) {
    assert.ok(table.workbenchEdition, `${locale} is missing workbenchEdition`);
    assert.doesNotMatch(table.workbenchEdition, /ハシ|橋|「/, `${locale} still carries the retired mark`);
    assert.notEqual(table.workbenchEdition, table.brandName, `${locale} duplicates the full brand name`);
  }
});

// Guard the removal itself: the markup, the styles and the copy must not keep
// the retired pieces around for someone to wire back in by accident.
test('the header no longer renders the kanji pair or the fixed Japanese tagline', () => {
  assert.doesNotMatch(HEADER_SOURCE, /logo-kanji/, 'the kanji span is gone from the header');
  assert.doesNotMatch(HEADER_SOURCE, /tagline-jp/, 'the tagline block is gone from the header');
  assert.ok(!HEADER_SOURCE.includes(RETIRED_TAGLINE), 'the fixed Japanese tagline is still in the header');
  assert.doesNotMatch(HEADER_CSS, /\.logo-kanji/, 'the kanji rule is gone from the header styles');
  assert.doesNotMatch(HEADER_CSS, /\.tagline-jp/, 'the tagline rules are gone from the header styles');
  assert.doesNotMatch(HEADER_CSS, /\.highlight/, 'the tagline highlight rule is gone');
});

test('the header still pairs HASHI with the localized edition and keeps its status dot', () => {
  assert.match(HEADER_SOURCE, /<span className="logo-text">HASHI<\/span>/);
  assert.match(HEADER_SOURCE, /className="edition-mark"[^>]*>\{ui\.workbenchEdition\}</);
  assert.match(HEADER_SOURCE, /className="brand-bridge-status"/);
});
