// Real-Chromium check for the `/getfile` result toast.
//
// Component tests only see markup; they cannot see that a block-level `<aside>`
// mounted next to the shell stretches to the full window width and pushes the
// three-column workbench up. These checks paint the real Chat Mode with the real
// design-system CSS (the fixture mounts the toast exactly where App.jsx mounts
// it) and compare the shell's boxes with and without the toast.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createChatPanelLayoutBrowserFixture } from './helpers/chatPanelLayoutBrowserFixture.mjs';

let browser;
let fixture;
before(async () => {
  fixture = await createChatPanelLayoutBrowserFixture();
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  await fixture?.close();
});

const SHELL_BOXES = () => {
  const round = value => Math.round(value * 10) / 10;
  const box = (element) => {
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return { x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height) };
  };
  const toast = document.querySelector('[data-getfile-toast]');
  const buttons = [...(toast?.querySelectorAll('button') || [])].map(box);
  const rect = toast ? toast.getBoundingClientRect() : null;
  return {
    app: box(document.querySelector('.app')),
    layout: box(document.querySelector('main.telegram-layout')),
    conversation: box(document.querySelector('section.telegram-main')),
    toast: box(toast),
    toastPosition: toast ? getComputedStyle(toast).position : null,
    toastRightGap: rect ? round(window.innerWidth - rect.right) : null,
    toastBottomGap: rect ? round(window.innerHeight - rect.bottom) : null,
    buttonWidths: buttons.map(b => b.width),
    buttonHeights: buttons.map(b => b.height),
    toastOverflow: toast ? { clientWidth: toast.clientWidth, scrollWidth: toast.scrollWidth } : null,
    offlineBanner: box(document.querySelector(".offline-read-banner")),
    noticeStyles: (() => {
      const banner = document.querySelector('.offline-read-banner');
      const footer = document.querySelector('.ticker-footer');
      const bannerStyle = banner ? getComputedStyle(banner) : null;
      const footerStyle = footer ? getComputedStyle(footer) : null;
      return {
        banner: bannerStyle ? { position: bannerStyle.position, top: bannerStyle.top } : null,
        footer: footerStyle ? { display: footerStyle.display } : null,
      };
    })(),
    footer: box(document.querySelector(".ticker-footer")),
    viewport: { width: window.innerWidth, height: window.innerHeight },
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  };
};

async function open(viewport, query) {
  const page = await browser.newPage({ viewport });
  await page.goto(`${fixture.base}/?${query}`);
  await page.waitForFunction(() => window.fixtureReady === true);
  await page.waitForFunction(() => Boolean(document.querySelector('main.telegram-layout')));
  const boxes = await page.evaluate(SHELL_BOXES);
  return { page, boxes };
}

const near = (a, b, tolerance = 0.5) => Math.abs(a - b) <= tolerance;

