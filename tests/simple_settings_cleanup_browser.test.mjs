// Real-Chromium check of what the Simple Mode settings PIT cleanup actually
// left behind, in every theme and at phone width: the categories still offered,
// no wording from a deleted shell, no empty section frame, no control claiming
// to be unavailable on a fully capable host, and no horizontal overflow. The
// Chinese pass then walks the entries the cleanup kept, because a summary that
// still promises a deleted form is the same defect as the form itself.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createSimpleSettingsFixture } from './helpers/simpleSettingsFixture.mjs';
import { simpleSettingsText } from '../src/features/simple-mode/simpleSettingsText.js';

const THEMES = ['bright', 'dark', 'cli'];
const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
];
// Pages whose bodies come from a HASHI instance. Their sections legitimately
// wait on data, so the check only looks for leaked copy and overflow there.
const DATA_PAGES = ['autonomy-risk', 'privacy'];
const STATIC_PAGES = [
  'assistant-configuration', 'captions', 'personalisation', 'browser', 'help', 'debug',
];
const ALL_PAGES = [...STATIC_PAGES, ...DATA_PAGES];

// Every summary, intro and eyebrow the cleanup kept is a promise about the page
// behind it. These phrases belong to the deleted shells (voice presets, remote
// channels, location/profile forms, model download cards, "advanced model
// options live in Debug"), so a summary or lede that still contains one is
// advertising a control that is not on the page any more.
const STALE_GUIDANCE = {
  en: [
    'Your details', 'HERV3 models and routing', 'local AI delivery', 'health checks',
    'HERV3 setup', 'Advanced model options remain in Debug',
  ],
  ja: [
    'あなたの情報', 'モデルとルーティング', 'ローカル AI 配信', 'ヘルスチェック',
    'HERV3 の構成', 'Debug にあります',
  ],
  'zh-CN': [
    '您的资料', 'HERV3 模型与路由', '本地 AI 模型交付', '健康检查',
    'HERV3 配置', '保留在调试中',
  ],
  'zh-TW': [
    '您的資料', 'HERV3 模型與路由', '本機 AI 模型交付', '健康檢查',
    'HERV3 設定、', '保留在偵錯中',
  ],
};
const GUIDE_KEYS = [
  'settings_personal_combined_note', 'debug_herv3_eyebrow', 'debug_menu_note_herv3',
  'debug_intro_herv3', 'settings_help_herv3_note', 'help_herv3_intro',
];
// A provider setting value is not a product name: "reasoning level none" must not
// sit untranslated inside a Chinese or Japanese sentence. English keeps the token.
const REASONING_WORD = { en: 'reasoning', ja: '推論', 'zh-CN': '推理', 'zh-TW': '推理' };
// The page that does hold the model entry: the assistant page the cleanup kept.
const MODEL_ENTRY = {
  en: 'Assistant configuration', ja: 'アシスタント設定', 'zh-CN': '助手配置', 'zh-TW': '助理設定',
};

for (const [locale, stale] of Object.entries(STALE_GUIDANCE)) {
  test(locale + ': no kept entry promises a control the cleaned-up pages lost', () => {
    const copy = simpleSettingsText(locale);
    const text = GUIDE_KEYS.map(key => copy.t(key)).join(' | ');
    for (const phrase of stale) {
      assert.equal(text.includes(phrase), false, locale + ' still advertises: ' + phrase);
    }
    assert.ok(
      copy.t('help_herv3_intro').includes(MODEL_ENTRY[locale]),
      locale + ' sends the model entry to the assistant page that has it',
    );
    if (locale !== 'en') {
      assert.equal(copy.t('help_herv3_intro').includes('reasoning level'), false,
        locale + ' states the reasoning default in its own language');
    }
    assert.ok(copy.t('help_herv3_intro').includes(REASONING_WORD[locale]),
      locale + ' still says what the reasoning default is');
    // DebugPage's runtime section reads `native` and shows only whether the
    // desktop host is available (SimpleSettings.jsx:830-834). The HASHI
    // connection lives on Help & device status, so neither line may claim it.
    assert.equal(copy.t('debug_intro_herv3').includes('HASHI'), false,
      locale + ' does not send the debug page after a connection it never shows');
    assert.equal(copy.t('debug_runtime_intro').includes('HASHI'), false,
      locale + ' describes the host the runtime section shows, not a HASHI snapshot');
  });
}

