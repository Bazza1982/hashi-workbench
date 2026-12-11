// The System Settings panel as a Chinese interface actually shows it: one copy
// language, one type scale, one button specification, one section rhythm, and a
// readable label in every button state - including the disabled one the report
// named ("save and verify" as grey text on grey).
//
// Measured in a real Chromium against the real panel and the real
// design-system CSS; only the network is answered locally. The stylesheets the
// fixture loads are the product entry's own list (see
// tests/fixtures/productThemeStyles.js), so the cascade here is the app's.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createSettingsBrowserFixture, mountTheme } from './helpers/themeSurfaceFixtures.mjs';

const VIEWPORT = { width: 1440, height: 900 };
const THEMES = ['dark', 'bright', 'nintendo'];
const THRESHOLD = 4.5;

let browser;
let fixture;

before(async () => {
  browser = await chromium.launch(
    process.env.WB_BROWSER_EXECUTABLE ? { executablePath: process.env.WB_BROWSER_EXECUTABLE } : {},
  );
  fixture = await createSettingsBrowserFixture();
});

after(async () => {
  await browser?.close();
  await fixture?.close();
});

async function open(theme = 'dark', lang = 'zh-CN') {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${fixture.base}/?mode=loopback&lang=${lang}`);
  await page.waitForFunction(() => window.fixture?.ready === true);
  await page.locator('.system-settings-panel').waitFor({ state: 'visible' });
  // The HERV3 form carries the panel's "save" button, so open it the way a
  // person does and measure the form's buttons too.
  await page.getByRole('button', { name: '新增服务商', exact: true }).click();
  await page.locator('.system-settings-her-form').waitFor({ state: 'visible' });
  await mountTheme(page, theme);
  return { context, page, errors };
}

const PANEL_TEXT = () => document.querySelector('.system-settings-panel')?.innerText || '';

// Two or more Latin words in a row is an English sentence. Brand names keep
// their own spelling inside a Chinese sentence ("HASHI Remote", "HASHI
// secrets", "Workbench"), so those noun phrases are allowed as names.
const PRODUCT_NOUNS = [/^HASHI Remote$/u, /^HASHI secrets$/u];
function englishRuns(text) {
  return [...text.matchAll(/[A-Za-z][A-Za-z'’.-]*(?:[ \t]+[A-Za-z][A-Za-z'’.-]*)+/gu)]
    .map((match) => match[0].trim())
    .filter((run) => !PRODUCT_NOUNS.some((noun) => noun.test(run)));
}

const TYPOGRAPHY = () => {
  const tuples = (selector) => [...new Set([...document.querySelectorAll(selector)]
    .filter((element) => element.getClientRects().length)
    .map((element) => {
      const style = getComputedStyle(element);
      return [style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight].join(' | ');
    }))];
  return {
    headings: tuples('.system-settings-panel .system-settings-mode-title, '
      + '.system-settings-panel .system-settings-desktop-copy > strong'),
    hints: tuples('.system-settings-panel .system-settings-mode-hint, '
      + '.system-settings-panel .system-settings-desktop-copy > small'),
    paragraphs: tuples('.system-settings-panel .system-settings-fullscreen-copy'),
  };
};

const RHYTHM = () => [...new Set([
  ...document.querySelectorAll('.system-settings-panel .system-settings-shared-token, '
    + '.system-settings-panel .system-settings-her-providers, '
    + '.system-settings-panel .system-settings-desktop-field, '
    + '.system-settings-panel .system-settings-mode, '
    + '.system-settings-panel .system-settings-auto-update'),
].filter((element) => element.getClientRects().length).map((element) => {
  const style = getComputedStyle(element);
  return [style.borderTopWidth, style.borderTopStyle, style.paddingTop].join(' | ');
}))];

const GROUP_SOURCE = () => {
  const block = document.querySelector('.system-settings-panel .system-settings-mode');
  return {
    title: (block?.querySelector('.system-settings-mode-title')?.textContent || '').trim(),
    hint: (block?.querySelector('.system-settings-mode-hint')?.textContent || '').trim(),
    options: [...(block?.querySelectorAll('option') || [])].map((option) => option.textContent.trim()),
  };
};

const AUTO_WINDOW = () => ({
  panelText: document.querySelector('.system-settings-panel')?.innerText || '',
  fields: ['system-settings-auto-start', 'system-settings-auto-end'].map((id) => {
    const element = document.getElementById(id);
    return element ? { id, type: element.type, value: element.value } : null;
  }),
});

// Every button's own geometry, and its label against the colour actually painted
// behind it - disabled buttons included, because "readable in every state" is
// exactly what the panel is being measured on.
const BUTTONS = (threshold) => {
  const parse = (value) => {
    const text = String(value).trim();
    const fn = text.match(/^rgba?\(([^)]+)\)$/iu);
    if (fn) {
      const parts = fn[1].replace(/\//gu, ' ').split(/[,\s]+/u).filter(Boolean);
      if (parts.length < 3) return null;
      const channel = (token) => (/^[\d.]+%$/u.test(token) ? Number(token.slice(0, -1)) * 2.55 : Number(token));
      const alpha = parts.length > 3 ? Number(parts[3]) : 1;
      const [r, g, b] = [channel(parts[0]), channel(parts[1]), channel(parts[2])];
      return [r, g, b, alpha].every(Number.isFinite) ? { r, g, b, a: alpha } : null;
    }
    const mixed = text.match(/^color\(\s*srgb\s+([^)]+)\)$/iu);
    if (mixed) {
      const parts = mixed[1].replace(/\//gu, ' ').split(/\s+/u).filter(Boolean);
      if (parts.length < 3) return null;
      const channel = (token) => (/^[\d.]+%$/u.test(token) ? Number(token.slice(0, -1)) / 100 : Number(token)) * 255;
      const alpha = parts.length > 3 ? Number(parts[3]) : 1;
      const [r, g, b] = [channel(parts[0]), channel(parts[1]), channel(parts[2])];
      return [r, g, b, alpha].every(Number.isFinite) ? { r, g, b, a: alpha } : null;
    }
    return null;
  };
  const channel = (value) => {
    const srgb = value / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const luminance = ({ r, g, b }) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  const ratio = (first, second) => {
    const one = luminance(first);
    const two = luminance(second);
    return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
  };
  const blend = (top, bottom) => {
    const alpha = top.a + bottom.a * (1 - top.a);
    const mix = (key) => (top[key] * top.a + bottom[key] * bottom.a * (1 - top.a)) / alpha;
    return { r: mix('r'), g: mix('g'), b: mix('b'), a: alpha };
  };
  const paintedBackground = (element) => {
    const layers = [];
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      const colour = parse(getComputedStyle(node).backgroundColor);
      if (!colour || colour.a === 0) continue;
      layers.push(colour);
      if (colour.a >= 0.999) break;
    }
    let base = layers.pop() || parse(getComputedStyle(document.body).backgroundColor)
      || { r: 255, g: 255, b: 255, a: 1 };
    if (base.a < 0.999) base = blend(base, { r: 255, g: 255, b: 255, a: 1 });
    while (layers.length) base = blend(layers.pop(), base);
    return base;
  };
  const paint = (colour) => `rgb(${Math.round(colour.r)}, ${Math.round(colour.g)}, ${Math.round(colour.b)})`;

  const geometry = new Map();
  const unreadable = [];
  let disabled = 0;
  let enabled = 0;
  for (const button of document.querySelectorAll('.system-settings-panel button')) {
    if (!button.getClientRects().length) continue;
    const style = getComputedStyle(button);
    const shape = [style.fontFamily, style.fontSize, style.fontWeight, style.minHeight,
      style.padding, style.borderTopWidth, style.borderRadius].join(' | ');
    geometry.set(shape, (geometry.get(shape) || 0) + 1);
    if (button.disabled) disabled += 1; else enabled += 1;
    // A control painted with `opacity` is composited as a group over whatever is
    // behind it, so its label and its surface both fade towards that backdrop.
    // Folding the opacity in is what turns "44% grey on 44% grey" into a number.
    const backdrop = button.parentElement
      ? paintedBackground(button.parentElement)
      : { r: 255, g: 255, b: 255, a: 1 };
    const alpha = Number(style.opacity);
    const background = blend(
      { ...paintedBackground(button), a: (parse(style.backgroundColor)?.a ?? 1) * alpha },
      backdrop,
    );
    let foreground = parse(style.color);
    if (!foreground || foreground.a === 0) continue;
    foreground = blend({ ...foreground, a: foreground.a * alpha }, backdrop);
    const score = ratio(foreground, background);
    if (score < threshold) {
      unreadable.push({
        label: (button.textContent || '').trim().slice(0, 24),
        disabled: button.disabled === true,
        color: style.color,
        opacity: style.opacity,
        background: paint(background),
        ratio: +score.toFixed(2),
      });
    }
  }
  return { specs: [...geometry.entries()], disabled, enabled, unreadable };
};

test('a Chinese panel carries no English sentences', async () => {
  const { context, page, errors } = await open('dark');
  try {
    const text = await page.evaluate(PANEL_TEXT);
    assert.deepEqual(englishRuns(text), [], 'the panel is written in one language');
    const groupSource = await page.evaluate(GROUP_SOURCE);
    assert.equal(groupSource.title, '智能体分组来源');
    assert.match(groupSource.hint, /智能体/u);
    assert.deepEqual(groupSource.options, ['这个 Workbench', 'HASHI 实例', '这个 Workbench → HASHI', 'HASHI → 这个 Workbench']);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('the panel keeps one type scale: every heading and every hint matches', async () => {
  const { context, page } = await open('dark');
  try {
    const type = await page.evaluate(TYPOGRAPHY);
    assert.equal(type.headings.length, 1, `headings disagree: ${JSON.stringify(type.headings)}`);
    assert.equal(type.hints.length, 1, `hints disagree: ${JSON.stringify(type.hints)}`);
    assert.notEqual(type.headings[0], type.hints[0], 'a heading is distinguishable from its hint');
  } finally {
    await context.close();
  }
});

test('every section starts with the same hairline and the same padding', async () => {
  const { context, page } = await open('dark');
  try {
    const rhythm = await page.evaluate(RHYTHM);
    assert.equal(rhythm.length, 1, `section boundaries disagree: ${JSON.stringify(rhythm)}`);
  } finally {
    await context.close();
  }
});

test('every button in the panel shares one specification', async () => {
  const { context, page } = await open('dark');
  try {
    const buttons = await page.evaluate(BUTTONS, THRESHOLD);
    assert.ok(buttons.specs.length === 1, `button styles disagree: ${JSON.stringify(buttons.specs)}`);
    assert.ok(buttons.disabled > 0 && buttons.enabled > 0, 'both button states are present');
  } finally {
    await context.close();
  }
});

for (const theme of THEMES) {
  test(`${theme}: a button label stays readable in every state`, async (t) => {
    const { context, page, errors } = await open(theme);
    try {
      const buttons = await page.evaluate(BUTTONS, THRESHOLD);
      assert.ok(buttons.disabled > 0, `${theme}: a disabled button is measured, not skipped`);
      assert.deepEqual(buttons.unreadable, [],
        `${theme}: ${buttons.unreadable.length} button labels fall below ${THRESHOLD}:1`);
      t.diagnostic(`${theme}: ${buttons.enabled} enabled + ${buttons.disabled} disabled buttons, all >= ${THRESHOLD}:1`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}

test('the hour fields read as a 24-hour clock, never as AM/PM', async () => {
  const { context, page } = await open('dark');
  try {
    const window_ = await page.evaluate(AUTO_WINDOW);
    for (const field of window_.fields) {
      assert.equal(field.type, 'text', `${field.id} is a 24-hour field`);
      assert.match(field.value, /^\d{2}:\d{2}$/u, `${field.id} shows HH:MM`);
    }
    assert.doesNotMatch(window_.panelText, /\b(?:AM|PM)\b/u, 'no AM/PM anywhere in the panel');
    assert.match(window_.panelText, /24 小时制（HH:MM）/u, 'the panel says the clock is 24-hour');
  } finally {
    await context.close();
  }
});
