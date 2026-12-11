// Real-Chromium checks that a long message, a wide table and a long link stay
// inside the centred Simple Mode column. The component tests cannot see this:
// only a painted layout shows the transcript scrollWidth, the table's own
// scrollbar or a page-level horizontal scrollbar.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createSimpleChatLayoutFixture } from './helpers/simpleChatLayoutFixture.mjs';

const DESKTOP = { width: 1440, height: 900 };
const NARROW = { width: 768, height: 900 };

let browser;
let fixture;
before(async () => {
  fixture = await createSimpleChatLayoutFixture();
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  await fixture?.close();
});

const READ_LAYOUT = () => {
  const round = value => Math.round(value * 10) / 10;
  const box = (element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: round(rect.left), right: round(rect.right),
      width: round(rect.width), height: round(rect.height),
    };
  };
  const doc = document.documentElement;
  const chat = document.querySelector('.simple-panel .chat');
  const transcript = document.querySelector('.simple-panel .chat-transcript');
  const measured = element => ({
    ...box(element),
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  });
  return {
    viewport: { width: doc.clientWidth, height: doc.clientHeight },
    docOverflow: doc.scrollWidth - doc.clientWidth,
    chat: chat ? { ...measured(chat), overflowX: getComputedStyle(chat).overflowX } : null,
    transcript: transcript ? box(transcript) : null,
    messages: [...document.querySelectorAll('.simple-panel .msg')].map(element => ({
      role: element.classList.contains('user') ? 'user' : 'assistant',
      ...measured(element),
    })),
    tables: [...document.querySelectorAll('.simple-panel .msg-content table')].map(element => ({
      ...measured(element),
      display: getComputedStyle(element).display,
      overflowX: getComputedStyle(element).overflowX,
    })),
    codeBlocks: [...document.querySelectorAll(
      '.simple-panel .msg-content .md-pre, .simple-panel .msg-content .chat-code-scroll, .simple-panel .msg-content pre',
    )].map(measured),
  };
};

async function open({ caseName, viewport, theme }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(fixture.base + '/?case=' + caseName + '&theme=' + theme);
  await page.waitForFunction(() => window.fixture?.ready === true);
  await page.waitForSelector('.simple-panel .msg');
  const layout = await page.evaluate(READ_LAYOUT);
  return { context, page, layout, errors };
}

async function openDraftBanner({ viewport, theme }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(fixture.base + '/?case=long-link&theme=' + theme);
  await page.waitForFunction(() => window.fixture?.ready === true);
  return { context, page, errors };
}

// Long content must not widen the centred column nor scroll the page: the
// message wraps, and an over-wide table or code block scrolls inside itself.
const CASES = [
  { caseName: 'long-link', viewport: DESKTOP, theme: 'dark' },
  { caseName: 'long-word', viewport: NARROW, theme: 'bright' },
  { caseName: 'wide-table', viewport: DESKTOP, theme: 'dark' },
  { caseName: 'wide-table', viewport: NARROW, theme: 'bright' },
  { caseName: 'long-code', viewport: DESKTOP, theme: 'nintendo' },
  { caseName: 'long-code', viewport: NARROW, theme: 'dark' },
];