test('the /getfile result never moves the workbench shell', async () => {
  const desktop = { width: 1440, height: 900 };

  const without = await open(desktop, 'theme=dark');
  const withToast = await open(desktop, 'theme=dark&toast=1');

  assert.equal(without.boxes.toast, null, 'the fixture shows no toast unless asked');
  assert.ok(withToast.boxes.toast, 'the toast renders');
  assert.equal(withToast.boxes.toastPosition, 'fixed', 'the toast leaves the document flow');

  for (const key of ['app', 'layout', 'conversation']) {
    const before = without.boxes[key];
    const after = withToast.boxes[key];
    assert.ok(before && after, `${key} is present in both renders`);
    assert.ok(near(before.x, after.x) && near(before.y, after.y),
      `the toast must not shift ${key}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
    assert.ok(near(before.width, after.width) && near(before.height, after.height),
      `the toast must not resize ${key}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
  }

  // Compact, bottom-end anchored: a toast, not a full-width row.
  assert.ok(withToast.boxes.toast.width <= 360,
    `toast stays compact, got ${withToast.boxes.toast.width}px`);
  assert.ok(withToast.boxes.toastRightGap <= 24 && withToast.boxes.toastBottomGap <= 24,
    `toast hugs the bottom-end corner, gaps ${withToast.boxes.toastRightGap}/${withToast.boxes.toastBottomGap}`);

  assert.ok(withToast.boxes.buttonWidths.length > 0, 'the actions are rendered');
  for (const width of withToast.boxes.buttonWidths) {
    assert.ok(width < desktop.width / 3,
      `no button may stretch across the window, got ${width}px of ${desktop.width}`);
  }

  assert.equal(withToast.boxes.scrollWidth, withToast.boxes.clientWidth, 'no horizontal overflow');

  await without.page.close();
  await withToast.page.close();
});

test('the /getfile result stays compact on a phone', async () => {
  const phone = { width: 390, height: 844 };
  const { page, boxes } = await open(phone, 'theme=dark&toast=1');
  try {
    assert.ok(boxes.toast, 'the toast renders on a phone');
    assert.ok(boxes.toast.width <= phone.width - 20,
      `the toast fits the viewport, got ${boxes.toast.width}px`);
    assert.ok(boxes.toastRightGap <= 24 && boxes.toastBottomGap <= 24,
      `gaps ${boxes.toastRightGap}/${boxes.toastBottomGap}`);
    assert.equal(boxes.scrollWidth, boxes.clientWidth, 'no horizontal overflow on a phone');
    for (const width of boxes.buttonWidths) {
      assert.ok(width < phone.width, `buttons stay inside the toast, got ${width}px`);
    }
    assert.ok(boxes.app && near(boxes.app.height, phone.height),
      `the toast does not reshape the app column, height ${boxes.app?.height}`);
  } finally {
    await page.close();
  }
});

// The file library allows names up to 240 characters. A legal long name must
// wrap inside the floating card instead of scrolling it sideways, and the card's
// actions must stay compact on a phone rather than stretching to its full width.
test('a long but legal file name never scrolls the card or widens its actions', async () => {
  const long = 'quarterly-report-' + 'x'.repeat(200) + '.pdf';
  assert.ok(long.length <= 240, 'the fixture name stays inside the library limit');

  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 700 }]) {
    const { page, boxes } = await open(viewport, `theme=dark&toast=1&name=${encodeURIComponent(long)}`);
    try {
      assert.ok(boxes.toast, 'the result card is shown');
      assert.ok(boxes.toastOverflow.scrollWidth <= boxes.toastOverflow.clientWidth + 1,
        `the card must not scroll sideways, ${boxes.toastOverflow.scrollWidth} > ${boxes.toastOverflow.clientWidth}`);
      assert.ok(boxes.scrollWidth <= boxes.clientWidth + 1,
        'the page itself does not scroll sideways either');
      for (const width of boxes.buttonWidths) {
        assert.ok(width <= boxes.toast.width * 0.6,
          `an action must not stretch to the card width at ${viewport.width}px, got ${width} of ${boxes.toast.width}`);
      }
      for (const height of boxes.buttonHeights) {
        assert.ok(height >= 44, `touch target lost height at ${viewport.width}px, got ${height}`);
      }
    } finally {
      await page.close();
    }
  }
});

// The phone case above only measures a page that already shows the card. This
// walks the real chat path: an active conversation on screen, then the card
// appears and closes again, and the shell boxes must be identical throughout.
test('on a phone with an active conversation the card never moves the shell', async () => {
  const phone = { width: 390, height: 844 };
  const without = await open(phone, 'theme=dark&mobilePage=chat');
  const withToast = await open(phone, 'theme=dark&mobilePage=chat&toast=1');
  try {
    assert.equal(without.boxes.toast, null, 'no card unless asked');
    assert.ok(without.boxes.conversation, 'the active conversation is on screen');
    assert.ok(withToast.boxes.conversation, 'the conversation stays on screen beside the card');
    for (const key of ['app', 'layout', 'conversation']) {
      for (const prop of ['x', 'y', 'width', 'height']) {
        const a = without.boxes[key][prop];
        const b = withToast.boxes[key][prop];
        assert.ok(near(a, b, 1), `phone ${key}.${prop} moves with the card: ${a} -> ${b}`);
      }
    }
  } finally {
    await without.page.close();
    await withToast.page.close();
  }
});