let browser;
let fixture;
before(async () => {
  fixture = await createSimpleSettingsFixture();
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  await fixture?.close();
});

const READ = () => {
  const panel = document.querySelector('.simple-settings-panel');
  const body = document.querySelector('.simple-settings-body');
  return {
    text: body?.textContent?.replace(/\s+/gu, ' ') || '',
    themeClass: Boolean(document.querySelector('.simple-theme-' + window.fixture.theme)),
    categories: [...document.querySelectorAll('.simple-settings-link-heading strong')]
      .map(node => node.textContent.trim()),
    unavailableCategories: document.querySelectorAll('.simple-settings-link-unavailable').length,
    sections: [...document.querySelectorAll('.simple-settings-section')].map(section => ({
      heading: section.querySelector('h3')?.textContent?.trim() || '',
      controls: section.querySelectorAll('button, input, select, textarea, dl, .simple-inline-status').length,
    })),
    unavailableBadges: document.querySelectorAll('.simple-unavailable-badge').length,
    docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    panelOverflow: panel ? panel.scrollWidth - panel.clientWidth : 0,
    bodyOverflow: body ? body.scrollWidth - body.clientWidth : 0,
    // A panel or control wider than the window does not always grow the
    // document, so the rects are measured directly.
    viewportWidth: document.documentElement.clientWidth,
    panelWidth: panel ? Math.round(panel.getBoundingClientRect().width) : 0,
    panelRight: panel ? Math.round(panel.getBoundingClientRect().right) : 0,
    controlsOutsidePanel: (() => {
      if (!panel) return 0;
      const panelRect = panel.getBoundingClientRect();
      return [...document.querySelectorAll('.simple-settings-body button, .simple-settings-body input, .simple-settings-body select, .simple-settings-body textarea')]
        .filter(node => {
          const rect = node.getBoundingClientRect();
          return rect.width > 0 && (rect.right > panelRect.right + 1 || rect.left < panelRect.left - 1);
        }).length;
    })(),
  };
};

// What the person sees after opening one entry: the header the home grid and the
// page share, plus the body the page actually renders.
const READ_PAGE = () => {
  const body = document.querySelector('.simple-settings-body');
  const title = document.querySelector('.simple-settings-title h2')?.textContent?.trim() || '';
  const summary = document.querySelector('.simple-settings-title p')?.textContent?.trim() || '';
  const text = body?.textContent?.replace(/\s+/gu, ' ') || '';
  return {
    title,
    summary,
    text,
    // The entry summary and the page lede are read by the same person in one
    // glance, so the promises are checked across both.
    whole: (title + ' | ' + summary + ' | ' + text).replace(/\s+/gu, ' '),
    headings: [...document.querySelectorAll('.simple-settings-section h3')]
      .map(node => node.textContent.trim()),
  };
};

async function openCategory(page, title) {
  await page.evaluate(wanted => {
    const link = [...document.querySelectorAll('.simple-settings-link')]
      .find(node => node.querySelector('.simple-settings-link-heading strong')?.textContent.trim() === wanted);
    if (!link) throw new Error('no settings entry titled ' + wanted);
    link.click();
  }, title);
  await page.waitForFunction(
    wanted => document.querySelector('.simple-settings-title h2')?.textContent?.trim() === wanted,
    title,
  );
  return page.evaluate(READ_PAGE);
}

async function backToHome(page) {
  await page.click('.simple-settings-back');
  await page.waitForFunction(() => document.querySelectorAll('.simple-settings-link').length > 0);
}

async function open({ theme, viewport, page, lang = 'en' }) {
  const context = await browser.newContext({ viewport });
  const page_ = await context.newPage();
  const errors = [];
  page_.on('pageerror', error => errors.push(String(error)));
  await page_.goto(fixture.base + '/?theme=' + theme + '&lang=' + encodeURIComponent(lang)
    + '&page=' + encodeURIComponent(page));
  await page_.waitForFunction(() => window.fixture?.ready === true);
  await page_.waitForSelector('.simple-settings-panel');
  const read = await page_.evaluate(READ);
  const expected = await page_.evaluate(() => ({
    categories: window.fixture.expectedCategories,
    removed: window.fixture.removed,
  }));
  return { context, errors, read, expected };
}