// The card's second complaint: a draft the server already holds is offered in
// Simple Mode, and the offer can be closed with one click instead of nagging.
test('a saved draft is offered, not reported as a conflict, and the offer closes', async () => {
  fixture.setDraftMode('available');
  const { context, page, errors } = await openDraftBanner({ viewport: DESKTOP, theme: 'dark' });
  try {
    await page.waitForSelector('.composer-draft-available');
    assert.equal(await page.locator('.composer-draft-conflict').count(), 0,
      'Simple Mode must not raise the conflict banner for a saved draft');
    assert.equal(await page.locator('.composer-draft-available').count(), 1);
    const dismiss = page.locator('.composer-draft-available button[aria-label]');
    assert.equal(await dismiss.count(), 1, 'the offer carries exactly one close button');
    await dismiss.click();
    await page.waitForSelector('.composer-draft-available', { state: 'detached' });
    assert.equal(await page.locator('.composer-draft-conflict').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    fixture.setDraftMode('empty');
    await context.close();
  }
});

for (const item of CASES) {
  test(`${item.caseName} at ${item.viewport.width}px (${item.theme}) stays inside the Simple Mode column`, async () => {
    const { context, layout, errors } = await open(item);
    try {
      assert.deepEqual(errors, []);
      assert.ok(layout.transcript, 'the Simple Mode transcript must be painted');
      assert.ok(layout.messages.length >= 2, 'both bubbles must be painted');
      assert.equal(layout.docOverflow <= 0, true,
        `the page must not scroll sideways (overflow ${layout.docOverflow}px)`);
      assert.equal(layout.chat.scrollWidth <= layout.chat.clientWidth + 1, true,
        `the chat column must not scroll sideways (${layout.chat.scrollWidth} > ${layout.chat.clientWidth})`);
      for (const message of layout.messages) {
        assert.equal(message.right <= layout.transcript.right + 1, true,
          `${message.role} message ends at ${message.right}, transcript ends at ${layout.transcript.right}`);
        assert.equal(message.left >= layout.transcript.left - 1, true,
          `${message.role} message starts at ${message.left}, transcript starts at ${layout.transcript.left}`);
        assert.equal(message.scrollWidth <= message.clientWidth + 1, true,
          `${message.role} message overflows its own box (${message.scrollWidth} > ${message.clientWidth})`);
      }
      // Wrapping must not turn the user bubble into a full-width block: it
      // keeps the compact cap Simple Mode gives it (min(86%, 680px)).
      const userBubble = layout.messages.find(message => message.role === 'user');
      assert.equal(
        userBubble.width <= Math.min(layout.transcript.width * 0.86, 680) + 2,
        true,
        `the user bubble widened to ${userBubble.width}px`,
      );
      if (item.caseName === 'wide-table') {
        assert.equal(layout.tables.length, 2, 'both messages paint a table');
        for (const table of layout.tables) {
          assert.equal(table.display, 'block', 'a wide table is its own scroll container');
          assert.equal(table.overflowX, 'auto', 'a wide table scrolls horizontally inside itself');
          assert.equal(table.width <= layout.transcript.width + 1, true,
            `table width ${table.width} exceeds the transcript ${layout.transcript.width}`);
          assert.equal(table.scrollWidth > table.clientWidth, true,
            'the wide table keeps its columns and scrolls instead of squeezing the page');
        }
      }
      if (item.caseName === 'long-code') {
        assert.ok(layout.codeBlocks.length >= 2, 'both messages paint a code block');
        for (const block of layout.codeBlocks) {
          assert.equal(block.width <= layout.transcript.width + 1, true,
            `code block width ${block.width} exceeds the transcript ${layout.transcript.width}`);
          assert.equal(block.scrollWidth > block.clientWidth, true,
            'the long code line scrolls inside its own block');
        }
      }
      if (item.caseName === 'long-link' || item.caseName === 'long-word') {
        for (const message of layout.messages) {
          assert.equal(message.height > 24, true,
            `${message.role} message did not wrap (height ${message.height})`);
        }
      }
    } finally {
      await context.close();
    }
  });
}

// Closing the offer is not a decision about the draft: the browser must not
// turn an untouched, empty composer into a delete of the draft it just offered.
test('closing the saved-draft offer leaves the saved draft untouched', async () => {
  fixture.resetDrafts();
  fixture.setDraftMode('available');
  const context = await browser.newContext({ viewport: DESKTOP });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  try {
    await page.goto(fixture.base + '/?case=long-link&theme=dark');
    await page.waitForFunction(() => window.fixture?.ready === true);
    await page.waitForSelector('.composer-draft-available');
    const readState = () => page.evaluate(async () => (await fetch('/__drafts/state')).json());
    const before = await readState();
    const offered = Object.values(before.scopes);
    assert.equal(offered.length, 1, 'the fixture seeds exactly one saved draft');
    assert.equal(offered[0].text, 'Saved elsewhere');
    assert.notEqual(offered[0].deleted, true);
    assert.equal(await page.locator('textarea').first().inputValue(), '',
      'the offer arrives while the composer is empty');

    await page.locator('.composer-draft-available button[aria-label]').click();
    await page.waitForSelector('.composer-draft-available', { state: 'detached' });
    // The composer autosave debounce is 400 ms; any write would have landed.
    await page.waitForTimeout(1500);

    const after = await readState();
    const kept = Object.values(after.scopes);
    assert.equal(after.mutations, before.mutations, 'closing the offer must not write the draft');
    assert.equal(kept.length, 1);
    assert.equal(kept[0].revision, offered[0].revision);
    assert.equal(kept[0].text, 'Saved elsewhere');
    assert.notEqual(kept[0].deleted, true, 'closing the offer deleted the saved draft');
    assert.equal(await page.locator('textarea').first().inputValue(), '');
    assert.equal(await page.locator('.composer-draft-conflict').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    fixture.setDraftMode('empty');
    await context.close();
  }
});

// Closing the offer is not a decision about the draft either when the composer
// already holds text: the typed draft must stay out of the wire, and the saved
// draft the banner described must survive at its own revision.
test('closing the offer with local text keeps both the saved draft and the text', async () => {
  fixture.resetDrafts();
  fixture.setDraftMode('available');
  const context = await browser.newContext({ viewport: DESKTOP });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  try {
    await page.goto(fixture.base + '/?case=long-link&theme=dark');
    await page.waitForFunction(() => window.fixture?.ready === true);
    await page.waitForSelector('.composer-draft-available');
    const readState = () => page.evaluate(async () => (await fetch('/__drafts/state')).json());
    const before = await readState();
    const offered = Object.values(before.scopes);
    assert.equal(offered.length, 1, 'the fixture seeds exactly one saved draft');
    assert.equal(offered[0].text, 'Saved elsewhere');

    const composer = page.locator('textarea').first();
    await composer.fill('Local working draft');
    // Both debounces - the local persist and the server sync - would have run.
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('.composer-draft-available').count(), 1,
      'typing alone must not dismiss the offer');
    const whileHeld = await readState();
    assert.equal(whileHeld.mutations, before.mutations,
      'typing while the offer is held must not write the draft');

    await page.locator('.composer-draft-available button[aria-label]').click();
    await page.waitForSelector('.composer-draft-available', { state: 'detached' });
    await page.waitForTimeout(1500);

    const after = await readState();
    const kept = Object.values(after.scopes);
    assert.equal(after.mutations, before.mutations,
      'closing the offer with local text must not write the draft');
    assert.equal(kept.length, 1);
    assert.equal(kept[0].revision, offered[0].revision);
    assert.equal(kept[0].text, 'Saved elsewhere');
    assert.notEqual(kept[0].deleted, true, 'closing the offer deleted the saved draft');
    assert.equal(await composer.inputValue(), 'Local working draft',
      'closing the offer must keep what was typed');
    assert.equal(await page.locator('.composer-draft-conflict').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    fixture.setDraftMode('empty');
    await context.close();
  }
});