// App.jsx mounts <OfflineReadBanner> above the workbench shell (a direct child of
// `.app`) and <OperationalFooter> after it. `.offline-read-banner` is
// `position: sticky; top: 0` (src/features/offline-read/offline-read.css), so the
// banner owns the top row of the column and the shell starts below it. The fixture
// mirrors that DOM order and loads the real stylesheets, so this guard measures the
// layout the served pages produce: the banner is pinned above the shell at full
// column width, the shell column keeps its x/width while its top moves down by
// exactly the banner height, and nothing scrolls sideways. The ticker footer is the
// column's last row where the cascade shows it (the adaptive pattern hides it in the
// regular shell, a stylesheet this fixture must not load because it rewrites the whole
// shell geometry; the mobile pattern hides it here as well).
for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`root notices keep the shell column and take their own rows at ${viewport.width}`, async () => {
    const without = await open(viewport, 'theme=dark');
    const withNotices = await open(viewport, 'theme=dark&notices=1');
    try {
      const { offlineBanner: banner, footer, app, layout, noticeStyles } = withNotices.boxes;
      assert.ok(banner && noticeStyles.banner, `the offline banner renders, got ${JSON.stringify(banner)}`);
      assert.equal(noticeStyles.banner.position, 'sticky', 'the banner is the top sticky row of the column');
      assert.equal(noticeStyles.banner.top, '0px', 'the banner sticks to the top edge');

      // The column itself carries its top padding, so the first row starts inside it.
      assert.ok(banner.y - app.y >= -1 && banner.y - app.y <= 24,
        `the banner is the first row of the column, got ${banner.y} vs app ${app.y}`);
      assert.ok(banner.y + banner.height <= layout.y + 1,
        `the banner ends where the shell begins, got ${banner.y + banner.height} vs ${layout.y}`);
      assert.ok(Math.abs(layout.y - (banner.y + banner.height)) <= 1,
        `the shell follows the banner, got shell ${layout.y} vs banner end ${banner.y + banner.height}`);
      assert.ok(banner.x >= app.x - 1 && banner.x + banner.width <= app.x + app.width + 1,
        `the banner stays inside the column, got ${banner.x}..${banner.x + banner.width} of ${app.x}..${app.x + app.width}`);
      assert.ok(banner.width >= app.width - 32,
        `the banner spans the column, got ${banner.width} of ${app.width}`);

      for (const prop of ['x', 'width']) {
        assert.ok(Math.abs(without.boxes.layout[prop] - layout[prop]) <= 1,
          `notices move the shell column ${prop}: ${without.boxes.layout[prop]} -> ${layout[prop]}`);
      }
      const shifted = layout.y - without.boxes.layout.y;
      assert.ok(Math.abs(shifted - banner.height) <= 1,
        `the shell moves down by exactly the banner height, got ${shifted} vs ${banner.height}`);

      if (footer && noticeStyles.footer && noticeStyles.footer.display !== 'none') {
        assert.ok(Math.abs(footer.y + footer.height - (app.y + app.height)) <= 1,
          `the footer is the last row, got ${footer.y + footer.height} vs ${app.y + app.height}`);
        assert.ok(Math.abs(footer.x - app.x) <= 1 && Math.abs(footer.x + footer.width - (app.x + app.width)) <= 1,
          `the footer spans the column, got ${footer.x}..${footer.x + footer.width} of ${app.x}..${app.x + app.width}`);
      } else {
        assert.equal(noticeStyles.footer && noticeStyles.footer.display, 'none',
          'a footer that takes no room must be hidden by the real cascade');
      }

      assert.ok(Math.abs(app.height - viewport.height) <= 1,
        `the column keeps the viewport height, got ${app.height} vs ${viewport.height}`);
      assert.ok(withNotices.boxes.scrollWidth <= withNotices.boxes.clientWidth + 1,
        'notices do not make the page scroll sideways');
    } finally {
      await without.page.close();
      await withNotices.page.close();
    }
  });
}