for (const theme of THEMES) {
  test(theme + ': the settings home offers only categories that do something', async () => {
    const { context, errors, read, expected } = await open({ theme, viewport: VIEWPORTS[0], page: 'home' });
    try {
      assert.deepEqual(errors, [], 'the panel renders without page errors');
      assert.equal(read.themeClass, true, 'the theme class is applied');
      assert.deepEqual(read.categories, expected.categories, 'every remaining category is listed, once');
      assert.equal(read.unavailableCategories, 0, 'no category is advertised as unavailable');
    } finally {
      await context.close();
    }
  });

  for (const viewport of VIEWPORTS) {
    for (const page of ALL_PAGES) {
      test(theme + ' / ' + viewport.name + ' / ' + page + ': no leaked copy, no overflow, no empty frame', async () => {
        const { context, errors, read, expected } = await open({ theme, viewport, page });
        try {
          assert.deepEqual(errors, [], 'the page renders without page errors');
          for (const removed of expected.removed) {
            assert.equal(read.text.includes(removed), false, 'deleted section copy is gone: ' + removed);
          }
          assert.ok(read.docOverflow <= 1, 'the settings panel does not widen the page');
          assert.ok(read.panelOverflow <= 1, 'the panel does not scroll sideways');
          assert.ok(read.bodyOverflow <= 1, 'the settings body does not scroll sideways');
          assert.ok(read.panelWidth <= read.viewportWidth, 'the panel fits the window at ' + read.panelWidth + 'px');
          assert.ok(read.panelRight <= read.viewportWidth + 1, 'the panel does not run off the right edge');
          assert.equal(read.controlsOutsidePanel, 0, 'no control escapes the panel');
          if (!DATA_PAGES.includes(page)) {
            assert.ok(read.sections.length > 0, 'the page still has sections');
            for (const section of read.sections) {
              assert.ok(section.controls > 0, 'no empty section frame: ' + section.heading);
            }
            assert.equal(read.unavailableBadges, 0, 'a capable host leaves nothing marked unavailable');
          }
        } finally {
          await context.close();
        }
      });
    }
  }

  // The language the report was written in: walk in from the Chinese home page
  // instead of opening a page directly, so the entry text a person reads is
  // what gets checked against the page behind it.
  test(theme + ' / zh-CN: every kept entry leads to a page that keeps its promise', async () => {
    const context = await browser.newContext({ viewport: VIEWPORTS[0] });
    const page_ = await context.newPage();
    const errors = [];
    page_.on('pageerror', error => errors.push(String(error)));
    try {
      await page_.goto(fixture.base + '/?theme=' + theme + '&lang=zh-CN&page=home');
      await page_.waitForFunction(() => window.fixture?.ready === true);
      const guidance = await page_.evaluate(() => window.fixture.guidance);

      const personal = await openCategory(page_, guidance.personalTitle);
      assert.equal(personal.summary, guidance.personalSummary,
        'the personalization entry states only what the page holds');
      assert.equal(personal.whole.includes('您的资料'), false, 'no profile form is promised any more');
      assert.deepEqual(personal.headings.length, 2, 'the personalization page holds theme and language only');
      await backToHome(page_);

      const debug = await openCategory(page_, guidance.debugTitle);
      assert.equal(debug.summary, guidance.debugSummary, 'the debug entry lists what the page offers');
      assert.equal(debug.text.includes(guidance.debugIntro), true, 'the debug lede is the one stored for this surface');
      for (const phrase of ['健康检查', '本地 AI 模型交付', 'HERV3 模型与路由']) {
        assert.equal(debug.whole.includes(phrase), false, 'the debug page no longer offers: ' + phrase);
      }
      await backToHome(page_);

      const help = await openCategory(page_, guidance.helpTitle);
      assert.equal(help.summary, guidance.helpSummary, 'the help entry states what the page holds');
      assert.equal(help.text.includes(guidance.helpIntro), true, 'the help lede is the one stored for this surface');
      assert.equal(help.whole.includes('保留在调试中'), false,
        'the help lede no longer sends advanced model options to Debug');
      assert.equal(help.text.includes(guidance.assistantTitle), true,
        'the help lede names the page that does hold the model entry');
      assert.equal(help.text.includes('reasoning level'), false,
        'the help lede states the reasoning default in Chinese');
      assert.equal(help.text.includes('推理'), true,
        'the help lede still says what the reasoning default is');
      assert.equal(debug.whole.includes('HASHI 连接'), false,
        'the debug lede describes the desktop host, not a HASHI connection');

      assert.deepEqual(errors, [], 'walking the entries raises no page errors');
    } finally {
      await context.close();
    }
  });
}
